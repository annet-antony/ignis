"""Fire weather to 2050 from climate models, through the area's fire-risk model.

1. Daily max temperature, humidity, rain and max wind for 1991-2050 from three
   high-resolution CMIP6 HighResMIP models (Open-Meteo climate API; historical
   runs, then the high-emissions SSP5-8.5 pathway from 2015).
2. Each model is bias-corrected, month by month, to the NASA POWER weather the
   risk model was trained on (2001-2020): shifted for temperature and humidity,
   scaled for rain and wind.
3. The corrected weather goes through the same features and the same trained
   gradient-boosted model as the 7-day forecast. The result is the fire
   activity the weather alone would support each year, with the calendar and
   ignition pattern held at today's, so only the climate changes.
4. Reported as % change against each model's own 2001-2020, plus the number of
   "extreme fire-weather days" (above the area's 90th percentile day).
"""

from __future__ import annotations

import json
import logging
import os
import time
import urllib.parse
import urllib.request

import numpy as np
import pandas as pd

from .risk import FEATURES, SSL_CONTEXT, RiskContext, RiskError, weather_features

log = logging.getLogger(__name__)

URL = "https://climate-api.open-meteo.com/v1/climate"
MODELS = {
    "EC_Earth3P_HR": "EC-Earth3P-HR",
    "MPI_ESM1_2_XR": "MPI-ESM1-2-XR",
    "MRI_AGCM3_2_S": "MRI-AGCM3-2-S",
}
VARS = {
    "temperature_2m_max": "tmax",
    "relative_humidity_2m_mean": "rh",
    "precipitation_sum": "precip",
    "wind_speed_10m_max": "wind",
}
START, END = "1991-01-01", "2050-12-31"
BASE = (2001, 2020)
CACHE_DIR = os.path.join(os.path.dirname(__file__), "..", "..", "data", "cache", "climate")
CACHE_DAYS = 30


def _fetch(lat: float, lon: float) -> dict[str, pd.DataFrame]:
    lat, lon = round(lat * 4) / 4, round(lon * 4) / 4
    os.makedirs(CACHE_DIR, exist_ok=True)
    path = os.path.join(CACHE_DIR, f"{lat:.2f}_{lon:.2f}.json")
    if os.path.exists(path) and time.time() - os.path.getmtime(path) < CACHE_DAYS * 86400:
        with open(path, encoding="utf-8") as f:
            raw = json.load(f)
    else:
        q = urllib.parse.urlencode({
            "latitude": lat, "longitude": lon, "start_date": START, "end_date": END,
            "models": ",".join(MODELS), "daily": ",".join(VARS),
        })
        try:
            with urllib.request.urlopen(f"{URL}?{q}", timeout=90, context=SSL_CONTEXT) as r:
                raw = json.load(r)
        except Exception as exc:  # network, rate limit
            raise RiskError(f"Climate projections unavailable: {exc}") from exc
        with open(path, "w", encoding="utf-8") as f:
            json.dump(raw, f)
    daily = raw["daily"]
    idx = pd.to_datetime(daily["time"])
    out = {}
    for m in MODELS:
        cols = {short: daily.get(f"{v}_{m}") for v, short in VARS.items()}
        if any(c is None for c in cols.values()):
            continue
        df = pd.DataFrame(cols, index=idx, dtype=float)
        out[m] = df.interpolate(limit=5, limit_direction="both")
    if not out:
        raise RiskError("Climate projections unavailable for this place")
    return out


def _bias_correct(sim: pd.DataFrame, obs: pd.DataFrame) -> pd.DataFrame:
    """Monthly delta / scaling correction of a model run to observations (2001-2020)."""
    y0, y1 = BASE
    s = sim[(sim.index.year >= y0) & (sim.index.year <= y1)]
    o = obs[(obs.index.year >= y0) & (obs.index.year <= y1)]
    out = sim.copy()
    month = sim.index.month
    for c in ("tmax", "rh"):
        delta = o[c].groupby(o.index.month).mean() - s[c].groupby(s.index.month).mean()
        out[c] = sim[c] + delta.reindex(month).to_numpy()
    for c in ("precip", "wind"):
        ratio = (o[c].groupby(o.index.month).mean() / s[c].groupby(s.index.month).mean().replace(0, np.nan)).fillna(1).clip(0.2, 5)
        out[c] = sim[c] * ratio.reindex(month).to_numpy()
    out["rh"] = out["rh"].clip(1, 100)
    out["precip"] = out["precip"].clip(lower=0)
    out["wind"] = out["wind"].clip(lower=0)
    return out


def projection(ctx: RiskContext) -> dict:
    lon = float(np.mean([p[0] for p in ctx.points]))
    lat = float(np.mean([p[1] for p in ctx.points]))
    runs = _fetch(lat, lon)
    p90 = float(np.quantile(ctx.ref_lams, 0.9))
    years = list(range(int(START[:4]), int(END[:4]) + 1))
    per_model = {}
    for m, sim in runs.items():
        wx = _bias_correct(sim, ctx.wx)
        f = weather_features(wx, ctx.r_annual)
        f["season_fire"] = ctx.season_table[f.index.dayofyear.to_numpy()]
        f["recent_fire"] = np.nan
        f["viirs_era"] = 1.0
        lam = pd.Series(ctx.model.predict(f[FEATURES]), index=f.index)
        by = lam.groupby(lam.index.year)
        base = by.sum().loc[BASE[0]:BASE[1]].mean()
        summer = wx[wx.index.month.isin([6, 7, 8])]
        season = wx[wx.index.month.isin([6, 7, 8, 9])]
        per_model[m] = pd.DataFrame({
            "index": 100 * (by.sum() / base - 1),
            "extreme": (lam > p90).groupby(lam.index.year).sum(),
            "tmax": summer["tmax"].groupby(summer.index.year).mean(),
            "rain": season["precip"].groupby(season.index.year).sum(),
        }).reindex(years)

    def ens(col):
        stack = np.vstack([d[col].to_numpy(dtype=float) for d in per_model.values()])
        return {
            "mean": [round(float(v), 1) for v in np.nanmean(stack, axis=0)],
            "min": [round(float(v), 1) for v in np.nanmin(stack, axis=0)],
            "max": [round(float(v), 1) for v in np.nanmax(stack, axis=0)],
        }

    series = {c: ens(c) for c in ("index", "extreme", "tmax", "rain")}
    yr = np.array(years)

    def avg(col, a, b):
        v = np.array(series[col]["mean"])[(yr >= a) & (yr <= b)]
        return round(float(np.nanmean(v)), 1) + 0.0  # no "-0"

    decades = []
    for a, b, label in [(BASE[0], BASE[1], "2001–2020 (baseline)"), (2021, 2030, "2021–2030"), (2031, 2040, "2031–2040"), (2041, 2050, "2041–2050")]:
        decades.append({"label": label, "index": avg("index", a, b), "extreme": avg("extreme", a, b), "tmax": avg("tmax", a, b), "rain": avg("rain", a, b)})
    return {
        "years": years,
        "series": series,
        "decades": decades,
        "models": [MODELS[m] for m in per_model],
        "scenario": "CMIP6 HighResMIP: historical to 2014, then SSP5-8.5 (high emissions)",
        "point": [round(lon, 3), round(lat, 3)],
        "baseline": f"{BASE[0]}–{BASE[1]}",
    }
