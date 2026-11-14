"""Analytics modules for the scientist dashboard.

The dashboard covers 11 selection cases (one area or none, a day, a range or
no dates, and comparisons of areas and/or periods). Rather than one response
per case, each *side* of a selection (area + optional period) gets the same
set of modules, and a comparison block is added when there are two sides.
The frontend decides which modules each case shows.

Fairness rules for comparisons: counts are normalized per 1,000 km² and per
day, verdicts use each side's own history (same calendar window, same sensor
era), and the response flags unequal days, sensor-mix differences, the 2012
VIIRS sensor break and small samples.
"""

from __future__ import annotations

import math
from datetime import date, timedelta

import numpy as np
import pandas as pd

from .areas import AREAS
from .data import MODIS, VIIRS
from . import intensity

VIIRS_START_YEAR = 2012
ITALY_KM2 = 302_068  # land area; used when no area is selected (whole dataset)
HIGH_FRP_MW = 50  # "high-intensity" detection threshold (per pixel, so one sensor at a time)
FRP_BINS = [0, 5, 10, 25, 50, 100, 250, float("inf")]
FRP_BIN_LABELS = ["<5", "5–10", "10–25", "25–50", "50–100", "100–250", "250+"]
MAX_DAILY_POINTS = 1100  # longer periods get monthly/yearly series only

# Main cities (with their region) for naming locations and ranking regions.
_CITIES = [(c["name"], a["name"], c["lat"], c["lon"]) for a in AREAS if a["kind"] == "region" for c in a["cities"]]
_CITY_LAT = np.array([c[2] for c in _CITIES])
_CITY_LON = np.array([c[3] for c in _CITIES])


def _r(x, nd=1):
    x = float(x)
    return 0 if math.isnan(x) else round(x, nd)


def area_km2(area) -> float:
    """Approximate surface of an area shape (None = whole dataset, Italy)."""
    if area is None:
        return ITALY_KM2
    if area.type == "circle":
        return math.pi * area.radius_km**2
    if area.type == "bbox":
        w, s, e, n = area.bbox
        return (e - w) * 111.32 * math.cos(math.radians((s + n) / 2)) * (n - s) * 110.57
    # polygon: shoelace on a local equirectangular projection
    lat0 = math.radians(sum(y for _, y in area.coords) / len(area.coords))
    pts = [(x * 111.32 * math.cos(lat0), y * 110.57) for x, y in area.coords]
    s = sum(x1 * y2 - x2 * y1 for (x1, y1), (x2, y2) in zip(pts, pts[1:] + pts[:1]))
    return abs(s) / 2


