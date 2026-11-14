"""Seven-day fire risk for an area from NASA POWER weather and its fire history.

How it works
------------
1. Weather: daily NASA POWER (MERRA-2 based) maximum temperature, humidity,
   maximum wind and rain for 2001 to a few days ago, at up to four points where
   the area's fires actually burn, averaged. Cached on disk for a few hours.
2. Features per day: that day's weather, vapour-pressure deficit, rain over the
   last 30 days, days since rain, a Keetch-Byram drought index (soil/fuel
   dryness, built up from temperature and rain), time of year, the area's
   usual fire activity for that time of year and its fires in the weeks before.
3. Model: gradient-boosted trees with a Poisson loss predict the expected
   number of fire cell-days (5 km cells burning) for each day. Monotonic
   constraints keep the physics sane: hotter, drier, windier never lowers risk.
   Skill is measured on the last two years, held out, before refitting on all.
4. Forecast: NASA observations stop a few days before today and POWER has no
   forecast, so the coming week is an analog ensemble: each past year's
   weather for the same dates, shifted to today's anomaly (fading over the
   week). The spread of the members gives the uncertainty band.
5. Score: the expected activity's percentile among every past day in this
   area (0-100), banded into Low ... Extreme.

Sensor change: the training record is the daily fire cell-days of both
sensors, with a VIIRS-era input (0 before 20 Jan 2012, 1 after), so forecasts
are on the VIIRS scale. Training on the harmonised record instead (MODIS days
scaled to the v3.1 monthly values, VIIRS only after Feb 2012) was tested on the
same held-out two years for Sardinia, Sicily, Calabria, Liguria and Palermo:
AUC changed by -0.013 to +0.003 and weekly rank agreement by -0.06 to +0.02,
so the simpler era input is kept.
"""

from __future__ import annotations

import json
import logging
import math
import os
import ssl
import threading
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import date, timedelta

import certifi
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.metrics import mean_poisson_deviance, roc_auc_score

log = logging.getLogger(__name__)

SSL_CONTEXT = ssl.create_default_context(cafile=certifi.where())
POWER_URL = "https://power.larc.nasa.gov/api/temporal/daily/point"
POWER_PARAMS = {
    "T2M_MAX": "tmax",
    "RH2M": "rh",
    "WS10M_MAX": "wind",
    "PRECTOTCORR": "precip",
    "GWETTOP": "soil",
}
POWER_START = date(2001, 1, 1)
CACHE_DIR = os.path.join(os.path.dirname(__file__), "..", "..", "data", "cache", "power")
CACHE_HOURS = 6
HORIZON = 7
VIIRS_START = pd.Timestamp("2012-01-20")
RAIN_MM = 2.0  # a "rain day" for days-since-rain

FEATURES = [
    "tmax", "t7", "rh", "vpd", "wind", "precip", "p30", "dsr", "kbdi",
    "doy_sin", "doy_cos", "season_fire", "recent_fire", "viirs_era",
]
MONOTONIC = {"tmax": 1, "t7": 1, "rh": -1, "vpd": 1, "wind": 1, "precip": -1, "p30": -1, "dsr": 1, "kbdi": 1, "season_fire": 1, "recent_fire": 1}
GROUPS = {
    "heat": ("Heat", ["tmax", "t7"]),
    "dry_air": ("Dry air", ["rh", "vpd"]),
    "wind": ("Wind", ["wind"]),
    "rain": ("Rain on the day", ["precip"]),
    "drought": ("Dry fuels (drought)", ["p30", "dsr", "kbdi"]),
    "season": ("Time of year", ["doy_sin", "doy_cos", "season_fire"]),
    "recent": ("Recent fires", ["recent_fire"]),
}
DRIVER_GROUPS = ["heat", "dry_air", "wind", "rain", "drought"]
LEVELS = [(40, "Low"), (70, "Moderate"), (88, "High"), (96, "Very high"), (101, "Extreme")]


class RiskError(RuntimeError):
    pass


# --- NASA POWER ------------------------------------------------------------------

_power_mem: dict[tuple[float, float], tuple[float, pd.DataFrame]] = {}


