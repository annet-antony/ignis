"""What kind of fire each detection is: wildfire, agricultural burn, industrial
or urban, using rules on data the app already holds.

Inputs
------
* FIRMS detections: position, date/time, FRP, day/night, and in archive files
  the `type` flag (2 = static land source such as a refinery or factory).
* Persistence: how often the same ~1 km spot burns across the 25-year record.
  Industrial sources burn on many days every year; fields and forests do not.
* Land under each detection: ESA WorldCover on a ~300 m grid over Italy
  (trees, shrubs, grass, crops, built-up, ...), read once and cached.
* Optional: EFFIS burnt-area perimeters (data/raw/effis_burnt_areas.geojson,
  downloaded from the EFFIS website). A detection inside a perimeter of the
  same year is a confirmed wildfire.

Detections are first grouped into fire events: detections in neighbouring
~1 km cells on the same or the next day belong to one event. Rules then work
on each event:

1. known static source, or a very persistent small spot  -> Industrial
2. mostly built-up land, small, not spreading           -> Urban / built-up
3. vegetation (or a large cropland run) that spreads over several cells or
   days, or burns intensely                              -> Wildfire
4. cropland, small, one day, in a residue-burning month  -> Agricultural burn
5. anything else                                         -> Uncertain
"""

from __future__ import annotations

import json
import logging
import os
import time

import numpy as np
import pandas as pd
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

log = logging.getLogger(__name__)

WILDFIRE, AGRICULTURAL, INDUSTRIAL, URBAN, UNCERTAIN = 0, 1, 2, 3, 4
# Colour-blind safe (Paul Tol, "vibrant"): no red/green pair; distinct under
# deuteranopia, protanopia and tritanopia.
TYPES = [
    {"id": WILDFIRE, "key": "wildfire", "label": "Wildfire", "color": "#CC3311"},
    {"id": AGRICULTURAL, "key": "agricultural", "label": "Agricultural burn", "color": "#009988"},
    {"id": INDUSTRIAL, "key": "industrial", "label": "Industrial / static source", "color": "#0077BB"},
    {"id": URBAN, "key": "urban", "label": "Urban / built-up", "color": "#33BBEE"},
    {"id": UNCERTAIN, "key": "uncertain", "label": "Uncertain", "color": "#BBBBBB"},
]

FINE = 0.01  # event / persistence cell, degrees (~1 km)
# Months when crop residues are burnt in Italy: pruning and olive residues in
# autumn-winter-spring, stubble after the harvest in summer.
BURN_MONTHS = {1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12}

WOODY = [10, 20, 95]  # trees, shrubs, mangroves
GRASS = [30, 90, 100]  # grassland (also fallow/stubble), wetland, moss
CROP = [40]
BUILT = [50]
BARE = [60]

ITALY_BOUNDS = (6.0, 35.0, 19.0, 47.5)
LC_STEP = 0.003  # ~300 m
CACHE_DIR = os.path.join(os.path.dirname(__file__), "..", "..", "data", "cache")
LC_PATH = os.path.join(CACHE_DIR, "worldcover_italy_300m.npz")
EFFIS_PATH = os.path.join(os.path.dirname(__file__), "..", "..", "data", "raw", "effis_burnt_areas.geojson")

RULES = [
    "Industrial / static source: FIRMS flags the spot as a static source, or the same ~1 km spot burns on 4+ days in each of 3+ years (or 60+ days in total) and either a quarter of its detections are at night or it sits on built-up/bare land; the event stays small.",
    "Urban / built-up: at least half of the detections are on built-up land and the event covers at most 3 cells of ~1 km.",
    "Wildfire: woodland (trees/shrubs 30%+) that spreads (4+ cells, or 2+ days) or burns intensely (FRP 40 MW+); any vegetation that spreads; large farmland runs (6+ cells). Inside an EFFIS perimeter of the same year it is always a wildfire.",
    "Agricultural burn: farmland (crops, or fallow/stubble mapped as grassland, little woodland), at most 3 cells, one day, below 40 MW, in a residue-burning month (Jun-Apr).",
    "Uncertain: none of the above (e.g. a small one-day fire on grassland).",
]


