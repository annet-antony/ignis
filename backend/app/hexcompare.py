"""Side-by-side profile of two map hexagons the scientist clicks.

For each hexagon (a polygon in lon/lat) and the selected period:

- Fire activity: detections, fire radiative power (total, mean, peak), active
  days, longest run of consecutive fire days, night share, sensors, fire types,
  and a plain behaviour label (single-day flare-up, persistent, intermittent).
- Burnt-area estimate on the VIIRS scale, following the harmonisation's join
  rule: from Feb 2012 the union of VIIRS 375 m fire-pixel footprints inside the
  hexagon; before that the MODIS (~1 km) footprint converted with the region's
  VIIRS/MODIS footprint ratio, measured on 2013-2025 when both flew (with its
  10-90% range), times the hexagon's own local factor on those years
  (footprint_calibration.py: held-out error 52.8% -> 50.6% for ~94 km2 areas,
  40.3% -> 36.7% for ~377 km2). Active-fire pixels flag where fire was seen, not the exact
  scar, so this is an estimate.
- Fire history: in how many years since 2001 the hexagon had fires (recurrence).
- Terrain (Copernicus DEM GLO-30): elevation, slope, share of steep ground,
  and a post-fire landslide flag where burnt land meets steep slopes.
- Land cover (ESA WorldCover 10 m): what the hexagon is made of, and what lay
  under the fire pixels (what burned). People (WorldPop) living in it.

Speed: the fire part is local and instant, so the app first asks for it alone
(quick=True) and then for the full profile. Terrain and land cover are remote
COG reads (about 1.5-3 s, mostly network round trips), done in parallel, and
each hexagon is cached on its own so swapping one hexagon of a pair reuses the
other.

Then a few comparative sentences that say what differs most.
"""

from __future__ import annotations

import json
import os
from functools import lru_cache
import logging
import math
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta

import numpy as np
import pandas as pd

from . import landcover  # sets the GDAL environment before rasterio loads
from .burnscar import STEEP_DEG, _place_name, dem, slope_deg
from .data import MODIS, VIIRS
from .firetype import INDUSTRIAL, TYPES
from .geo import PolygonArea
from . import intensity
from .harmonised import JOIN, join_rule, region_of

log = logging.getLogger(__name__)

PIX_DEG = 0.375 / 110.57  # VIIRS I-band pixel (375 m) in degrees of latitude
PIX_KM2 = 0.375 * 0.375
DEM_STEP_DEG = 1 / 3600  # full 30 m terrain grid (coarser grids flatten slopes)
DEM_MAX_PX = 360
FIRST_YEAR = 2001

# VIIRS / MODIS active-fire footprint ratio per region: summed yearly footprints
# 2013-2025 (both sensors flying, industrial sources excluded), with the 10th and
# 90th percentiles of the yearly ratios. MODIS pixels are ~1 km, VIIRS 375 m, so
# the same fires leave a MODIS footprint about twice as large.
FOOTPRINT_PATH = os.path.join(os.path.dirname(__file__), "..", "..", "data", "harmonization", "footprint_calibration.json")
OVERLAP_END = "2025-12-31"


@lru_cache(maxsize=1)
def _footprint_cal() -> dict:
    """Region ratios (with 10-90% range) and the local-factor constant, from
    data/harmonization/footprint_calibration.py (tested on held-out years)."""
    with open(FOOTPRINT_PATH, encoding="utf-8") as f:
        return json.load(f)

_cache: dict = {}  # one entry per hexagon and period
_lock = threading.Lock()


def _area_km2(coords) -> float:
    lat0 = math.radians(sum(c[1] for c in coords) / len(coords))
    xs = [c[0] * 111.32 * math.cos(lat0) for c in coords]
    ys = [c[1] * 110.57 for c in coords]
    return abs(sum(xs[i] * ys[i - 1] - xs[i - 1] * ys[i] for i in range(len(xs)))) / 2


def _footprint_km2(sel: pd.DataFrame, poly: PolygonArea, lat0: float) -> float:
    """Area of the union of fire-pixel footprints inside the polygon (VIIRS 1 pixel, MODIS 3 x 3)."""
    if not len(sel):
        return 0.0
    dlon = PIX_DEG / max(math.cos(math.radians(lat0)), 0.2)
    gx = np.floor(sel["lon"].to_numpy() / dlon).astype(np.int64)
    gy = np.floor(sel["lat"].to_numpy() / PIX_DEG).astype(np.int64)
    modis = (sel["sensor"] == MODIS).to_numpy()
    cells = [np.stack([gx[~modis], gy[~modis]], 1)]
    # A MODIS pixel (~1 km) covers about 3 x 3 VIIRS pixels.
    for ox in (-1, 0, 1):
        for oy in (-1, 0, 1):
            cells.append(np.stack([gx[modis] + ox, gy[modis] + oy], 1))
    u = np.unique(np.concatenate(cells), axis=0)
    cx, cy = (u[:, 0] + 0.5) * dlon, (u[:, 1] + 0.5) * PIX_DEG
    return float(poly.contains(cx, cy).sum() * PIX_KM2)