def _power_download(lat: float, lon: float) -> pd.DataFrame:
    query = urllib.parse.urlencode(
        {
            "parameters": ",".join(POWER_PARAMS),
            "community": "AG",
            "latitude": lat,
            "longitude": lon,
            "start": POWER_START.strftime("%Y%m%d"),
            "end": date.today().strftime("%Y%m%d"),
            "format": "JSON",
        }
    )
    req = urllib.request.Request(f"{POWER_URL}?{query}", headers={"User-Agent": "ignis-fire-app"})
    with urllib.request.urlopen(req, timeout=60, context=SSL_CONTEXT) as res:
        payload = json.load(res)
    p = payload["properties"]["parameter"]
    df = pd.DataFrame({POWER_PARAMS[k]: pd.Series(v, dtype="float64") for k, v in p.items() if k in POWER_PARAMS})
    df.index = pd.to_datetime(df.index, format="%Y%m%d")
    df = df.replace(-999.0, np.nan).sort_index()
    df["wind"] *= 3.6  # m/s -> km/h
    # The last few days are not processed yet and come back as fill values.
    last = df[["tmax", "rh", "wind", "precip"]].dropna().index.max()
    return df.loc[:last].interpolate(limit=5, limit_direction="both")


def fetch_power(lat: float, lon: float) -> pd.DataFrame:
    # POWER's native grid is 0.5 x 0.625 degrees; snap so nearby picks share a cache.
    lat, lon = round(lat * 2) / 2, round(lon * 2) / 2
    key = (lat, lon)
    now = time.time()
    hit = _power_mem.get(key)
    if hit and now - hit[0] < CACHE_HOURS * 3600:
        return hit[1]
    path = os.path.join(CACHE_DIR, f"{lat:.1f}_{lon:.1f}.csv")
    fresh = os.path.exists(path) and now - os.path.getmtime(path) < CACHE_HOURS * 3600
    if fresh:
        df = pd.read_csv(path, index_col=0, parse_dates=True)
    else:
        try:
            df = _power_download(lat, lon)
            os.makedirs(CACHE_DIR, exist_ok=True)
            df.to_csv(path)
        except Exception as exc:  # network/HTTP/JSON: fall back to an older copy if we have one
            if not os.path.exists(path):
                log.warning("NASA POWER request failed: %s", exc)
                raise RiskError("NASA POWER weather is unavailable right now; try again shortly") from exc
            log.warning("NASA POWER request failed, using cached copy: %s", exc)
            df = pd.read_csv(path, index_col=0, parse_dates=True)
    _power_mem[key] = (now, df)
    return df


def weather_points(area, cells: pd.DataFrame) -> list[tuple[float, float]]:
    """Up to four (lon, lat) points where the area's fires burn; the centre if it has none."""
    w, s, e, n = area.bounds
    centre = tuple(area.center) if getattr(area, "type", "") == "circle" else ((w + e) / 2, (s + n) / 2)
    if cells.empty:
        return [centre]
    if (e - w) < 1.2 and (n - s) < 1.2:
        return [(float(cells["lon"].mean()), float(cells["lat"].mean()))]
    mx, my = cells["lon"].median(), cells["lat"].median()
    pts = []
    for qx in (cells["lon"] < mx, cells["lon"] >= mx):
        for qy in (cells["lat"] < my, cells["lat"] >= my):
            q = cells[qx & qy]
            if len(q) >= 0.05 * len(cells):
                pts.append((float(q["lon"].mean()), float(q["lat"].mean())))
    snapped = {(round(lo / 0.625) * 0.625, round(la * 2) / 2): (lo, la) for lo, la in pts}
    return list(snapped.values()) or [centre]


def area_weather(points) -> pd.DataFrame:
    with ThreadPoolExecutor(max_workers=4) as ex:
        dfs = list(ex.map(lambda p: fetch_power(p[1], p[0]), points))
    end = min(d.index.max() for d in dfs)
    wx = pd.concat(dfs).groupby(level=0).mean().loc[:end]
    return wx.asfreq("D").interpolate(limit=5, limit_direction="both")


# --- Features ----------------------------------------------------------------------