def _nearest_city(lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
    """Index of the nearest main city for each point (chunked to bound memory)."""
    out = np.empty(len(lon), dtype=np.int32)
    cos = np.cos(np.radians(41.9))
    for i in range(0, len(lon), 50_000):
        dx = (lon[i:i + 50_000, None] - _CITY_LON[None, :]) * cos
        dy = lat[i:i + 50_000, None] - _CITY_LAT[None, :]
        out[i:i + 50_000] = np.argmin(dx * dx + dy * dy, axis=1)
    return out


def _place_name(lon: float, lat: float) -> str:
    i = int(_nearest_city(np.array([lon]), np.array([lat]))[0])
    name, region, clat, clon = _CITIES[i]
    km = math.hypot((lon - clon) * 111.32 * math.cos(math.radians(lat)), (lat - clat) * 110.57)
    return f"{name}, {region}" if km < 15 else f"{round(km)} km from {name}, {region}"


def _dist(values: np.ndarray) -> dict:
    if not len(values):
        return {"mean": 0, "median": 0, "std": 0, "p90": 0, "max": 0}
    return {
        "mean": _r(values.mean(), 2),
        "median": _r(np.median(values), 1),
        "std": _r(values.std(), 2),
        "p90": _r(np.percentile(values, 90), 1),
        "max": _r(values.max(), 1),
    }


def _shift_year(d: date, year: int) -> date:
    try:
        return d.replace(year=year)
    except ValueError:  # 29 Feb in a non-leap year
        return d.replace(year=year, day=28)


def _baseline_text(base_years: list[int], selected: int, pad: str = "") -> str:
    """'2012–2025, same dates, excluding 2019' (no 'excluding' when the selected year is outside the span)."""
    lo, hi = min(base_years), max(base_years)
    out = f"{lo}–{hi}, same dates{pad}"
    return out + (f", excluding {selected}" if lo < selected < hi else "")


def _same_era(y: int, selected: int) -> bool:
    """Baseline years on the same sensor scale as the selected year: 2012 on (VIIRS) or before (MODIS)."""
    if selected >= VIIRS_START_YEAR:
        return y >= VIIRS_START_YEAR
    return 2003 <= y < VIIRS_START_YEAR  # Terra and Aqua both flying (Aqua from mid-2002)


def _history(cd_daily: pd.Series, det_daily: pd.Series, start: date, end: date, data_start: date, data_end: date) -> dict | None:
    """Verdict for [start, end] against the same calendar window in other years.

    Uses fire cell-days per day (harmonized across sensors). A single day is
    compared with the ±3-day window of other years, since one day is noisy.
    Baseline years come from the same sensor era (VIIRS from 2012) so the
    2012 sensor break doesn't bias the verdict.
    """
    n = (end - start).days + 1
    if n > 366:
        return None
    pad = 3 if n == 1 else 0
    era_start = VIIRS_START_YEAR if start.year >= VIIRS_START_YEAR else data_start.year

    def window_mean(series, s0, e0):
        return float(series.loc[pd.Timestamp(s0):pd.Timestamp(e0)].sum()) / ((e0 - s0).days + 1)

    current = window_mean(cd_daily, start, end)
    years = []
    for y in range(data_start.year, data_end.year + 1):
        s_y = _shift_year(start, y)
        e_y = s_y + timedelta(days=n - 1)
        if s_y - timedelta(days=pad) < data_start or e_y + timedelta(days=pad) > data_end:
            continue
        years.append(
            {
                "year": y,
                "cell_days_per_day": _r(window_mean(cd_daily, s_y - timedelta(days=pad), e_y + timedelta(days=pad)), 2),
                "detections": int(det_daily.loc[pd.Timestamp(s_y):pd.Timestamp(e_y)].sum()),
                "selected": y == start.year,
                "in_baseline": y != start.year and _same_era(y, start.year),
            }
        )
    base = np.array([y["cell_days_per_day"] for y in years if y["in_baseline"]])
    if len(base) < 3:
        return {"years": years, "verdict": None}
    med = float(np.median(base))
    mad = float(np.median(np.abs(base - med))) * 1.4826
    spread = mad if mad > 1e-9 else (float(base.std()) or 1.0)
    z = (current - med) / spread
    pct = 100 * float((base <= current).mean())
    label = (
        "Extreme" if z >= 3 else "Well above normal" if z >= 2 else "Above normal" if z >= 1
        else "Normal" if z > -1 else "Below normal"
    )
    return {
        "years": years,
        "verdict": {
            "label": label,
            "z": _r(z, 2),
            "percentile": _r(pct, 0),
            "current": _r(current, 2),
            "median": _r(med, 2),
            "ratio": _r(current / med, 2) if med > 0 else None,
            "baseline": _baseline_text([y["year"] for y in years if y["in_baseline"]], start.year, " (±3 days)" if pad else ""),
            "baseline_years": int(len(base)),
            "unit": "fire cell-days per day",
        },
    }


PAST_METRICS = [
    # key, label, decimals
    ("detections", "Detections", 0),
    ("per_day", "Detections per day", 2),
    ("cell_days", "Fire cell-days", 0),
    ("active_days", "Active days", 0),
    ("total_frp", "Total FRP (MW)", 0),
    ("mean_frp", "Average FRP (MW)", 1),
    ("max_frp", "Maximum FRP (MW)", 1),
    ("high_intensity_share", "High-intensity share (%)", 1),
    ("night_share", "Night detections (%)", 1),
]


def _ordinal(n: int) -> str:
    return f"{n}{'th' if 11 <= n % 100 <= 13 else {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th')}"


def _rank_text(rank: int, n: int) -> str:
    """'Highest of 26 years', '3rd highest of 26 years', '2nd lowest of 26 years'."""
    if rank <= n / 2:
        return f"Highest of {n} years" if rank == 1 else f"{_ordinal(rank)} highest of {n} years"
    low = n - rank + 1
    return f"Lowest of {n} years" if low == 1 else f"{_ordinal(low)} lowest of {n} years"


def past_comparison(all_det: pd.DataFrame, start: date, end: date, data_start: date, data_end: date) -> dict | None:
    """Detailed comparison of [start, end] with the same calendar window in every other year.

    Returns per-year metrics, a baseline (same sensor era, selected year
    excluded) with median and 10th–90th percentile range for every metric, the
    day-by-day normal range, cumulative curves for every year, and the days
    that were unusually active for their date.
    """
    n = (end - start).days + 1
    if n > 366:
        return None
    pad = 3 if n == 1 else 0  # a single day is shown within its week
    era_start = VIIRS_START_YEAR if start.year >= VIIRS_START_YEAR else data_start.year

    # Daily series over the whole record (one groupby, then cheap slicing per year).
    full_idx = pd.date_range(pd.Timestamp(data_start), pd.Timestamp(data_end), freq="D")
    g = all_det.groupby("date")
    det = g.size().reindex(full_idx, fill_value=0).to_numpy()
    # Intensity per pixel differs between MODIS and VIIRS, so each year's window
    # uses one sensor: VIIRS from Feb 2012, MODIS before (baselines share the era).
    per_sensor = {}
    for s in (MODIS, VIIRS):
        part = all_det[all_det["sensor"] == s]
        gs = part.groupby("date")
        per_sensor[s] = (
            gs.size().reindex(full_idx, fill_value=0).to_numpy(),
            gs["frp"].sum().reindex(full_idx, fill_value=0).to_numpy(),
            gs["frp"].max().reindex(full_idx, fill_value=0).to_numpy(),
            part[part["frp"] >= HIGH_FRP_MW].groupby("date").size().reindex(full_idx, fill_value=0).to_numpy(),
        )
    night = all_det[~all_det["day"]].groupby("date").size().reindex(full_idx, fill_value=0).to_numpy()
    cdays = all_det.drop_duplicates(["ci", "cj", "date"]).groupby("date").size().reindex(full_idx, fill_value=0).to_numpy()

    def offset(d: date) -> int:
        return (d - data_start).days

    years = []
    profiles = {}
    for y in range(data_start.year, data_end.year + 1):
        s_y = _shift_year(start, y)
        e_y = s_y + timedelta(days=n - 1)
        if s_y - timedelta(days=pad) < data_start or e_y + timedelta(days=pad) > data_end:
            continue
        i0, i1 = offset(s_y), offset(e_y) + 1
        d = det[i0:i1].sum()
        s_det, s_frp, s_max, s_high = per_sensor[intensity.sensor_for(s_y)]
        di = s_det[i0:i1].sum()
        years.append({
            "year": y,
            "start": s_y.isoformat(),
            "selected": y == start.year,
            "in_baseline": y != start.year and _same_era(y, start.year),
            "detections": int(d),
            "per_day": _r(d / n, 2),
            "cell_days": int(cdays[i0:i1].sum()),
            "active_days": int((det[i0:i1] > 0).sum()),
            "intensity_sensor": intensity.sensor_name(intensity.sensor_for(s_y)),
            "total_frp": _r(s_frp[i0:i1].sum(), 0),
            "mean_frp": _r(s_frp[i0:i1].sum() / di, 1) if di else 0,
            "max_frp": _r(s_max[i0:i1].max(), 1),
            "high_intensity_share": _r(100 * s_high[i0:i1].sum() / di, 1) if di else 0,
            "night_share": _r(100 * night[i0:i1].sum() / d, 1) if d else 0,
        })
        profiles[y] = det[i0 - pad:i1 + pad].astype(float)

    sel = next((r for r in years if r["selected"]), None)
    base = [r for r in years if r["in_baseline"]]
    if sel is None or len(base) < 3:
        return {"years": years, "baseline_years": len(base), "metrics": None}

    metrics = []
    for key, label, nd in PAST_METRICS:
        vals = np.array([r[key] for r in base], dtype=float)
        cur = float(sel[key])
        med = float(np.median(vals))
        all_vals = sorted((r[key] for r in years), reverse=True)
        rank = all_vals.index(sel[key]) + 1
        metrics.append({
            "key": key, "label": label, "decimals": nd,
            "current": cur, "median": _r(med, nd + 1), "mean": _r(vals.mean(), nd + 1),
            "p10": _r(np.percentile(vals, 10), nd + 1), "p90": _r(np.percentile(vals, 90), nd + 1),
            "min": _r(vals.min(), nd), "max": _r(vals.max(), nd),
            "pct_vs_median": _r(100 * (cur - med) / med, 1) if med else None,
            "percentile": _r(100 * float((vals <= cur).mean()), 0),
            "rank": rank, "of": len(years),
        })

    # Rank and "highest/lowest since" use fire cell-days, which stay comparable
    # across the 2012 sensor change (raw detections jump when VIIRS starts).
    # "Since" is only worth saying when at least three years lie in between.
    earlier = [r for r in years if r["year"] < start.year]
    ref = sel["cell_days"]
    above = [r["year"] for r in earlier if r["cell_days"] >= ref]
    below = [r["year"] for r in earlier if r["cell_days"] <= ref]
    first = years[0]["year"]
    what = "this date" if n == 1 else "these dates"
    since = None
    if len(earlier) >= 3 and ref > 0:
        if not above:
            since = f"Highest for {what} in the record (since {first})"
        elif not below:
            since = f"Lowest for {what} in the record (since {first})"
        elif above[-1] <= start.year - 4:
            since = f"Highest for {what} since {above[-1]}"
        elif below[-1] <= start.year - 4:
            since = f"Lowest for {what} since {below[-1]}"
    rank = next(m["rank"] for m in metrics if m["key"] == "cell_days")
    headline = {
        "rank_by": "fire cell-days",
        "rank_text": _rank_text(rank, len(years)),
        "since": since,
        "baseline": _baseline_text([r["year"] for r in base], start.year, " (±3 days for the daily view)" if pad else ""),
        "baseline_years": len(base),
    }

    # Day-by-day normal range and cumulative curves.
    bp = np.array([profiles[r["year"]] for r in base])
    cur_p = profiles[start.year]
    profile = {
        "start": (start - timedelta(days=pad)).isoformat(),
        "pad": pad,
        "current": cur_p.astype(int).tolist(),
        "median": [_r(v, 2) for v in np.median(bp, axis=0)],
        "mean": [_r(v, 2) for v in bp.mean(axis=0)],
        "p10": [_r(v, 2) for v in np.percentile(bp, 10, axis=0)],
        "p90": [_r(v, 2) for v in np.percentile(bp, 90, axis=0)],
        "max": [_r(v, 0) for v in bp.max(axis=0)],
    }
    out = {"years": years, "baseline_years": len(base), "metrics": metrics, "headline": headline, "profile": profile}
    if n >= 7:
        cb = np.cumsum(bp[:, pad:len(cur_p) - pad], axis=1)
        out["cumulative"] = {
            "current": np.cumsum(cur_p[pad:len(cur_p) - pad]).astype(int).tolist(),
            "median": [_r(v, 1) for v in np.median(cb, axis=0)],
            "p10": [_r(v, 1) for v in np.percentile(cb, 10, axis=0)],
            "p90": [_r(v, 1) for v in np.percentile(cb, 90, axis=0)],
            "years": [{"year": r["year"], "values": np.cumsum(profiles[r["year"]][pad:len(cur_p) - pad]).astype(int).tolist()} for r in base],
        }
        # Days that were unusually active for their date (above every past year or the 90th percentile).
        p90 = np.percentile(bp, 90, axis=0)
        med = np.median(bp, axis=0)
        mx = bp.max(axis=0)
        days = [
            {"date": (start + timedelta(days=i - pad)).isoformat(), "detections": int(cur_p[i]), "median": _r(med[i], 1),
             "p90": _r(p90[i], 1), "record": bool(cur_p[i] > mx[i])}
            for i in range(pad, len(cur_p) - pad) if cur_p[i] > max(p90[i], 0) and cur_p[i] >= 3
        ]
        days.sort(key=lambda d: d["detections"] - d["p90"], reverse=True)
        out["unusual_days"] = days[:10]
        out["unusual_day_count"] = len(days)
    return out


def era_comparison(all_det: pd.DataFrame, data_start: date, data_end: date, span: int = 5) -> dict | None:
    """Recent full years vs the same number of earlier full years (both in the VIIRS era)."""
    last_full = data_end.year if data_end >= date(data_end.year, 12, 31) else data_end.year - 1
    recent = (last_full - span + 1, last_full)
    earlier = (recent[0] - span, recent[0] - 1)
    if earlier[0] < max(VIIRS_START_YEAR, data_start.year):
        return None
    yrs = all_det["date"].dt.year
    out = {}
    for name, (y0, y1) in (("earlier", earlier), ("recent", recent)):
        part = all_det[(yrs >= y0) & (yrs <= y1)]
        moy = part.groupby(part["date"].dt.month).size().reindex(range(1, 13), fill_value=0).to_numpy() / span
        cd = part.drop_duplicates(["ci", "cj", "date"]).shape[0] / span
        out[name] = {
            "years": f"{y0}–{y1}", "monthly": [_r(v, 1) for v in moy],
            "per_year": _r(len(part) / span, 0), "cell_days_per_year": _r(cd, 0),
            # per-pixel intensity from VIIRS only (both windows are after 2012)
            "mean_frp": _r(part.loc[part["sensor"] == VIIRS, "frp"].mean(), 1) if (part["sensor"] == VIIRS).any() else 0,
            "high_intensity_share": _r(100 * (part.loc[part["sensor"] == VIIRS, "frp"] >= HIGH_FRP_MW).mean(), 1) if (part["sensor"] == VIIRS).any() else 0,
            "peak_month": int(np.argmax(moy)) + 1 if len(part) else None,
        }
    e, r = out["earlier"], out["recent"]
    out["change"] = {k: (_r(100 * (r[k] - e[k]) / e[k], 1) if e[k] else None) for k in ("per_year", "cell_days_per_year", "mean_frp", "high_intensity_share")}
    return out


def _apply_harmonised(out: dict, harm: pd.DataFrame, s0: date, e0: date) -> None:
    """Year and month views on the harmonised VIIRS-equivalent scale (model v3.1)."""
    first = pd.Timestamp(s0.year, s0.month, 1)
    h = harm[(pd.to_datetime(dict(year=harm["year"], month=harm["month"], day=1)) >= first)
             & (pd.to_datetime(dict(year=harm["year"], month=harm["month"], day=1)) <= pd.Timestamp(e0))]
    from .harmonised import yearly_band

    by = yearly_band(h).rename(columns={"value": "v"})
    for r in out["yearly"]:
        y = r["year"]
        if y in by.index:
            b = by.loc[y]
            r["raw_cell_days"] = r["cell_days"]
            r["cell_days"] = _r(float(b.v), 0)
            r["lo"], r["hi"] = _r(float(b.lo), 0), _r(float(b.hi), 0)
            r["source"] = "converted" if b.conv >= 12 else "observed" if b.conv == 0 else "mixed"
        else:  # 2000-2002: Terra only, outside the model
            r["raw_cell_days"] = r["cell_days"]
            r["cell_days"] = None
            r["source"] = "not harmonised"
    full = [r for r in out["yearly"] if not r["partial"] and r["cell_days"] is not None]
    if full:
        out["peak_year"] = max(full, key=lambda r: r["cell_days"])["year"]
    years = [y for y in out["month_matrix"]["years"] if y in by.index]
    hv = h.set_index(["year", "month"])
    out["month_matrix"] = {
        "years": years,
        "values": [[_r(float(hv["value"].get((y, m), 0)), 0) for m in range(1, 13)] for y in years],
        "converted": [[bool(hv["source"].get((y, m), "") == "converted") for m in range(1, 13)] for y in years],
        "unit": "fire cell-days (VIIRS-equivalent)",
        "partial": [e0.year, e0.month] if (pd.Timestamp(e0) + pd.Timedelta(days=1)).day != 1 else None,
    }
    full_years = [y for y in years if not any(r["year"] == y and r["partial"] for r in out["yearly"])]
    if full_years:
        moy = h[h["year"].isin(full_years)].groupby("month")["value"].sum().reindex(range(1, 13), fill_value=0) / len(full_years)
        out["seasonal"] = [_r(float(v), 1) for v in moy.to_numpy()]
        out["seasonal_unit"] = "fire cell-days (VIIRS-equivalent)"
        out["peak_month"] = int(np.argmax(moy.to_numpy())) + 1


def side_analytics(all_det: pd.DataFrame, area, start: date | None, end: date | None, data_start: date, data_end: date, harm: pd.DataFrame | None = None, harm_summary: dict | None = None, full_det: pd.DataFrame | None = None) -> dict:
    """All modules for one side: an area (or None) over a period (or all history)."""
    has_dates = start is not None and end is not None
    s0, e0 = (start, end) if has_dates else (data_start, data_end)
    sel = all_det[(all_det["date"] >= pd.Timestamp(s0)) & (all_det["date"] <= pd.Timestamp(e0))]
    n_days = (e0 - s0).days + 1
    km2 = area_km2(area)
    # Intensity: per-pixel statistics from one sensor (VIIRS from Feb 2012, MODIS
    # before); total FRP on the VIIRS scale (see intensity.py).
    isel = intensity.one_sensor(sel, s0)
    frp = isel["frp"].to_numpy()
    calibrated = intensity.calibration() is not None
    hfrp = intensity.harmonised_frp(sel) if calibrated else sel["frp"].to_numpy()

    det_daily_all = all_det.groupby("date").size()
    cd_daily_all = all_det.drop_duplicates(["ci", "cj", "date"]).groupby("date").size()
    idx = pd.date_range(pd.Timestamp(s0), pd.Timestamp(e0), freq="D")
    daily = det_daily_all.reindex(idx, fill_value=0).to_numpy()
    fire_days = daily[daily > 0]
    cell_days = int(sel.drop_duplicates(["ci", "cj", "date"]).shape[0])

    totals = {
        "detections": int(len(sel)),
        "total_frp": _r(hfrp.sum(), 0),  # VIIRS scale
        "intensity_sensor": intensity.sensor_name(intensity.sensor_for(s0)),
        "mean_frp": _r(frp.mean(), 1) if len(frp) else 0,
        "max_frp": _r(frp.max(), 1) if len(frp) else 0,
        "active_days": int(len(fire_days)),
        "active_day_share": _r(100 * len(fire_days) / n_days, 1),
        "cell_days": cell_days,
        "active_cells": int(sel.groupby(["ci", "cj"]).ngroups) if len(sel) else 0,
        "high_intensity": int((frp >= HIGH_FRP_MW).sum()),
        "high_intensity_share": _r(100 * (frp >= HIGH_FRP_MW).mean(), 1) if len(frp) else 0,
        # high-intensity fire cell-days, >= 100 MW on the VIIRS scale (both eras)
        "high_cell_days": int(len(intensity.high_cell_days(sel))) if calibrated and len(sel) else 0,
        # fair comparison units
        "per_day": _r(len(sel) / n_days, 2),
        "per_1000km2": _r(1000 * len(sel) / km2, 2),
        "per_1000km2_per_day": _r(1000 * len(sel) / km2 / n_days, 3),
        "active_days_per_100": _r(100 * len(fire_days) / n_days, 1),
    }
    if len(isel):
        top = isel.loc[isel["frp"].idxmax()]
        totals["max_frp_place"] = {
            "lat": _r(top["lat"], 4), "lon": _r(top["lon"], 4),
            "date": top["date"].date().isoformat(), "name": _place_name(float(top["lon"]), float(top["lat"])),
        }
    if len(sel):
        peak = int(np.argmax(daily))
        totals["peak_day"] = {"date": (s0 + timedelta(days=peak)).isoformat(), "detections": int(daily[peak])}

    sensors = {
        "modis": int((sel["sensor"] == MODIS).sum()),
        "viirs": int((sel["sensor"] == VIIRS).sum()),
        "viirs_share": _r(100 * (sel["sensor"] == VIIRS).mean(), 1) if len(sel) else 0,
        "high_confidence_share": _r(100 * (sel["conf"] == "high").mean(), 1) if len(sel) else 0,
        "day": int(sel["day"].sum()),
        "night": int((~sel["day"]).sum()),
        "hours": np.bincount(sel["time"].dt.hour.to_numpy(), minlength=24).tolist() if len(sel) else [0] * 24,
        "sensor_era": "MODIS only" if e0.year < VIIRS_START_YEAR else "MODIS + VIIRS" if s0.year >= VIIRS_START_YEAR else "spans the 2012 VIIRS start",
    }

    out = {
        "start": s0.isoformat(),
        "end": e0.isoformat(),
        "whole_history": not has_dates,
        "days": n_days,
        "area_km2": _r(km2, 0),
        "totals": totals,
        "sensors": sensors,
        "per_day_stats": _dist(daily),
        "per_fire_day_stats": _dist(fire_days),
        "frp_stats": _dist(frp),
        "frp_bins": {"labels": FRP_BIN_LABELS, "counts": np.histogram(frp, bins=FRP_BINS)[0].tolist() if len(frp) else [0] * 7},
    }

    if n_days <= MAX_DAILY_POINTS:
        out["daily"] = daily.tolist()

    # Fire types (rules in firetype.py): what share of the fires were wildfires,
    # agricultural burns, industrial sources ...
    if "ftype" in sel.columns:
        from .firetype import TYPES

        ft = sel["ftype"].to_numpy()
        ift = isel["ftype"].to_numpy()
        cdt = sel.drop_duplicates(["ci", "cj", "date"])
        by_month = sel.groupby([sel["date"].dt.month, "ftype"]).size()
        out["fire_types"] = {
            "types": [
                {
                    "id": t["id"], "key": t["key"], "label": t["label"], "color": t["color"],
                    "detections": int((ft == t["id"]).sum()),
                    "share": _r(100 * (ft == t["id"]).mean(), 1) if len(sel) else 0,
                    "cell_days": int((cdt["ftype"] == t["id"]).sum()),
                    "frp": _r(float(hfrp[ft == t["id"]].sum()), 0) if len(sel) else 0,  # VIIRS scale
                    "mean_frp": _r(float(frp[ift == t["id"]].mean()), 1) if (ift == t["id"]).any() else 0,  # one sensor
                }
                for t in TYPES
            ],
            "monthly": {t["key"]: [int(by_month.get((m, t["id"]), 0)) for m in range(1, 13)] for t in TYPES},
        }

    months = sel.groupby(sel["date"].dt.to_period("M")).size()
    out["monthly"] = [{"month": str(m), "detections": int(months.get(m, 0))} for m in pd.period_range(pd.Timestamp(s0), pd.Timestamp(e0), freq="M")]

    # Seasonal pattern: average detections per calendar month across the years in the period.
    moy = sel.groupby(sel["date"].dt.month).size().reindex(range(1, 13), fill_value=0)
    n_years = e0.year - s0.year + 1 if n_days >= 365 else 1  # seasonal = average year
    out["seasonal"] = [_r(v / n_years, 1) for v in moy.to_numpy()]
    out["peak_month"] = int(np.argmax(moy.to_numpy())) + 1 if len(sel) else None

    if n_days >= 365:
        yr = sel.assign(y=sel["date"].dt.year)
        cdy = yr.drop_duplicates(["ci", "cj", "date"]).groupby("y").size()
        dety = yr.groupby("y").size()
        frpy = pd.Series(hfrp, index=sel.index).groupby(yr["y"]).sum()  # VIIRS scale
        years = list(range(s0.year, e0.year + 1))
        out["yearly"] = [
            {"year": y, "detections": int(dety.get(y, 0)), "cell_days": int(cdy.get(y, 0)), "total_frp": _r(frpy.get(y, 0), 0),
             "partial": (y == e0.year and e0 < date(y, 12, 31)) or (y == s0.year and s0 > date(y, 1, 1))}
            for y in years
        ]
        full = [r for r in out["yearly"] if not r["partial"] and r["year"] >= VIIRS_START_YEAR]
        if len(full) >= 4:
            xs = np.array([r["year"] for r in full], dtype=float)
            ys = np.array([r["cell_days"] for r in full], dtype=float)
            slope = float(np.polyfit(xs, ys, 1)[0])
            out["trend"] = {
                "slope": _r(slope, 1),
                "pct_per_year": _r(100 * slope / ys.mean(), 1) if ys.mean() else 0,
                "years": f"{int(xs[0])}–{int(xs[-1])}",
                "unit": "fire cell-days per year",
            }
        full_years = [r for r in out["yearly"] if not r["partial"]] or out["yearly"]
        # By fire cell-days: raw detections jump in 2012 when VIIRS starts.
        out["peak_year"] = max(full_years, key=lambda r: r["cell_days"])["year"] if len(sel) else None
        # Year x month matrix for the calendar heatmap of long periods.
        ym = sel.groupby([sel["date"].dt.year, sel["date"].dt.month]).size()
        out["month_matrix"] = {"years": years, "values": [[int(ym.get((y, m), 0)) for m in range(1, 13)] for y in years], "unit": "detections"}
        if harm is not None:
            _apply_harmonised(out, harm, s0, e0)
        if calibrated and len(sel) and full_det is not None:
            fsel = full_det[(full_det["date"] >= pd.Timestamp(s0)) & (full_det["date"] <= pd.Timestamp(e0))]
            iy = intensity.yearly(fsel)
            for r in out["yearly"]:
                y = r["year"]
                r["frp_modis"] = _r(iy["frp_modis"].get(y, 0), 0)
                r["frp_raw"] = _r(iy["frp_raw"].get(y, 0), 0)
                r["hi_cell_days"] = int(iy["hi_harm"].get(y, 0))
                r["hi_modis"] = int(iy["hi_modis"].get(y, 0))
                r["hi_raw"] = int(iy["hi_raw"].get(y, 0))
            out["intensity_step"] = intensity.step_test(iy) if s0.year <= 2008 and e0.year >= 2017 else None

    # Locations: top cells, recurring hotspots, and (for big areas) regions.
    if len(sel):
        g = sel.groupby(["ci", "cj"])
        cells = pd.DataFrame({
            "detections": g.size(),
            "max_frp": g["frp"].max(),
            "days": g["date"].nunique(),
            "years": g["date"].apply(lambda d: d.dt.year.nunique()),
            "lat": g["lat"].mean(),
            "lon": g["lon"].mean(),
        }).sort_values("detections", ascending=False)
        out["top_cells"] = [
            {"name": _place_name(r.lon, r.lat), "lat": _r(r.lat, 3), "lon": _r(r.lon, 3), "detections": int(r.detections),
             "days": int(r.days), "years": int(r.years), "max_frp": _r(r.max_frp, 1)}
            for r in cells.head(10).itertuples()
        ]
        out["recurring_hotspots"] = int((cells["years"] >= 3).sum())
        city_idx = _nearest_city(sel["lon"].to_numpy(), sel["lat"].to_numpy())
        regions = pd.Series([_CITIES[i][1] for i in city_idx]).value_counts()
        cities = pd.Series([_CITIES[i][0] for i in city_idx]).value_counts()
        out["regions"] = [{"name": k, "detections": int(v)} for k, v in regions.head(12).items()]
        out["cities"] = [{"name": k, "detections": int(v)} for k, v in cities.head(10).items()]
    else:
        out.update(top_cells=[], recurring_hotspots=0, regions=[], cities=[])

    if harm_summary is not None:
        out["harmonisation"] = {**harm_summary, "intensity": intensity.summary(), "intensity_step": out.get("intensity_step")}

    # Verdict against history (no dates: this year to date vs the same window before).
    if has_dates:
        hist = _history(cd_daily_all, det_daily_all, s0, e0, data_start, data_end)
    else:
        hist = _history(cd_daily_all, det_daily_all, date(data_end.year, 1, 1), data_end, data_start, data_end)
        if hist:
            hist["window"] = f"{data_end.year} to date"
    out["history"] = hist

    # Detailed comparison with past years (no dates: this year to date).
    if has_dates:
        out["past"] = past_comparison(all_det, s0, e0, data_start, data_end)
        if out["past"]:
            out["past"]["window"] = None
    else:
        out["past"] = past_comparison(all_det, date(data_end.year, 1, 1), data_end, data_start, data_end)
        if out["past"]:
            out["past"]["window"] = f"{data_end.year} to date"
    if not has_dates or n_days > 366:
        out["eras"] = era_comparison(all_det, data_start, data_end)

    # Seven-day context around a single day.
    if has_dates and n_days == 1:
        ctx = pd.date_range(pd.Timestamp(s0 - timedelta(days=3)), pd.Timestamp(s0 + timedelta(days=3)), freq="D")
        out["context7"] = [{"date": d.date().isoformat(), "detections": int(det_daily_all.get(d, 0))} for d in ctx]
    return out


def comparison(a: dict, b: dict) -> dict:
    """Fair comparison of two sides: normalized differences plus caveats."""
    def pct(x, y):
        return None if not x else _r(100 * (y - x) / x, 1)

    keys = ["detections", "per_day", "per_1000km2", "per_1000km2_per_day", "total_frp", "mean_frp", "max_frp",
            "active_days", "active_days_per_100", "cell_days", "high_intensity", "high_intensity_share", "high_cell_days"]
    diffs = {k: {"a": a["totals"].get(k, 0), "b": b["totals"].get(k, 0), "diff": _r(b["totals"].get(k, 0) - a["totals"].get(k, 0), 2),
                 "pct": pct(a["totals"].get(k, 0), b["totals"].get(k, 0))} for k in keys}

    warnings = []
    if a["days"] != b["days"]:
        warnings.append(f"Periods differ in length ({a['days']} vs {b['days']} days); compare the per-day values.")
    ratio = max(a["area_km2"], b["area_km2"]) / max(1, min(a["area_km2"], b["area_km2"]))
    if ratio > 1.5:
        warnings.append(f"Areas differ in size ({ratio:.1f}×); compare the per 1,000 km² values.")
    if abs(a["sensors"]["viirs_share"] - b["sensors"]["viirs_share"]) > 15:
        warnings.append("Sensor mix differs (VIIRS share), which changes raw detection counts; fire cell-days are fairer.")
    eras = {a["sensors"]["sensor_era"], b["sensors"]["sensor_era"]}
    if len(eras) > 1:
        warnings.append("The two sides fall on different sides of the 2012 VIIRS sensor start; raw counts are not directly comparable.")
    if a["totals"].get("intensity_sensor") != b["totals"].get("intensity_sensor"):
        warnings.append("Per-pixel intensity (mean, maximum, share of 50 MW+) comes from MODIS on one side and VIIRS on the other; compare total FRP and high-intensity fire cell-days, which are on the VIIRS scale.")
    if min(a["totals"]["detections"], b["totals"]["detections"]) < 30:
        warnings.append("Low sample (fewer than 30 detections on one side): interpret with caution.")

    out = {"diffs": diffs, "warnings": warnings}
    if a.get("daily") and b.get("daily") and len(a["daily"]) == len(b["daily"]) and len(a["daily"]) >= 7:
        x, y = np.array(a["daily"], float), np.array(b["daily"], float)
        if x.std() > 0 and y.std() > 0:
            out["daily_correlation"] = _r(np.corrcoef(x, y)[0, 1], 2)
    return out