def _local_footprint_factor(store, poly: PolygonArea, lat: float, k: float, n0: float) -> tuple[float, float, float]:
    """This area's own VIIRS / (k x MODIS) footprint on Feb 2012-2025, pulled toward 1 by n0 (km2).

    Footprints are summed year by year, as in the calibration. Returns (f, viirs_km2, expected_km2)."""
    ov = store.detections_in(poly.contains, JOIN.date().isoformat(), OVERLAP_END)
    ov = ov[ov["ftype"] != INDUSTRIAL]
    if not len(ov):
        return 1.0, 0.0, 0.0
    v = sum(_footprint_km2(g[g["sensor"] == VIIRS], poly, lat) for _, g in ov.groupby(ov["date"].dt.year))
    m = sum(_footprint_km2(g[g["sensor"] == MODIS], poly, lat) for _, g in ov.groupby(ov["date"].dt.year))
    return (v + n0) / (k * m + n0), v, k * m


def _burnt(sel: pd.DataFrame, poly: PolygonArea, lon: float, lat: float, area: float, store=None) -> dict:
    """Burnt footprint on the VIIRS scale (see the module notes)."""
    after = sel["date"] >= JOIN
    observed = _footprint_km2(sel[after & (sel["sensor"] == VIIRS)], poly, lat)
    modis_before = _footprint_km2(sel[~after & (sel["sensor"] == MODIS)], poly, lat)
    region = str(region_of(np.array([lon]), np.array([lat]))[0])
    cal = _footprint_cal()
    r = cal["region_ratio"][region]
    k, k_lo, k_hi = r["k"], r["p10"], r["p90"]
    f, f_v, f_e = (1.0, 0.0, 0.0)
    if modis_before and store is not None:
        # Small-area calibration: this hexagon's own footprint ratio on the overlap years.
        f, f_v, f_e = _local_footprint_factor(store, poly, lat, k, cal["n0_km2"])
    km2 = min(observed + modis_before * k * f, area)
    lo = min(observed + modis_before * k_lo * f, area)
    hi = min(observed + modis_before * k_hi * f, area)
    source = (
        "none" if not km2
        else "VIIRS observed" if not modis_before
        else "converted from MODIS" if not observed
        else "VIIRS observed + converted from MODIS"
    )
    return {
        "km2": km2,
        "lo": round(lo, 2),
        "hi": round(hi, 2),
        "source": source,
        "converted": bool(modis_before),
        "ratio": {"region": region, "k": k, "lo": k_lo, "hi": k_hi, "local": round(f, 2),
                  "local_viirs_km2": round(f_v, 1), "local_expected_km2": round(f_e, 1)} if modis_before else None,
    }


def _longest_run(days: np.ndarray) -> int:
    if not len(days):
        return 0
    d = np.sort(np.unique(days))
    best = run = 1
    for a, b in zip(d, d[1:]):
        run = run + 1 if b - a == 1 else 1
        best = max(best, run)
    return int(best)