def kbdi(precip: np.ndarray, tmax: np.ndarray, r_annual: float, q0: float = 0.0) -> np.ndarray:
    """Keetch-Byram drought index, metric form (0-203 mm of soil moisture deficit)."""
    denom = 1 + 10.88 * math.exp(-0.001736 * r_annual)
    q, spell = q0, 0.0
    out = np.empty(len(precip))
    for i in range(len(precip)):
        p, t = precip[i], tmax[i]
        if p > 1.0:  # the first 5.1 mm of a wet spell is caught by the canopy
            before = spell
            spell += p
            q = max(0.0, q - (max(0.0, spell - 5.1) - max(0.0, before - 5.1)))
        else:
            spell = 0.0
        dq = (203.2 - q) * (0.968 * math.exp(0.0875 * t + 1.5552) - 8.30) * 1e-3 / denom
        q = min(203.2, q + max(dq, 0.0))
        out[i] = q
    return out


def weather_features(wx: pd.DataFrame, r_annual: float, q0: float = 0.0) -> pd.DataFrame:
    f = pd.DataFrame(index=wx.index)
    t, rh, p = wx["tmax"], wx["rh"].clip(1, 100), wx["precip"].clip(lower=0)
    f["tmax"] = t
    f["t7"] = t.rolling(7, min_periods=1).mean()
    f["rh"] = rh
    f["vpd"] = 0.6108 * np.exp(17.27 * t / (t + 237.3)) * (1 - rh / 100)
    f["wind"] = wx["wind"].clip(lower=0)
    f["precip"] = p
    f["p30"] = p.rolling(30, min_periods=1).sum()
    rain = p >= RAIN_MM
    f["dsr"] = (~rain).astype(int).groupby(rain.cumsum()).cumsum().clip(upper=120)
    f["kbdi"] = kbdi(p.to_numpy(), t.to_numpy(), r_annual, q0)
    doy = f.index.dayofyear.to_numpy()
    f["doy_sin"] = np.sin(2 * np.pi * doy / 365.25)
    f["doy_cos"] = np.cos(2 * np.pi * doy / 365.25)
    return f


def _circular_smooth(values: np.ndarray, half: int) -> np.ndarray:
    n = len(values)
    padded = np.concatenate([values[-half:], values, values[:half]])
    kernel = np.ones(2 * half + 1) / (2 * half + 1)
    return np.convolve(padded, kernel, mode="valid")[:n]


def _doy_table(series: pd.Series, half: int = 7) -> np.ndarray:
    """Mean by day of year (index 1..366), smoothed around the calendar."""
    by = series.groupby(series.index.dayofyear).mean().reindex(range(1, 367)).interpolate(limit_direction="both")
    table = np.zeros(367)
    table[1:] = _circular_smooth(by.to_numpy(), half)
    return table


# --- Model context (cached per area) -----------------------------------------------


@dataclass
class RiskContext:
    created: float
    wx: pd.DataFrame
    feats: pd.DataFrame
    r_annual: float
    model: HistGradientBoostingRegressor
    ref_lams: np.ndarray  # sorted expected activity of every past day (score reference)
    season_table: np.ndarray  # log1p of usual cell-days per day by day of year
    clim: dict  # day-of-year tables for weather and features
    fire_daily: pd.Series
    fire_end: pd.Timestamp
    points: list
    metrics: dict
    cells: dict
    extras: dict = field(default_factory=dict)


_ctx_cache: dict[str, RiskContext] = {}
_ctx_lock = threading.Lock()
_key_locks: dict[str, threading.Lock] = {}


def get_context(area, store) -> RiskContext:
    key = json.dumps(area.model_dump(), sort_keys=True)
    with _ctx_lock:
        lock = _key_locks.setdefault(key, threading.Lock())
    with lock:
        ctx = _ctx_cache.get(key)
        if ctx and time.time() - ctx.created < CACHE_HOURS * 3600:
            return ctx
        ctx = _build_context(area, store)
        with _ctx_lock:
            if len(_ctx_cache) > 24:
                _ctx_cache.pop(next(iter(_ctx_cache)))
            _ctx_cache[key] = ctx
        return ctx


def _fire_features(index: pd.DatetimeIndex, fire_daily: pd.Series, season_table: np.ndarray, fire_end) -> pd.DataFrame:
    f = pd.DataFrame(index=index)
    f["season_fire"] = season_table[index.dayofyear.to_numpy()]
    # Fires 8-37 days before the day: known a week ahead when fire data is current.
    recent = fire_daily.shift(8).rolling(30, min_periods=20).sum()
    f["recent_fire"] = np.log1p(recent.reindex(index))
    f.loc[f.index > fire_end + pd.Timedelta(days=8), "recent_fire"] = np.nan
    f["viirs_era"] = (index >= VIIRS_START).astype(float)
    return f


