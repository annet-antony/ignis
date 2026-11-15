"""Post-fire landslide / debris-flow risk: steep slopes that burned recently.

Fire strips the vegetation and roots that hold a slope together and can leave
the soil water-repellent, so the first heavy rains after a fire can turn a burned
steep slope into a debris flow. Flat burned land is mostly not a concern.

For every ~5 km cell (the harmonized fire grid) with recent burns in the area:

1. Burned ground: the footprints of its NASA FIRMS hotspots from the last 24
   months (~375 m VIIRS / ~1 km MODIS pixels). Industrial and urban sources
   are left out (they are not vegetation fires).
2. Slope: Copernicus DEM GLO-30 (30 m) read straight from AWS, slope from the
   elevation gradient. "Steep" = 23 degrees or more, the gradient used by the
   USGS M1 post-fire debris-flow model (Staley et al. 2017).
3. Hazard score 0-100 from the steep burned area (km2), faded with time since
   the fire (highest in the first year, recovering by ~2 years as plants regrow).
4. Trigger: the 7-day rain forecast (Open-Meteo) at the cell; heavy bursts
   (>= 10 mm in an hour or >= 30 mm in a day) are what set debris flows off.
5. Exposure: WorldPop people living below the burned slopes within ~2 km.

This is a screening index, not a calibrated debris-flow model: Italy has no
open burn-severity or soil data at this scale.
"""

from __future__ import annotations

import json
import logging
import math
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import pandas as pd

from . import landcover  # sets the GDAL environment before rasterio loads
from .data import GRID_DEG, MODIS
from .firetype import INDUSTRIAL, URBAN
from .live import _get, _nearest_place

import rasterio  # noqa: E402
from rasterio.windows import from_bounds  # noqa: E402

log = logging.getLogger(__name__)

DEM_URL = "https://copernicus-dem-30m.s3.amazonaws.com/{n}/{n}.tif"
ARCSEC = 1 / 3600
STEEP_DEG = 23.0
WINDOW_MONTHS = 24
MARGIN_DEG = 0.02  # ~2 km around the cell for people living below
MAX_CELLS = 120
BLOCK = 5  # cells per side of one elevation read (5 x 0.05 deg = 0.25 deg, ~25 km)
RAIN_HOURLY_MM = 10.0
RAIN_DAILY_MM = 30.0
LEVELS = [(60, "High"), (30, "Moderate"), (10, "Low"), (0, "Very low")]


def _tile_name(lat_floor: int, lon_floor: int) -> str:
    ns = "N" if lat_floor >= 0 else "S"
    ew = "E" if lon_floor >= 0 else "W"
    return f"Copernicus_DSM_COG_10_{ns}{abs(lat_floor):02d}_00_{ew}{abs(lon_floor):03d}_00_DEM"


def dem(bounds, max_px: int | None = None) -> tuple[np.ndarray, float, float]:
    """Elevation (m) on a 1-arcsecond grid over bounds (row 0 = north); NaN over sea.

    max_px caps the longer side (a coarser grid for large areas)."""
    w, s, e, n = bounds
    nx = max(3, int(round((e - w) / ARCSEC)))
    ny = max(3, int(round((n - s) / ARCSEC)))
    if max_px and max(nx, ny) > max_px:
        f = max_px / max(nx, ny)
        nx, ny = max(3, int(nx * f)), max(3, int(ny * f))
    out = np.full((ny, nx), np.nan, dtype="float32")
    dx, dy = (e - w) / nx, (n - s) / ny
    for tlat in range(math.floor(s), math.ceil(n)):
        for tlon in range(math.floor(w), math.ceil(e)):
            c0 = max(0, int(math.floor((tlon - w) / dx)))
            c1 = min(nx, int(math.ceil((tlon + 1 - w) / dx)))
            r0 = max(0, int(math.floor((n - (tlat + 1)) / dy)))
            r1 = min(ny, int(math.ceil((n - tlat) / dy)))
            if c1 <= c0 or r1 <= r0:
                continue
            sub = (w + c0 * dx, n - r1 * dy, w + c1 * dx, n - r0 * dy)
            name = _tile_name(tlat, tlon)
            try:
                with rasterio.open(f"/vsicurl/{DEM_URL.format(n=name)}") as ds:
                    win = from_bounds(*sub, transform=ds.transform)
                    arr = ds.read(1, window=win, out_shape=(r1 - r0, c1 - c0), boundless=True, fill_value=np.nan)
            except rasterio.errors.RasterioIOError:
                continue  # no tile: open sea
            region = out[r0:r1, c0:c1]
            np.copyto(region, arr.astype("float32"), where=np.isfinite(arr) & (arr > -100))
    return out, dx, dy