def italy_landcover():
    """WorldCover classes on a ~300 m grid over Italy, cached on disk. None if unavailable."""
    if os.path.exists(LC_PATH):
        z = np.load(LC_PATH)
        return z["lc"], tuple(z["bounds"]), float(z["step"])
    try:
        from .landcover import worldcover

        w, s, e, n = ITALY_BOUNDS
        nx, ny = int(round((e - w) / LC_STEP)), int(round((n - s) / LC_STEP))
        t0 = time.time()
        lc = worldcover(ITALY_BOUNDS, nx, ny)
        os.makedirs(CACHE_DIR, exist_ok=True)
        np.savez_compressed(LC_PATH, lc=lc, bounds=np.array(ITALY_BOUNDS), step=LC_STEP)
        log.info("WorldCover grid for Italy built in %.1fs (%dx%d)", time.time() - t0, nx, ny)
        return lc, ITALY_BOUNDS, LC_STEP
    except Exception as exc:  # no network: classify without land cover
        log.warning("WorldCover unavailable, fire types use persistence and spread only: %s", exc)
        return None


def _sample(lc_grid, lon, lat):
    if lc_grid is None:
        return np.zeros(len(lon), dtype=np.uint8)
    lc, (w, s, e, n), step = lc_grid
    c = np.floor((lon - w) / step).astype(int)
    r = np.floor((n - lat) / step).astype(int)
    ok = (c >= 0) & (c < lc.shape[1]) & (r >= 0) & (r < lc.shape[0])
    out = np.zeros(len(lon), dtype=np.uint8)
    out[ok] = lc[r[ok], c[ok]]
    return out


def _effis_mask(lc_grid):
    """Rasterised EFFIS perimeters on the ~300 m grid: (bit mask, first year).

    Bit k of a cell is set when the cell lies inside a perimeter of year
    first_year + k, so a spot that burned in several years keeps all of them."""
    if lc_grid is None or not os.path.exists(EFFIS_PATH):
        return None
    try:
        from rasterio.features import rasterize
        from rasterio.transform import from_origin

        lc, (w, s, e, n), step = lc_grid
        with open(EFFIS_PATH, encoding="utf-8") as f:
            gj = json.load(f)
        shapes = []
        for ft in gj.get("features", []):
            props = ft.get("properties") or {}
            raw = props.get("FIREDATE") or props.get("firedate") or props.get("year") or props.get("YEAR")
            year = int(str(raw)[:4]) if raw else 0
            if ft.get("geometry") and year:
                shapes.append((ft["geometry"], year))
        if not shapes:
            return None
        first = min(y for _, y in shapes)
        mask = np.zeros(lc.shape, dtype=np.uint32)
        tf = from_origin(w, n, step, step)
        for year in sorted({y for _, y in shapes}):
            if year - first >= 32:
                continue
            geoms = [(g, 1) for g, y in shapes if y == year]
            hit = rasterize(geoms, out_shape=lc.shape, transform=tf, fill=0, dtype="uint8")
            mask |= hit.astype(np.uint32) << np.uint32(year - first)
        log.info("EFFIS perimeters loaded: %d (%d-%d)", len(shapes), first, max(y for _, y in shapes))
        return mask, first
    except Exception as exc:
        log.warning("Could not read EFFIS perimeters: %s", exc)
        return None