def _new_model() -> HistGradientBoostingRegressor:
    return HistGradientBoostingRegressor(
        loss="poisson",
        learning_rate=0.05,
        max_iter=350,
        max_leaf_nodes=15,
        min_samples_leaf=40,
        l2_regularization=1.0,
        monotonic_cst=[MONOTONIC.get(c, 0) for c in FEATURES],
        random_state=0,
    )


def _build_context(area, store) -> RiskContext:
    t_start = time.time()
    cd = store.cell_days
    sel = cd[area.contains(cd["lon"].to_numpy(), cd["lat"].to_numpy())]
    fire_start, fire_end = cd["date"].min(), cd["date"].max()
    fire_daily = sel.groupby("date").size().reindex(pd.date_range(fire_start, fire_end), fill_value=0).astype(float)

    points = weather_points(area, sel[["lon", "lat"]])
    wx = area_weather(points)
    r_annual = float(wx["precip"].groupby(wx.index.year).sum().iloc[1:-1].mean())

    feats = weather_features(wx, r_annual)
    season = fire_daily[fire_daily.index >= VIIRS_START]
    season_table = np.log1p(_doy_table(season, half=10))
    feats = feats.join(_fire_features(feats.index, fire_daily, season_table, fire_end))

    # Training rows: days with both weather and fire records.
    y = fire_daily.reindex(feats.index)
    ok = y.notna() & feats[["tmax", "rh", "wind", "precip"]].notna().all(axis=1)
    X, y = feats.loc[ok, FEATURES].copy(), y[ok]
    if len(X) < 1000:
        raise RiskError("Not enough overlapping weather and fire history for this area")
    rng = np.random.default_rng(0)
    X.loc[rng.random(len(X)) < 0.3, "recent_fire"] = np.nan  # learn to cope without recent fire data

    # Skill on the last two years, held out.
    split = X.index.max() - pd.Timedelta(days=730)
    tr, te = X.index <= split, X.index > split
    held = _new_model().fit(X[tr], y[tr])
    lam_te = held.predict(X[te])
    pos_share = float((y[te] > 0).mean())
    if 0.05 < pos_share < 0.95:
        target, task = y[te] > 0, "telling fire days from fire-free days"
    else:
        cut = float(y[te].quantile(0.75))
        target, task = y[te] > cut, "picking the busiest quarter of days"
    auc = float(roc_auc_score(target, lam_te)) if target.nunique() == 2 else None
    base_dev = mean_poisson_deviance(y[te], np.full(te.sum(), max(y[tr].mean(), 1e-6)))
    dev = mean_poisson_deviance(y[te], np.clip(lam_te, 1e-6, None))
    importance = []
    for g, (label, cols) in GROUPS.items():
        Xp = X[te].copy()
        perm = rng.permutation(len(Xp))
        for c in cols:
            Xp[c] = Xp[c].to_numpy()[perm]
        importance.append({"key": g, "label": label, "value": max(0.0, mean_poisson_deviance(y[te], np.clip(held.predict(Xp), 1e-6, None)) - dev)})
    tot = sum(i["value"] for i in importance) or 1
    for i in importance:
        i["share"] = round(i.pop("value") / tot, 3)
    importance.sort(key=lambda i: -i["share"])
    back = pd.DataFrame({"pred": lam_te, "actual": y[te].to_numpy()}, index=X.index[te]).iloc[-120:]

    model = _new_model().fit(X, y)
    ref_X = feats.loc[ok, FEATURES].copy()
    ref_X["recent_fire"] = np.nan  # the forecast runs without recent fires while fire data lags
    ref_lams = np.sort(model.predict(ref_X))

    clim = {c: _doy_table(wx[c].dropna()) for c in ("tmax", "rh", "wind", "precip")}
    clim["features"] = {c: _doy_table(feats[c].dropna(), half=7) for c in ["tmax", "t7", "rh", "vpd", "wind", "precip", "p30", "dsr", "kbdi"]}

    # Map: where in the area fires usually burn at this time of year (+-30 days).
    doy = pd.Timestamp(date.today()).dayofyear
    d = (sel["date"].dt.dayofyear - doy + 183) % 366 - 183
    near = sel[(d.abs() <= 30) & (sel["date"] >= VIIRS_START)]
    by_cell = near.groupby(["lon", "lat"]).size().sort_values(ascending=False).head(4000)
    all_cell = sel.groupby(["lon", "lat"]).size()
    total = float(by_cell.sum()) or 1.0
    cells = {
        "lon": [round(v, 3) for v in by_cell.index.get_level_values(0)],
        "lat": [round(v, 3) for v in by_cell.index.get_level_values(1)],
        "share": [round(v / total, 5) for v in by_cell.to_numpy()],
        "count": [int(all_cell.get(k, 0)) for k in by_cell.index],
    }

    # Typical local hour of fire detections (UTC+1/+2 -> use +1 as a plain approximation).
    det = store.detections
    dsel = det[area.contains(det["lon"].to_numpy(), det["lat"].to_numpy()) & (det["date"] >= VIIRS_START)]
    hours = ((dsel["time"].dt.hour + 1) % 24).value_counts().reindex(range(24), fill_value=0)
    monthly_years = season.groupby([season.index.year, season.index.month]).sum().groupby(level=1).mean()

    metrics = {
        "name": "Gradient-boosted trees (Poisson), monotonic weather constraints",
        "trained_days": int(len(X)),
        "first": X.index.min().date().isoformat(),
        "last": X.index.max().date().isoformat(),
        "auc": round(auc, 3) if auc is not None else None,
        "auc_task": task,
        "deviance_skill": round(1 - dev / base_dev, 3) if base_dev else None,
        "importance": importance,
        "backtest": {
            "dates": [d.date().isoformat() for d in back.index],
            "predicted": [round(float(v), 2) for v in back["pred"]],
            "actual": [int(v) for v in back["actual"]],
        },
        "build_seconds": round(time.time() - t_start, 1),
    }
    log.info("Risk model for area built in %.1fs (%d days, AUC %s)", metrics["build_seconds"], len(X), metrics["auc"])
    return RiskContext(
        created=time.time(), wx=wx, feats=feats, r_annual=r_annual, model=model, ref_lams=ref_lams,
        season_table=season_table, clim=clim, fire_daily=fire_daily, fire_end=fire_end, points=points,
        metrics=metrics, cells=cells,
        extras={
            "hours": hours.astype(int).tolist(),
            "monthly": [round(float(monthly_years.get(m, 0.0)), 1) for m in range(1, 13)],
            "total_cell_days": int(len(sel)),
            "fire_days_per_year": round(float((season > 0).sum() / max(1, season.index.year.nunique())), 1),
            "last_fire": sel["date"].max().date().isoformat() if len(sel) else None,
        },
    )