def _fire(sel: pd.DataFrame, start: date, end: date) -> dict:
    n = len(sel)
    if not n:
        return {"detections": 0, "daily": [0] * ((end - start).days + 1)}
    day_idx = (sel["date"] - pd.Timestamp(start)).dt.days.to_numpy()
    daily = np.bincount(day_idx, minlength=(end - start).days + 1)
    active = int(np.count_nonzero(daily))
    peak = int(np.argmax(daily))
    peak_share = float(daily[peak] / n)
    run = _longest_run(day_idx)
    if active == 1 or peak_share >= 0.7:
        behaviour = "Single-day flare-up"
    elif run >= 3:
        behaviour = "Persistent multi-day fire"
    else:
        behaviour = "Intermittent burning"
    one = intensity.one_sensor(sel, start)  # per-pixel FRP: VIIRS from Feb 2012, MODIS before
    frp = one["frp"].to_numpy() if len(one) else sel["frp"].to_numpy()
    total_frp = float(intensity.harmonised_frp(sel).sum()) if intensity.calibration() else float(sel["frp"].sum())
    night = (~sel["day"].astype(bool)).to_numpy() if "day" in sel else np.zeros(n, bool)
    types = sel["ftype"].value_counts()
    return {
        "detections": n,
        "daily": daily.tolist(),
        "first": sel["time"].min().isoformat(),
        "last": sel["time"].max().isoformat(),
        "duration_h": round((sel["time"].max() - sel["time"].min()).total_seconds() / 3600, 1),
        "active_days": active,
        "longest_run": run,
        "peak_day": (start + timedelta(days=peak)).isoformat(),
        "peak_day_detections": int(daily[peak]),
        "behaviour": behaviour,
        "frp_total": round(total_frp, 1),  # VIIRS scale
        "intensity_sensor": intensity.sensor_name(intensity.sensor_for(start)),
        "frp_mean": round(float(frp.mean()), 1),
        "frp_max": round(float(frp.max()), 1),
        "frp_p90": round(float(np.percentile(frp, 90)), 1),
        "night_share": round(float(night.mean()), 3),
        "high_conf_share": round(float((sel["conf"] == "high").mean()), 3),
        "modis": int((sel["sensor"] == MODIS).sum()),
        "viirs": int((sel["sensor"] == VIIRS).sum()),
        "types": [
            {"id": t["id"], "label": t["label"], "color": t["color"], "share": round(int(types.get(t["id"], 0)) / n, 3)}
            for t in TYPES
            if types.get(t["id"], 0)
        ],
    }


def _history(store, poly: PolygonArea, bounds) -> dict:
    det = store.detections
    w, s, e, n = bounds
    near = det[(det["lon"] >= w) & (det["lon"] <= e) & (det["lat"] >= s) & (det["lat"] <= n)]
    near = join_rule(near[(near["ftype"] != INDUSTRIAL) & (near["date"].dt.year >= FIRST_YEAR)])
    inside = near[poly.contains(near["lon"].to_numpy(), near["lat"].to_numpy())]
    last_year = int(det["date"].max().year)
    per_year = inside.groupby(inside["date"].dt.year).size()
    years = [int(y) for y in per_year.index]
    return {
        "first_year": FIRST_YEAR,
        "last_year": last_year,
        "fire_years": len(years),
        "n_years": last_year - FIRST_YEAR + 1,
        "per_year": {str(y): int(per_year.get(y, 0)) for y in range(FIRST_YEAR, last_year + 1)},
        "mean_return_years": round((years[-1] - years[0]) / (len(years) - 1), 1) if len(years) > 1 else None,
    }


def _terrain(poly: PolygonArea, sel: pd.DataFrame) -> dict:
    w, s, e, n = poly.bounds
    out: dict = {}
    try:
        px = int(max(e - w, n - s) / DEM_STEP_DEG)
        z, dx, dy = dem((w, s, e, n), max_px=max(40, min(px, DEM_MAX_PX)))
        ny, nx = z.shape
        lons = w + (np.arange(nx) + 0.5) * dx
        lats = n - (np.arange(ny) + 0.5) * dy
        LON, LAT = np.meshgrid(lons, lats)
        inside = poly.contains(LON.ravel(), LAT.ravel()).reshape(ny, nx) & np.isfinite(z)
        if inside.any():
            sl = slope_deg(z, dx, dy, (s + n) / 2)
            fire_slope = None
            if len(sel):
                ci = np.clip(((sel["lon"].to_numpy() - w) / dx).astype(int), 0, nx - 1)
                ri = np.clip(((n - sel["lat"].to_numpy()) / dy).astype(int), 0, ny - 1)
                v = sl[ri, ci]
                v = v[np.isfinite(v)]
                fire_slope = round(float(v.mean()), 1) if len(v) else None
            out["terrain"] = {
                "elev_mean": round(float(np.nanmean(z[inside]))),
                "elev_min": round(float(np.nanmin(z[inside]))),
                "elev_max": round(float(np.nanmax(z[inside]))),
                "slope_mean": round(float(np.nanmean(sl[inside])), 1),
                "steep_share": round(float((sl[inside] >= STEEP_DEG).mean()), 3),
                "fire_slope_mean": fire_slope,
                "resolution_m": round(dy * 110570),
            }
    except Exception as exc:
        log.warning("Hexagon terrain failed: %s", exc)
    return out