def classify(det: pd.DataFrame, static_points: pd.DataFrame | None = None) -> tuple[np.ndarray, dict]:
    """Fire type (0-4) for every detection, plus a short summary for the log/API."""
    t0 = time.time()
    n = len(det)
    if n == 0:
        return np.zeros(0, dtype=np.int8), {}
    lon, lat = det["lon"].to_numpy(), det["lat"].to_numpy()
    fi = np.floor(lat / FINE).astype(np.int64)
    fj = np.floor(lon / FINE).astype(np.int64)
    day = ((det["date"] - pd.Timestamp("2000-01-01")).dt.days).to_numpy().astype(np.int64)

    # --- Events: connected (cell, day) nodes, linking 8 neighbours on the same or next day.
    code = (fi + 10_000) * 10**10 + (fj + 10_000) * 10**5 + day  # unique per (cell, day)
    nodes, inv = np.unique(code, return_inverse=True)
    ni = nodes // 10**10
    nj = (nodes // 10**5) % 10**5
    nd = nodes % 10**5
    rows, cols = [], []
    for di in (-1, 0, 1):
        for dj in (-1, 0, 1):
            for dd in (0, 1):
                if dd == 0 and (di, dj) <= (0, 0):  # each same-day pair once
                    continue
                nb = (ni + di) * 10**10 + (nj + dj) * 10**5 + nd + dd
                pos = np.searchsorted(nodes, nb)
                pos = np.clip(pos, 0, len(nodes) - 1)
                hit = nodes[pos] == nb
                rows.append(np.nonzero(hit)[0])
                cols.append(pos[hit])
    r = np.concatenate(rows)
    c = np.concatenate(cols)
    graph = coo_matrix((np.ones(len(r), dtype=np.int8), (r, c)), shape=(len(nodes), len(nodes)))
    _, node_event = connected_components(graph, directed=False)
    event = node_event[inv]

    # --- Land cover under each detection.
    lc_grid = italy_landcover()
    lc = _sample(lc_grid, lon, lat)
    is_woody, is_grass, is_crop = np.isin(lc, WOODY), np.isin(lc, GRASS), np.isin(lc, CROP)
    is_built, is_bare = np.isin(lc, BUILT), np.isin(lc, BARE)

    # --- Persistence of each ~1 km cell over the record.
    years = det["date"].dt.year.to_numpy()
    cell = (fi + 10_000) * 100_000 + (fj + 10_000)
    cd = pd.DataFrame({"cell": cell, "day": day, "year": years}).drop_duplicates(["cell", "day"])
    per_year = cd.groupby(["cell", "year"]).size()
    busy_years = (per_year >= 4).groupby(level=0).sum()
    total_days = cd.groupby("cell").size()
    # Industry burns day and night, year after year; fields burn by day, once or twice a season.
    night = pd.Series(~det["day"].to_numpy().astype(bool), index=cell).groupby(level=0).mean()
    persistent = set(busy_years[busy_years >= 3].index) | set(total_days[total_days >= 60].index)
    persistent_cells = {c for c in persistent if night.get(c, 0) >= 0.25}
    persistent_any = persistent
    static_cells = set()
    if static_points is not None and len(static_points):
        sp = static_points.assign(
            si=np.floor(static_points["lat"].to_numpy() / FINE).astype(np.int64),
            sj=np.floor(static_points["lon"].to_numpy() / FINE).astype(np.int64),
        )
        # VIIRS (375 m) static flags are precise; MODIS (1 km) ones are loose, so a
        # MODIS cell counts only when it is flagged again and again.
        sensor_col = sp["sensor"] if "sensor" in sp else pd.Series(2, index=sp.index)
        n_flags = sp.groupby(["si", "sj"]).size()
        has_viirs = sp[sensor_col == 2].groupby(["si", "sj"]).size()
        keep = set(has_viirs.index) | set(n_flags[n_flags >= 20].index)
        for a, b in keep:
            for da in (-1, 0, 1):
                for db in (-1, 0, 1):
                    static_cells.add((a + da + 10_000) * 100_000 + (b + db + 10_000))
    is_static = np.isin(cell, list(persistent_cells | static_cells))
    is_persistent = np.isin(cell, list(persistent_any))

    # --- Event features.
    month = det["date"].dt.month.to_numpy()
    df = pd.DataFrame(
        {
            "event": event, "cell": cell, "day": day, "frp": det["frp"].to_numpy(), "month": month,
            "woody": is_woody, "grass": is_grass, "crop": is_crop, "built": is_built | is_bare,
            "static": is_static, "persistent": is_persistent,
        }
    )
    g = df.groupby("event")
    ev = pd.DataFrame(
        {
            "cells": g["cell"].nunique(),
            "days": g["day"].max() - g["day"].min() + 1,
            "max_frp": g["frp"].max(),
            "month": g["month"].first(),
            "woody": g["woody"].mean(),
            "grass": g["grass"].mean(),
            "crop": g["crop"].mean(),
            "built": g["built"].mean(),
            "static": g["static"].mean(),
            "persistent": g["persistent"].mean(),
        }
    )
    t = np.full(len(ev), UNCERTAIN, dtype=np.int8)
    cells_, days_, frp_ = ev["cells"].to_numpy(), ev["days"].to_numpy(), ev["max_frp"].to_numpy()
    woody_, grass_, crop_ = ev["woody"].to_numpy(), ev["grass"].to_numpy(), ev["crop"].to_numpy()
    built_, static_, pers_ = ev["built"].to_numpy(), ev["static"].to_numpy(), ev["persistent"].to_numpy()
    burn_month = np.isin(ev["month"].to_numpy(), list(BURN_MONTHS))
    spreading = (cells_ >= 4) | ((days_ >= 2) & (cells_ >= 2))
    farmland = (crop_ + grass_ >= 0.6) & (woody_ < 0.25)
    # Applied in reverse priority so the earlier rules win.
    t[farmland & (crop_ + 0.5 * grass_ >= 0.4) & (cells_ <= 3) & (days_ <= 1) & burn_month & (frp_ < 40)] = AGRICULTURAL
    t[((woody_ >= 0.3) & (spreading | (frp_ >= 40))) | ((woody_ + grass_ >= 0.5) & spreading) | ((crop_ + grass_ >= 0.5) & (cells_ >= 6))] = WILDFIRE
    t[(built_ >= 0.5) & (cells_ <= 3)] = URBAN
    t[((static_ >= 0.5) & (cells_ <= 4)) | ((pers_ >= 0.5) & (built_ >= 0.5) & (cells_ <= 4))] = INDUSTRIAL
    ftype = t[np.searchsorted(ev.index.to_numpy(), event)]

    effis = _effis_mask(lc_grid)
    confirmed = 0
    check = None
    if effis is not None:
        mask, first = effis
        _, (w, s, e, n_), step = lc_grid
        cc = np.clip(np.floor((lon - w) / step).astype(int), 0, mask.shape[1] - 1)
        rr = np.clip(np.floor((n_ - lat) / step).astype(int), 0, mask.shape[0] - 1)
        k = years - first
        ok = (k >= 0) & (k < 32)
        inside = np.zeros(n, dtype=bool)
        inside[ok] = ((mask[rr[ok], cc[ok]] >> k[ok].astype(np.uint32)) & 1).astype(bool)
        # How the rules had labelled the detections EFFIS maps as burnt (before the override),
        # over the years EFFIS covers: a check of the rules against an independent record.
        covered = ok & (years <= years.max())
        before = ftype[inside]
        check = {
            "years": f"{first}-{int(years[covered].max()) if covered.any() else first}",
            "detections_in_perimeters": int(inside.sum()),
            "rules_said": {TYPES[t_]["key"]: int((before == t_).sum()) for t_ in range(len(TYPES))},
            "rules_agree": round(float((before == WILDFIRE).mean()), 3) if inside.any() else None,
        }
        ftype[inside] = WILDFIRE
        confirmed = int(inside.sum())

    counts = {TYPES[k]["key"]: int((ftype == k).sum()) for k in range(len(TYPES))}
    summary = {
        "events": int(len(ev)),
        "counts": counts,
        "landcover": lc_grid is not None,
        "effis_confirmed": confirmed if effis is not None else None,
        "effis_check": check,
        "seconds": round(time.time() - t0, 1),
    }
    log.info("Fire types: %s", summary)
    return ftype, summary