# --- Forecast --------------------------------------------------------------------


@dataclass
class Scenario:
    temp: float = 0.0  # degrees C added to daily max temperature
    rh: float = 0.0  # percentage points added to humidity
    wind: float = 1.0  # multiplier on max wind
    dry: bool = False  # no rain at all this week
    rain: list[float] = field(default_factory=lambda: [0.0] * HORIZON)  # extra mm per forecast day
    ignitions: float = 1.0  # multiplier for people/ignition pressure (holidays, burning season)

    @property
    def neutral(self) -> bool:
        return self.temp == 0 and self.rh == 0 and self.wind == 1 and not self.dry and not any(self.rain) and self.ignitions == 1


def _level(score: float) -> str:
    return next(name for cut, name in LEVELS if score < cut)


def _members(ctx: RiskContext, fill: pd.DatetimeIndex):
    """Analog weather for the fill dates, one member per past year."""
    wx, obs_end = ctx.wx, ctx.wx.index.max()
    last7 = wx.index[-7:]
    cur_anom = {c: float(wx.loc[last7, c].mean() - ctx.clim[c][last7.dayofyear].mean()) for c in ("tmax", "rh", "wind")}
    offsets = (fill - obs_end).days.to_numpy()
    members = []
    for year in range(wx.index.min().year + 1, obs_end.year + 1):
        try:
            anchor = obs_end.replace(year=year)
        except ValueError:  # 29 Feb
            anchor = obs_end.replace(year=year, day=28)
        if anchor >= obs_end:
            continue
        dates = anchor + pd.to_timedelta(offsets, unit="D")
        if dates.max() > obs_end:
            continue
        m = wx.loc[dates, ["tmax", "rh", "wind", "precip"]].copy()
        if m.isna().any().any():
            continue
        prior = pd.date_range(anchor - pd.Timedelta(days=6), anchor)
        fade = 0.85 ** offsets
        for c in ("tmax", "rh", "wind"):
            own = float(wx.loc[prior, c].mean() - ctx.clim[c][prior.dayofyear].mean())
            m[c] = m[c].to_numpy() + (cur_anom[c] - own) * fade
        m.index = fill
        members.append((year, m))
    return members, cur_anom