def _land(poly: PolygonArea, sel: pd.DataFrame) -> dict:
    w, s, e, n = poly.bounds
    out: dict = {}
    try:
        nx, ny, dx, dy = landcover._grid((w, s, e, n))
        lc = landcover.worldcover((w, s, e, n), nx, ny)
        lons = w + (np.arange(nx) + 0.5) * dx
        lats = n - (np.arange(ny) + 0.5) * dy
        LON, LAT = np.meshgrid(lons, lats)
        inside = poly.contains(LON.ravel(), LAT.ravel()).reshape(ny, nx)
        cls = lc[inside]
        total = max(1, int((cls > 0).sum()))
        burned_cls = None
        if len(sel):
            ci = np.clip(((sel["lon"].to_numpy() - w) / dx).astype(int), 0, nx - 1)
            ri = np.clip(((n - sel["lat"].to_numpy()) / dy).astype(int), 0, ny - 1)
            burned_cls = lc[ri, ci]
        cover = []
        for cid, (key, label, color, fuel) in landcover.CLASSES.items():
            share = int((cls == cid).sum()) / total
            burned = float((burned_cls == cid).mean()) if burned_cls is not None and len(burned_cls) else 0.0
            if share >= 0.005 or burned >= 0.005:
                cover.append({"key": key, "label": label, "color": "#%02x%02x%02x" % color, "share": round(share, 3), "burned_share": round(burned, 3), "fuel": fuel})
        cover.sort(key=lambda c: -c["share"])
        fuel_w = np.zeros(256)
        for cid, (*_, fuel) in landcover.CLASSES.items():
            fuel_w[cid] = fuel
        out["land"] = {
            "cover": cover,
            "fuel_index": round(float(fuel_w[cls].mean()), 2) if len(cls) else None,  # 0 nothing to burn .. 1 all forest/shrub
        }
        pop = landcover.population((w, s, e, n), nx, ny)
        if pop is not None:
            out["land"]["people"] = int(round(float(pop[inside].sum())))
    except Exception as exc:
        log.warning("Hexagon land cover failed: %s", exc)
    return out


def _profile(store, coords, start: date, end: date, quick: bool = False) -> dict:
    """quick: only the local fire data; no place name, terrain or land cover (remote)."""
    poly = PolygonArea(type="polygon", coords=[tuple(c) for c in coords])
    w, s, e, n = poly.bounds
    lon, lat = (w + e) / 2, (s + n) / 2
    sel = join_rule(store.detections_in(poly.contains, start.isoformat(), end.isoformat()))
    area = _area_km2(poly.coords)
    b = _burnt(sel, poly, lon, lat, area, None if quick else store)
    burnt = b["km2"]
    fire = _fire(sel, start, end)
    with ThreadPoolExecutor(max_workers=3) as ex:  # the remote reads at once
        f_place = None if quick else ex.submit(_place_name, lon, lat)
        f_terrain = None if quick else ex.submit(_terrain, poly, sel)
        f_land = None if quick else ex.submit(_land, poly, sel)
        hist = _history(store, poly, (w, s, e, n))
        place = f_place.result() if f_place else None
        terrain = f_terrain.result() if f_terrain else {}
        land = f_land.result() if f_land else {}
    out = {
        "center": [round(lon, 4), round(lat, 4)],
        "place": place,
        "area_km2": round(area, 2),
        "burnt_km2": round(burnt, 2),
        "burnt_share": round(burnt / area, 3) if area else 0,
        "burnt_band": [b["lo"], b["hi"]] if b["converted"] else None,
        "burnt_source": b["source"],
        "burnt_ratio": b["ratio"],
        "fire": fire,
        "history": hist,
        "complete": not quick,
        **terrain,
        **land,
    }
    t = out.get("terrain")
    if t and burnt:
        # Burnt land on steep slopes is where debris flows start after the fire.
        steep_burnt = burnt * t["steep_share"]
        out["landslide"] = {
            "steep_burnt_km2": round(steep_burnt, 2),
            "level": "High" if steep_burnt >= 1 or (t["steep_share"] >= 0.3 and out["burnt_share"] >= 0.2)
            else "Moderate" if steep_burnt >= 0.2 or t["steep_share"] >= 0.15
            else "Low",
        }
    return out


def _ratio(a: float, b: float) -> str:
    return f"{a / b:.1f}×" if b else "∞×"