def slope_deg(z: np.ndarray, dx_deg: float, dy_deg: float, lat: float) -> np.ndarray:
    dx_m = dx_deg * 111_320 * math.cos(math.radians(lat))
    dy_m = dy_deg * 110_540
    zz = np.where(np.isfinite(z), z, np.nanmin(z) if np.isfinite(z).any() else 0)
    gy, gx = np.gradient(zz, dy_m, dx_m)
    s = np.degrees(np.arctan(np.hypot(gx, gy)))
    s[~np.isfinite(z)] = np.nan
    return s


_names: dict = {}


def _place_name(lon: float, lat: float):
    """Municipality at a point (BigDataCloud's free client geocoder); None if unavailable."""
    key = (round(lon, 3), round(lat, 3))
    if key not in _names:
        name = None
        try:
            r = json.loads(_get(f"https://api.bigdatacloud.net/data/reverse-geocode-client?latitude={lat:.4f}&longitude={lon:.4f}&localityLanguage=en", 6))
            name = r.get("city") or r.get("locality") or None
        except Exception as exc:
            log.info("Reverse geocoding failed: %s", exc)
        _names[key] = name
    return _names[key]


def _level(score: float) -> str:
    return next(name for cut, name in LEVELS if score >= cut)


def _cell(ci: int, cj: int, det: pd.DataFrame, data_end: pd.Timestamp, dem_fn=None) -> dict | None:
    s, w = ci * GRID_DEG, cj * GRID_DEG
    n, e = s + GRID_DEG, w + GRID_DEG
    box = (w - MARGIN_DEG, s - MARGIN_DEG, e + MARGIN_DEG, n + MARGIN_DEG)
    z, dx, dy = (dem_fn or dem)(box)
    if not np.isfinite(z).any():
        return None
    lat_mid = (s + n) / 2
    sl = slope_deg(z, dx, dy, lat_mid)
    ny, nx = z.shape

    # Burned footprint: each hotspot's pixel (~1 km MODIS, ~375 m VIIRS).
    burned = np.zeros_like(z, dtype=bool)
    cos = max(math.cos(math.radians(lat_mid)), 0.2)
    for lon, lat, sensor in zip(det["lon"].to_numpy(), det["lat"].to_numpy(), det["sensor"].to_numpy()):
        half_m = 500 if sensor == MODIS else 190
        hx = half_m / (111_320 * cos) / dx
        hy = half_m / 110_540 / dy
        cx = (lon - box[0]) / dx
        cy = (box[3] - lat) / dy
        burned[max(0, int(cy - hy)):min(ny, int(cy + hy) + 1), max(0, int(cx - hx)):min(nx, int(cx + hx) + 1)] = True
    burned &= np.isfinite(z)
    # Only the cell itself counts as burned area (the margin is for exposure).
    r0 = int(round(MARGIN_DEG / dy))
    c0 = int(round(MARGIN_DEG / dx))
    inner = np.zeros_like(burned)
    inner[r0:ny - r0, c0:nx - c0] = True
    b = burned & inner
    if not b.any():
        return None

    px_km2 = (dx * 111.32 * cos) * (dy * 110.54)
    burned_km2 = float(b.sum() * px_km2)
    steep = b & (sl >= STEEP_DEG)
    steep_km2 = float(steep.sum() * px_km2)
    steep_share = steep_km2 / burned_km2 if burned_km2 else 0.0
    last = det["date"].max()
    months = max(0.0, (data_end - last).days / 30.44)
    recency = 1.0 if months <= 12 else max(0.3, 1.0 - 0.7 * (months - 12) / 12)
    score = 100 * (1 - math.exp(-steep_km2 / 1.5)) * recency  # 1.5 km2 steep burned -> 63

    # People living below the burned slopes (lower than the burned ground, within ~2 km).
    below = None
    pop = None
    below_px: dict = {}
    try:
        k = 3  # 3 x 1 arcsec ~ 90 m blocks
        H, W = (ny // k) * k, (nx // k) * k
        zb = np.nanmean(z[:H, :W].reshape(H // k, k, W // k, k), axis=(1, 3))
        bb = burned[:H, :W].reshape(H // k, k, W // k, k).any(axis=(1, 3))
        pop = landcover.population((box[0], box[3] - H * dy, box[0] + W * dx, box[3]), W // k, H // k)
        if pop is not None and bb.any():
            ref = float(np.nanmedian(zb[bb]))
            near = landcover._box_mean(bb, int(round(2000 / (90 * 1.0)))) > 0
            m = near & ~bb & (zb < ref - 20) & (pop > 0)
            below = int(round(float(pop[m].sum())))
            # Global 90 m pixel keys, so overlapping cell margins are not counted twice.
            rr, cc = np.nonzero(m)
            gx = np.floor((box[0] + (cc + 0.5) * k * dx) / (k * ARCSEC)).astype(int)
            gy = np.floor((box[3] - (rr + 0.5) * k * dy) / (k * ARCSEC)).astype(int)
            below_px = dict(zip(zip(gx.tolist(), gy.tolist()), pop[m].tolist()))
    except Exception as exc:  # population is optional
        log.warning("Burn-scar exposure failed for cell %s,%s: %s", ci, cj, exc)

    clon, clat = (w + e) / 2, (s + n) / 2
    place, dist = _nearest_place(clon, clat)
    return {
        "ci": int(ci), "cj": int(cj),
        "lon": round(clon, 4), "lat": round(clat, 4),
        "polygon": [[w, s], [e, s], [e, n], [w, n], [w, s]],
        "burned_km2": round(burned_km2, 2),
        "steep_km2": round(steep_km2, 2),
        "steep_share": round(steep_share, 3),
        "mean_slope": round(float(np.nanmean(sl[b])), 1),
        "max_slope": round(float(np.nanpercentile(sl[b], 95)), 1),
        "last_fire": last.date().isoformat(),
        "months_since": round(months, 1),
        "hotspots": int(len(det)),
        "score": round(score, 1),
        "level": _level(score),
        "people_below": below,
        "_below_px": below_px,
        "place": place,
        "place_km": round(dist, 1),
    }


def _rain(cells: list[dict]) -> None:
    """7-day forecast rain bursts for each cell (one Open-Meteo call per 50 cells)."""
    for i in range(0, len(cells), 50):
        chunk = cells[i:i + 50]
        url = (
            "https://api.open-meteo.com/v1/forecast?"
            f"latitude={','.join(str(c['lat']) for c in chunk)}&longitude={','.join(str(c['lon']) for c in chunk)}"
            "&hourly=precipitation&daily=precipitation_sum&forecast_days=7&timezone=Europe%2FRome"
        )
        try:
            raw = json.loads(_get(url, timeout=25))
        except Exception as exc:
            log.warning("Burn-scar rain forecast failed: %s", exc)
            return
        if isinstance(raw, dict):
            raw = [raw]
        for c, r in zip(chunk, raw):
            daily = r.get("daily", {})
            hourly = r.get("hourly", {})
            days = daily.get("time", [])
            totals = [v or 0.0 for v in daily.get("precipitation_sum", [])]
            hours = [v or 0.0 for v in hourly.get("precipitation", [])]
            peaks = [max(hours[d * 24:(d + 1) * 24] or [0.0]) for d in range(len(days))]
            c["rain"] = {"dates": days, "total": [round(v, 1) for v in totals], "peak_hour": [round(v, 1) for v in peaks]}
            trig = [d for d, (t, p) in enumerate(zip(totals, peaks)) if t >= RAIN_DAILY_MM or p >= RAIN_HOURLY_MM]
            c["trigger"] = {"date": days[trig[0]], "total": round(totals[trig[0]], 1), "peak_hour": round(peaks[trig[0]], 1)} if trig else None
            c["rain_week"] = round(float(sum(totals)), 1)


_cache: dict[str, tuple[float, dict]] = {}
_lock = threading.Lock()


def report(area, store) -> dict:
    key = json.dumps(area.model_dump(), sort_keys=True)
    with _lock:
        hit = _cache.get(key)
    if hit and time.time() - hit[0] < 3 * 3600:
        return hit[1]
    out = _analyse(area, store)
    with _lock:
        if len(_cache) > 24:
            _cache.pop(next(iter(_cache)))
        _cache[key] = (time.time(), out)
    return out


def _analyse(area, store) -> dict:
    t0 = time.time()
    det = store.detections
    data_end = store.cell_days["date"].max()
    since = data_end - pd.DateOffset(months=WINDOW_MONTHS)
    sel = det[(det["date"] > since) & ~det["ftype"].isin([INDUSTRIAL, URBAN])]
    sel = sel[area.contains(sel["lon"].to_numpy(), sel["lat"].to_numpy())]
    groups = sel.groupby([sel["ci"], sel["cj"]])
    keys = sorted(groups.groups, key=lambda k: -len(groups.groups[k]))
    skipped = max(0, len(keys) - MAX_CELLS)
    keys = keys[:MAX_CELLS]
    # One elevation read per block of BLOCK x BLOCK cells (plus margin), sliced per
    # cell: the same 30 m values, far fewer remote reads than one per cell.
    blocks: dict = {}
    for k in keys:
        blocks.setdefault((k[0] // BLOCK, k[1] // BLOCK), []).append(k)

    def run_block(item):
        (bi, bj), ks = item
        s0, w0 = bi * BLOCK * GRID_DEG, bj * BLOCK * GRID_DEG
        bbox = (w0 - MARGIN_DEG, s0 - MARGIN_DEG, w0 + BLOCK * GRID_DEG + MARGIN_DEG, s0 + BLOCK * GRID_DEG + MARGIN_DEG)
        Z, bdx, bdy = dem(bbox)

        def sub(box):
            c0 = int(round((box[0] - bbox[0]) / bdx))
            c1 = int(round((box[2] - bbox[0]) / bdx))
            r0 = int(round((bbox[3] - box[3]) / bdy))
            r1 = int(round((bbox[3] - box[1]) / bdy))
            return Z[r0:r1, c0:c1], bdx, bdy

        return [_cell(k[0], k[1], groups.get_group(k), data_end, sub) for k in ks]

    with ThreadPoolExecutor(max_workers=8) as ex:
        results = [c for block in ex.map(run_block, blocks.items()) for c in block]
    cells = sorted([c for c in results if c], key=lambda c: -c["score"])
    serious = [c for c in cells if c["level"] in ("High", "Moderate")]
    _rain(serious)
    with ThreadPoolExecutor(max_workers=6) as ex:  # local names for the cells that matter
        for c, name in zip(serious[:25], ex.map(lambda c: _place_name(c["lon"], c["lat"]), serious[:25])):
            if name:
                c["place"], c["place_km"] = name, 0.0
    union: dict = {}
    for c in serious:
        union.update(c["_below_px"])
    for c in cells:
        c.pop("_below_px", None)
    for c in cells:
        c.setdefault("rain", None)
        c.setdefault("trigger", None)
        c["watch"] = bool(c["trigger"]) and c["level"] in ("High", "Moderate")
    counts = {name: sum(c["level"] == name for c in cells) for _, name in LEVELS}
    out = {
        "data_end": data_end.date().isoformat(),
        "window": f"{since.date().isoformat()} to {data_end.date().isoformat()}",
        "cells": cells,
        "counts": counts,
        "flat_burned_cells": sum(c["steep_share"] < 0.05 for c in cells),
        "watch": [c for c in cells if c["watch"]],
        "people_below": int(round(sum(union.values()))),
        "skipped_cells": skipped,
        "method": {
            "steep_deg": STEEP_DEG,
            "rain_hourly_mm": RAIN_HOURLY_MM,
            "rain_daily_mm": RAIN_DAILY_MM,
            "dem": "Copernicus DEM GLO-30 (30 m)",
            "window_months": WINDOW_MONTHS,
        },
        "seconds": round(time.time() - t0, 1),
    }
    log.info("Burn-scar risk: %d cells in %.1fs", len(cells), out["seconds"])
    return out