def forecast(ctx: RiskContext, scenario: Scenario | None = None, start: date | None = None) -> dict:
    scenario = scenario or Scenario()
    wx, obs_end = ctx.wx, ctx.wx.index.max()
    start = pd.Timestamp(start or date.today()) + pd.Timedelta(days=1)
    start = max(start, obs_end + pd.Timedelta(days=1))
    targets = pd.date_range(start, periods=HORIZON)
    fill = pd.date_range(obs_end + pd.Timedelta(days=1), targets[-1])
    members, cur_anom = _members(ctx, fill)
    if not members:
        raise RiskError("Not enough weather history to build the outlook")

    tail_start = obs_end - pd.Timedelta(days=150)
    tail = wx.loc[tail_start:, ["tmax", "rh", "wind", "precip"]]
    q0 = float(ctx.feats.loc[tail_start - pd.Timedelta(days=1), "kbdi"]) if (tail_start - pd.Timedelta(days=1)) in ctx.feats.index else 0.0
    fire_part = _fire_features(targets, ctx.fire_daily, ctx.season_table, ctx.fire_end)
    rain_add = np.array((list(scenario.rain) + [0.0] * HORIZON)[:HORIZON], dtype=float)

    rows, wx_rows = [], []
    for _, m in members:
        m = m.copy()
        tgt = m.index.isin(targets)
        m.loc[tgt, "tmax"] += scenario.temp
        m.loc[tgt, "rh"] = (m.loc[tgt, "rh"] + scenario.rh).clip(3, 100)
        m.loc[tgt, "wind"] *= scenario.wind
        if scenario.dry:
            m.loc[tgt, "precip"] = 0.0
        m.loc[tgt, "precip"] = m.loc[tgt, "precip"].to_numpy() + rain_add
        f = weather_features(pd.concat([tail, m]), ctx.r_annual, q0).loc[targets]
        rows.append(f.join(fire_part))
        wx_rows.append(m.loc[targets])
    X = pd.concat(rows)
    lam = ctx.model.predict(X[FEATURES]).reshape(len(members), HORIZON) * scenario.ignitions
    wxs = np.stack([w[["tmax", "rh", "wind", "precip"]].to_numpy() for w in wx_rows])  # members x days x 4
    feats_arr = np.stack([r[["kbdi", "dsr", "p30", "vpd"]].to_numpy() for r in rows])

    days = []
    for i, d in enumerate(targets):
        med = float(np.median(lam[:, i]))
        score = float(np.searchsorted(ctx.ref_lams, med) / len(ctx.ref_lams) * 100)
        rep = X.iloc[i::HORIZON][FEATURES].mean().to_frame().T  # the average member for this day
        rep_lam = float(ctx.model.predict(rep)[0])
        drivers = []
        doy = d.dayofyear
        for g in DRIVER_GROUPS:
            label, cols = GROUPS[g]
            neutral = rep.copy()
            for c in cols:
                neutral[c] = ctx.clim["features"][c][doy]
            n_lam = float(ctx.model.predict(neutral)[0])
            effect = math.log(max(rep_lam, 1e-6) / max(n_lam, 1e-6))
            drivers.append({"key": g, "label": label, "effect": round(effect, 3)})
        drivers.sort(key=lambda x: -abs(x["effect"]))
        days.append(
            {
                "date": d.date().isoformat(),
                "score": round(score, 1),
                "level": _level(score),
                "expected": round(med, 2),
                "low": round(float(np.percentile(lam[:, i], 10)), 2),
                "high": round(float(np.percentile(lam[:, i], 90)), 2),
                "p_fire": round(float(np.mean(1 - np.exp(-lam[:, i]))), 3),
                "weather": {
                    "tmax": round(float(np.median(wxs[:, i, 0])), 1),
                    "rh": round(float(np.median(wxs[:, i, 1])), 0),
                    "wind": round(float(np.median(wxs[:, i, 2])), 0),
                    "precip": round(float(np.mean(wxs[:, i, 3])), 1),
                    "rain_chance": round(float(np.mean(wxs[:, i, 3] >= RAIN_MM)), 2),
                    "kbdi": round(float(np.median(feats_arr[:, i, 0])), 0),
                    "dsr": round(float(np.median(feats_arr[:, i, 1])), 0),
                    "vpd": round(float(np.median(feats_arr[:, i, 3])), 2),
                },
                "drivers": drivers,
            }
        )
    return {"days": days, "members": len(members), "anomaly": {k: round(v, 1) for k, v in cur_anom.items()}}