def _insights(p: list[dict]) -> list[str]:
    if len(p) < 2:
        return []
    a, b = p
    out = []
    fa, fb = a["fire"], b["fire"]
    if a["burnt_source"] != b["burnt_source"] and "none" not in (a["burnt_source"], b["burnt_source"]):
        out.append(
            f"The footprints come from different sensor eras (hexagon 1: {a['burnt_source']}; hexagon 2: {b['burnt_source']}). "
            "Both are on the VIIRS scale, but the converted one carries a wider range."
        )
    if a["burnt_km2"] or b["burnt_km2"]:
        big, small, bi = (a, b, 1) if a["burnt_km2"] >= b["burnt_km2"] else (b, a, 2)
        if small["burnt_km2"] and big["burnt_km2"] < 1.15 * small["burnt_km2"]:
            out.append(f"Both hexagons have a similar fire footprint (about {big['burnt_km2']} km²).")
        elif small["burnt_km2"]:
            out.append(f"Hexagon {bi} has the larger fire footprint: {big['burnt_km2']} km² vs {small['burnt_km2']} km² ({_ratio(big['burnt_km2'], small['burnt_km2'])}).")
        else:
            out.append(f"Only hexagon {bi} burned in this period ({big['burnt_km2']} km² fire footprint).")
    if fa.get("detections") and fb.get("detections"):
        hi, lo, i = (fa, fb, 1) if fa["frp_mean"] >= fb["frp_mean"] else (fb, fa, 2)
        if hi["frp_mean"] >= 1.3 * lo["frp_mean"]:
            out.append(f"Fires in hexagon {i} burned hotter: {hi['frp_mean']} MW per detection on average vs {lo['frp_mean']} MW.")
        if fa["behaviour"] != fb["behaviour"]:
            out.append(f"Different fire behaviour: hexagon 1 was a {fa['behaviour'].lower()} ({fa['active_days']} fire days), hexagon 2 a {fb['behaviour'].lower()} ({fb['active_days']} fire days).")
        if abs(fa["night_share"] - fb["night_share"]) >= 0.15:
            i = 1 if fa["night_share"] > fb["night_share"] else 2
            out.append(f"Hexagon {i} kept burning through the night more often ({round(100 * max(fa['night_share'], fb['night_share']))}% of detections vs {round(100 * min(fa['night_share'], fb['night_share']))}%), a sign of dry fuels.")
    ha, hb = a["history"], b["history"]
    if ha["fire_years"] != hb["fire_years"]:
        i = 1 if ha["fire_years"] > hb["fire_years"] else 2
        h = ha if i == 1 else hb
        o = hb if i == 1 else ha
        out.append(f"Hexagon {i} is the more recurrent fire spot: it burned in {h['fire_years']} of {h['n_years']} years, against {o['fire_years']}.")
    ta, tb = a.get("terrain"), b.get("terrain")
    if ta and tb and abs(ta["slope_mean"] - tb["slope_mean"]) >= 3:
        i = 1 if ta["slope_mean"] > tb["slope_mean"] else 2
        out.append(f"Hexagon {i} sits on steeper ground ({max(ta['slope_mean'], tb['slope_mean'])}° vs {min(ta['slope_mean'], tb['slope_mean'])}° mean slope): faster uphill spread, and more debris-flow risk once burnt.")
    la, lb = a.get("land"), b.get("land")
    if la and lb and la.get("fuel_index") is not None and lb.get("fuel_index") is not None and abs(la["fuel_index"] - lb["fuel_index"]) >= 0.15:
        i = 1 if la["fuel_index"] > lb["fuel_index"] else 2
        out.append(f"Hexagon {i} holds more burnable vegetation (fuel index {max(la['fuel_index'], lb['fuel_index'])} vs {min(la['fuel_index'], lb['fuel_index'])}).")
    return out


def _cached_profile(store, coords, start: date, end: date, quick: bool = False) -> dict:
    key = json.dumps([[round(x, 4) for x in c] for c in coords]) + start.isoformat() + end.isoformat()
    with _lock:
        if key in _cache:  # a full profile serves quick requests too
            return _cache[key]
    if quick:
        return _profile(store, coords, start, end, quick=True)
    with _lock:
        if key in _cache:
            return _cache[key]
    prof = _profile(store, coords, start, end)
    with _lock:
        if len(_cache) > 128:
            _cache.pop(next(iter(_cache)))
        _cache[key] = prof
    return prof


def compare(store, cells: list[list[list[float]]], start: date, end: date, quick: bool = False) -> dict:
    with ThreadPoolExecutor(max_workers=2) as ex:
        profiles = list(ex.map(lambda c: _cached_profile(store, c, start, end, quick), cells))
    return {"start": start.isoformat(), "end": end.isoformat(), "hexagons": profiles, "insights": _insights(profiles)}