def conditions_now(ctx: RiskContext) -> dict:
    wx, f = ctx.wx, ctx.feats
    d = wx.index.max()
    doy = d.dayofyear
    last30 = wx.index[-30:]
    return {
        "date": d.date().isoformat(),
        "tmax": round(float(wx.at[d, "tmax"]), 1),
        "tmax_usual": round(float(ctx.clim["tmax"][doy]), 1),
        "rh": round(float(wx.at[d, "rh"]), 0),
        "rh_usual": round(float(ctx.clim["rh"][doy]), 0),
        "wind": round(float(wx.at[d, "wind"]), 0),
        "wind_usual": round(float(ctx.clim["wind"][doy]), 0),
        "p30": round(float(f.at[d, "p30"]), 0),
        "p30_usual": round(float(ctx.clim["features"]["p30"][doy]), 0),
        "dsr": int(f.at[d, "dsr"]),
        "kbdi": round(float(f.at[d, "kbdi"]), 0),
        "kbdi_usual": round(float(ctx.clim["features"]["kbdi"][doy]), 0),
        "soil": round(float(wx.at[d, "soil"]), 2) if "soil" in wx and pd.notna(wx.at[d, "soil"]) else None,
        "recent": {
            "dates": [x.date().isoformat() for x in last30],
            "tmax": [round(float(v), 1) for v in wx.loc[last30, "tmax"]],
            "rh": [round(float(v), 0) for v in wx.loc[last30, "rh"]],
            "precip": [round(float(v), 1) for v in wx.loc[last30, "precip"]],
            "kbdi": [round(float(v), 0) for v in f.loc[last30, "kbdi"]],
        },
    }


def risk_report(ctx: RiskContext) -> dict:
    return {
        "issued": date.today().isoformat(),
        "weather_through": ctx.wx.index.max().date().isoformat(),
        "fires_through": ctx.fire_end.date().isoformat(),
        "points": [[round(lo, 3), round(la, 3)] for lo, la in ctx.points],
        "now": conditions_now(ctx),
        "forecast": forecast(ctx),
        "model": ctx.metrics,
        "history": {**ctx.extras, "cells": ctx.cells},
        "levels": [{"below": c, "name": n} for c, n in LEVELS],
    }


# --- Environmental drivers (scientist view) ----------------------------------------

# Parameters shown as "how fire activity changes with X". `danger` is the sign of
# the dangerous direction (+1: more is worse, -1: less is worse).
DRIVER_PARAMS = [
    ("tmax", "Max temperature", "°C", 1, "wx"),
    ("rh", "Humidity", "%", -1, "wx"),
    ("vpd", "Air dryness (VPD)", "kPa", 1, "f"),
    ("wind", "Max wind", "km/h", 1, "wx"),
    ("p30", "Rain, last 30 days", "mm", -1, "f"),
    ("dsr", "Days since rain", "days", 1, "f"),
    ("kbdi", "Drought index (KBDI)", "mm", 1, "f"),
    ("soil", "Topsoil moisture", "%", -1, "wx"),
]
BIN_NAMES = ["Much lower", "Lower", "Normal", "Higher", "Much higher"]


def _param_series(ctx: RiskContext, key: str, src: str) -> pd.Series:
    s = (ctx.wx if src == "wx" else ctx.feats).get(key)
    if s is None:
        return pd.Series(dtype=float)
    return s * 100 if key == "soil" else s


def drivers(ctx: RiskContext, start: date | None = None, end: date | None = None) -> dict:
    """How each weather parameter relates to fire activity in the area.

    - model: share of the AI model's skill lost when each group is scrambled
      (permutation importance on the two held-out years).
    - params: observed fire activity by fifths of each parameter's anomaly from
      normal for the date (VIIRS era only, so the sensor change and the season
      do not drive the result).
    - period: for a chosen period, the model's expected fire activity with the
      real weather vs with each group set to its normal value for the date.
    """
    y = ctx.fire_daily
    era = y.index[(y.index >= VIIRS_START)]
    params = []
    for key, label, unit, danger, src in DRIVER_PARAMS:
        s = _param_series(ctx, key, src).reindex(era)
        ok = s.notna()
        if ok.sum() < 365:
            continue
        s, yy = s[ok], y.reindex(era)[ok]
        clim = _doy_table(s, half=7)
        anom = s - clim[s.index.dayofyear.to_numpy()]
        edges = np.quantile(anom, [0.2, 0.4, 0.6, 0.8])
        b = np.digitize(anom, edges)
        bins = []
        for k in range(5):
            m = b == k
            lo = float(anom[m].min()) if m.any() else 0.0
            hi = float(anom[m].max()) if m.any() else 0.0
            bins.append({
                "name": BIN_NAMES[k],
                "range": [round(lo, 1), round(hi, 1)],
                "fire_day_pct": round(100 * float((yy[m] > 0).mean()), 1) if m.any() else 0.0,
                "cell_days": round(float(yy[m].mean()), 3) if m.any() else 0.0,
            })
        hot, cold = (bins[4], bins[0]) if danger > 0 else (bins[0], bins[4])
        ratio = hot["cell_days"] / cold["cell_days"] if cold["cell_days"] > 0 else None
        corr = float(np.corrcoef(anom, np.log1p(yy))[0, 1]) if yy.std() > 0 else 0.0
        params.append({
            "key": key, "label": label, "unit": unit, "danger": danger, "bins": bins,
            "ratio": round(ratio, 2) if ratio is not None else None, "corr": round(corr, 3),
        })
    params.sort(key=lambda p: -(p["ratio"] or 0))

    out = {
        "model": {
            "importance": ctx.metrics["importance"],
            "auc": ctx.metrics["auc"],
            "auc_task": ctx.metrics["auc_task"],
            "trained_days": ctx.metrics["trained_days"],
            "first": ctx.metrics["first"],
            "last": ctx.metrics["last"],
        },
        "params": params,
        "baseline": f"{VIIRS_START.year}–{y.index.max().year}, anomalies from normal for the date",
        "weather_through": ctx.wx.index.max().date().isoformat(),
        "period": None,
    }

    if start and end:
        idx = ctx.feats.index[(ctx.feats.index >= pd.Timestamp(start)) & (ctx.feats.index <= pd.Timestamp(end))]
        X = ctx.feats.loc[idx, FEATURES].dropna(subset=["tmax", "rh", "wind", "precip"])
        if len(X):
            doy = X.index.dayofyear.to_numpy()
            weather_cols = [c for g in DRIVER_GROUPS for c in GROUPS[g][1]]
            normal = X.copy()
            for c in weather_cols:
                normal[c] = ctx.clim["features"][c][doy]
            expected = float(ctx.model.predict(X).sum())
            expected_normal = float(ctx.model.predict(normal).sum())
            groups = []
            for g in DRIVER_GROUPS:
                Xg = X.copy()
                for c in GROUPS[g][1]:
                    Xg[c] = ctx.clim["features"][c][doy]
                groups.append({"key": g, "label": GROUPS[g][0], "effect": round(expected - float(ctx.model.predict(Xg).sum()), 2)})
            anomalies = []
            for key, label, unit, danger, src in DRIVER_PARAMS:
                s = _param_series(ctx, key, src)
                if s.empty or s.reindex(X.index).isna().all():
                    continue
                c = _doy_table(s.dropna(), half=7)
                v = s.reindex(X.index)
                anomalies.append({
                    "key": key, "label": label, "unit": unit, "danger": danger,
                    "value": round(float(v.mean()), 1),
                    "normal": round(float(c[doy].mean()), 1),
                })
            actual = y.reindex(X.index)
            out["period"] = {
                "start": X.index.min().date().isoformat(),
                "end": X.index.max().date().isoformat(),
                "days": int(len(X)),
                "expected": round(expected, 1),
                "expected_normal": round(expected_normal, 1),
                "actual": int(actual.sum()) if actual.notna().any() else None,
                "groups": groups,
                "anomalies": anomalies,
            }
        else:
            out["period_note"] = "No NASA POWER weather for the selected dates yet."
    return out
