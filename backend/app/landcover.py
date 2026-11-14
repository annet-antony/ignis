"""What is on the ground in an area: AI-classified land cover and modelled population.

* ESA WorldCover 2021 (10 m): land cover classified from Sentinel-1 and -2 by a
  machine-learning model (trees, shrubs, grass, crops, built-up, ...). Read as
  cloud-optimized GeoTIFFs straight from AWS, at a resolution matched to the
  area, so only a few MB move even for a whole region.
* WorldPop 2020 constrained (100 m): people per pixel, from a random-forest
  model that spreads census counts over detected building footprints. The
  Italy file is downloaded once into data/cache.

From these we derive the exposure a fire responder plans around: burnable
vegetation, the wildland-urban interface (built-up land whose surroundings
are at least 40% trees or shrubs), the people living there, and the places where they concentrate.
"""

from __future__ import annotations

import base64
import io
import json
import logging
import math
import os
import shutil
import ssl
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import certifi
import numpy as np

log = logging.getLogger(__name__)

os.environ.setdefault("CURL_CA_BUNDLE", certifi.where())
os.environ.setdefault("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
os.environ.setdefault("GDAL_HTTP_TIMEOUT", "30")
# Fewer, merged HTTP range requests and a block cache: remote COG reads (DEM,
# WorldCover) are dominated by round trips, not by the number of pixels.
for _k, _v in {
    "VSI_CACHE": "TRUE",
    "GDAL_HTTP_MULTIRANGE": "YES",
    "GDAL_HTTP_MERGE_CONSECUTIVE_RANGES": "YES",
    "CPL_VSIL_CURL_ALLOWED_EXTENSIONS": ".tif",
    "GDAL_HTTP_VERSION": "2",
    "GDAL_INGESTED_BYTES_AT_OPEN": "32768",
}.items():
    os.environ.setdefault(_k, _v)

import rasterio  # noqa: E402  (after the GDAL environment is set)
from rasterio.enums import Resampling  # noqa: E402
from rasterio.windows import from_bounds  # noqa: E402

WC_URL = "https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_{tile}_Map.tif"
POP_URL = "https://data.worldpop.org/GIS/Population/Global_2000_2020_Constrained/2020/BSGM/ITA/ita_ppp_2020_constrained.tif"
CACHE_DIR = os.path.join(os.path.dirname(__file__), "..", "..", "data", "cache")
POP_PATH = os.path.join(CACHE_DIR, "worldpop", "ita_ppp_2020_constrained.tif")
MAX_PX = 720  # longest side of the analysis grid
WUI_M = 500  # neighbourhood radius for the wildland-urban interface test
WUI_VEG = 0.4  # ...built-up whose neighbourhood is at least this share trees/shrubs

# WorldCover classes: id -> (key, label, colour, fuel weight)
CLASSES = {
    10: ("trees", "Tree cover", (0, 100, 0), 1.0),
    20: ("shrubs", "Shrubland", (255, 187, 34), 1.0),
    30: ("grass", "Grassland", (255, 255, 76), 0.8),
    40: ("crops", "Cropland", (240, 150, 255), 0.5),
    50: ("built", "Buildings & built-up", (250, 0, 0), 0.0),
    60: ("bare", "Bare / sparse", (180, 180, 180), 0.05),
    70: ("snow", "Snow and ice", (240, 240, 240), 0.0),
    80: ("water", "Water", (0, 100, 200), 0.0),
    90: ("wetland", "Wetland", (0, 150, 160), 0.2),
    95: ("mangroves", "Mangroves", (0, 207, 117), 0.3),
    100: ("moss", "Moss and lichen", (250, 230, 160), 0.3),
}


class LandError(RuntimeError):
    pass


# --- WorldPop download (once) ------------------------------------------------------

_pop_lock = threading.Lock()
_pop_state = {"status": "missing"}


def ensure_population(background: bool = True) -> str:
    """Make sure the WorldPop raster is on disk; downloads it once in the background."""
    if os.path.exists(POP_PATH):
        _pop_state["status"] = "ready"
        return "ready"
    with _pop_lock:
        if _pop_state["status"] == "downloading":
            return "downloading"
        _pop_state["status"] = "downloading"

    def run():
        tmp = POP_PATH + ".part"
        try:
            os.makedirs(os.path.dirname(POP_PATH), exist_ok=True)
            ctx = ssl.create_default_context(cafile=certifi.where())
            req = urllib.request.Request(POP_URL, headers={"User-Agent": "ignis-fire-app"})
            with urllib.request.urlopen(req, timeout=900, context=ctx) as res, open(tmp, "wb") as f:
                shutil.copyfileobj(res, f, 1 << 20)
            os.replace(tmp, POP_PATH)
            _pop_state["status"] = "ready"
            log.info("WorldPop raster downloaded")
        except Exception as exc:
            log.warning("WorldPop download failed: %s", exc)
            _pop_state["status"] = "failed"

    if background:
        threading.Thread(target=run, daemon=True).start()
    else:
        run()
    return _pop_state["status"]


# --- Reading rasters -----------------------------------------------------------------


def _grid(bounds):
    w, s, e, n = bounds
    lat_mid = math.radians((s + n) / 2)
    # Square-ish pixels on the ground: scale longitude steps by cos(latitude).
    span = max((e - w) * math.cos(lat_mid), n - s)
    step_lat = max(span / MAX_PX, 1 / 12000)
    step_lon = step_lat / max(math.cos(lat_mid), 0.2)
    nx = max(1, int(round((e - w) / step_lon)))
    ny = max(1, int(round((n - s) / step_lat)))
    return nx, ny, (e - w) / nx, (n - s) / ny


def _read_tile(tile_url, bounds, grid_bounds, out_shape):
    try:
        with rasterio.open(f"/vsicurl/{tile_url}") as ds:
            win = from_bounds(*bounds, transform=ds.transform)
            return ds.read(1, window=win, out_shape=out_shape, resampling=Resampling.mode, boundless=True, fill_value=0)
    except rasterio.errors.RasterioIOError:
        return None  # no tile: open sea


def worldcover(bounds, nx, ny):
    """WorldCover classes on an nx x ny grid over bounds (row 0 = north)."""
    w, s, e, n = bounds
    dx, dy = (e - w) / nx, (n - s) / ny
    out = np.zeros((ny, nx), dtype=np.uint8)
    jobs = []
    for tlat in range(int(math.floor(s / 3) * 3), int(math.ceil(n / 3) * 3), 3):
        for tlon in range(int(math.floor(w / 3) * 3), int(math.ceil(e / 3) * 3), 3):
            ns = "N" if tlat >= 0 else "S"
            ew = "E" if tlon >= 0 else "W"
            tile = f"{ns}{abs(tlat):02d}{ew}{abs(tlon):03d}"
            # Part of our grid covered by this tile, in whole grid cells.
            c0 = max(0, int(math.floor((tlon - w) / dx)))
            c1 = min(nx, int(math.ceil((tlon + 3 - w) / dx)))
            r0 = max(0, int(math.floor((n - (tlat + 3)) / dy)))
            r1 = min(ny, int(math.ceil((n - tlat) / dy)))
            if c1 <= c0 or r1 <= r0:
                continue
            sub = (w + c0 * dx, n - r1 * dy, w + c1 * dx, n - r0 * dy)
            jobs.append((WC_URL.format(tile=tile), sub, (r0, r1, c0, c1)))
    with ThreadPoolExecutor(max_workers=6) as ex:
        results = list(ex.map(lambda j: (_read_tile(j[0], j[1], None, (j[2][1] - j[2][0], j[2][3] - j[2][2])), j), jobs))
    for arr, (_, sub, (r0, r1, c0, c1)) in results:
        if arr is not None:
            region = out[r0:r1, c0:c1]
            np.copyto(region, arr, where=arr > 0)
    return out


def population(bounds, nx, ny):
    """People per grid cell (sums preserved), or None while the raster is not on disk."""
    if ensure_population() != "ready":
        return None
    w, s, e, n = bounds
    out = np.zeros(ny * nx)
    with rasterio.open(POP_PATH) as ds:
        win = from_bounds(w, s, e, n, transform=ds.transform).round_offsets().round_lengths()
        H, W = int(win.height), int(win.width)
        if H <= 0 or W <= 0:
            return out.reshape(ny, nx)
        (top, left) = ds.xy(win.row_off, win.col_off, offset="ul")[::-1]
        res_x, res_y = ds.res
        # Each native pixel's centre -> the grid cell it falls in.
        lon_c = left + (np.arange(W) + 0.5) * res_x
        cols = np.floor((lon_c - w) / (e - w) * nx).astype(int)
        col_ok = (cols >= 0) & (cols < nx)
        strip = max(1, 4_000_000 // W)
        for r0 in range(0, H, strip):
            h = min(strip, H - r0)
            arr = ds.read(1, window=((win.row_off + r0, win.row_off + r0 + h), (win.col_off, win.col_off + W)), boundless=True, fill_value=0)
            arr = np.where(np.isfinite(arr) & (arr > 0), arr, 0).astype("float64")
            lat_c = top - (r0 + np.arange(h) + 0.5) * res_y
            rows = np.floor((n - lat_c) / (n - s) * ny).astype(int)
            row_ok = (rows >= 0) & (rows < ny)
            if not row_ok.any():
                continue
            sub = arr[row_ok][:, col_ok]
            idx = rows[row_ok][:, None] * nx + cols[col_ok][None, :]
            out += np.bincount(idx.ravel(), weights=sub.ravel(), minlength=ny * nx)
    return out.reshape(ny, nx)


# --- Analysis ----------------------------------------------------------------------


def _box_mean(mask: np.ndarray, r: int) -> np.ndarray:
    """Share of True pixels in the (2r+1)^2 square around each pixel (summed-area table)."""
    if r <= 0:
        return mask.astype(float)
    c = np.pad(mask.astype(np.int32), ((r + 1, r), (r + 1, r))).cumsum(0).cumsum(1)
    k = 2 * r + 1
    box = c[k:, k:] - c[:-k, k:] - c[k:, :-k] + c[:-k, :-k]
    return box / (k * k)


def _png(rgba: np.ndarray) -> str:
    from PIL import Image

    buf = io.BytesIO()
    Image.fromarray(rgba, "RGBA").save(buf, format="PNG", optimize=True)
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


_cache: dict[str, tuple[float, dict]] = {}
_cache_lock = threading.Lock()


def land_report(area) -> dict:
    key = json.dumps(area.model_dump(), sort_keys=True)
    with _cache_lock:
        hit = _cache.get(key)
    if hit and (hit[1]["population"] or _pop_state["status"] != "ready"):
        return hit[1]
    report = _analyse(area)
    with _cache_lock:
        if len(_cache) > 32:
            _cache.pop(next(iter(_cache)))
        _cache[key] = (time.time(), report)
    return report


def _analyse(area) -> dict:
    t0 = time.time()
    w, s, e, n = area.bounds
    nx, ny, dx, dy = _grid((w, s, e, n))
    lons = w + (np.arange(nx) + 0.5) * dx
    lats = n - (np.arange(ny) + 0.5) * dy
    LON, LAT = np.meshgrid(lons, lats)
    inside = area.contains(LON.ravel(), LAT.ravel()).reshape(ny, nx)

    try:
        lc = worldcover((w, s, e, n), nx, ny)
    except Exception as exc:
        log.warning("WorldCover read failed: %s", exc)
        raise LandError("Land-cover imagery is unavailable right now") from exc

    km_x = dx * 111.32 * np.cos(np.radians(LAT))
    px_km2 = km_x * dy * 110.57
    px_m = float(dy * 110570)
    land = inside & (lc > 0) & (lc != 80)

    classes = []
    for cid, (k, label, color, fuel) in CLASSES.items():
        m = inside & (lc == cid)
        km2 = float(px_km2[m].sum())
        if km2 > 0:
            classes.append({"id": cid, "key": k, "label": label, "color": "#%02x%02x%02x" % color, "km2": round(km2, 2), "fuel": fuel})
    land_km2 = float(px_km2[land].sum()) or 1.0
    for c in classes:
        c["share"] = round(c["km2"] / land_km2, 4) if c["key"] != "water" else None

    veg = (lc == 10) | (lc == 20)
    built = lc == 50
    # Wildland-urban interface: buildings whose surroundings are largely trees/shrubs.
    veg_near = _box_mean(veg, max(1, int(round(WUI_M / px_m))))
    wui = built & (veg_near >= WUI_VEG) & inside
    fuel_w = np.zeros(256)
    for cid, (*_, fuel) in CLASSES.items():
        fuel_w[cid] = fuel
    burnable_km2 = float((px_km2 * fuel_w[lc])[inside].sum())

    # Overlay image of the classes (transparent outside the area).
    lut = np.zeros((256, 4), dtype=np.uint8)
    for cid, (_, _, color, _) in CLASSES.items():
        lut[cid] = (*color, 200)
    rgba = lut[lc]
    rgba[~inside] = 0
    rgba[wui] = (255, 60, 200, 255)  # interface pixels stand out in magenta

    pop = population((w, s, e, n), nx, ny)
    pop_out = None
    pop_png = None
    if pop is not None:
        pop_in = np.where(inside, pop, 0.0)
        total = float(pop_in.sum())
        dens = pop_in / np.maximum(px_km2, 1e-9)
        # Log colour ramp: pale yellow (10/km2) to deep purple (10,000/km2).
        v = np.clip((np.log10(np.maximum(dens, 1)) - 1) / 3, 0, 1)
        ramp = np.array([[255, 237, 160], [254, 178, 76], [240, 59, 32], [189, 0, 38], [84, 39, 143]], dtype=float)
        idx = v * (len(ramp) - 1)
        lo = np.floor(idx).astype(int)
        hi = np.minimum(lo + 1, len(ramp) - 1)
        t = (idx - lo)[..., None]
        rgb = ramp[lo] * (1 - t) + ramp[hi] * t
        alpha = np.where(dens >= 10, 120 + 110 * v, 0)
        prgba = np.dstack([rgb, alpha]).astype(np.uint8)
        prgba[~inside] = 0
        pop_png = _png(prgba)
        coastal = bool(((lc == 0) | (lc == 80))[inside].mean() > 0.08)
        pop_out = {
            "resident": int(round(total)),
            "in_wui": int(round(float(pop_in[wui].sum()))),
            "near_vegetation": int(round(float(pop_in[_box_mean(veg, max(1, int(round(1000 / px_m)))) >= 0.25].sum()))),
            "density_km2": round(total / land_km2, 1),
            "coastal": coastal,
            "urban_share": round(float(built[inside].mean()), 3) if inside.any() else 0,
        }

    # Places where people live next to vegetation: ~2 km blocks ranked by people and interface.
    block = max(1, int(round(2000 / px_m)))
    by, bx = ny // block, nx // block
    assets = []
    if by and bx:
        def blocks(a):
            return a[: by * block, : bx * block].reshape(by, block, bx, block).sum(axis=(1, 3))

        wui_b = blocks((wui * px_km2).astype(float))
        pop_b = blocks(np.where(wui, pop, 0.0)) if pop is not None else np.zeros_like(wui_b)
        score = pop_b + wui_b * 2000
        for flat in np.argsort(score.ravel())[::-1][:12]:
            r, c = divmod(int(flat), bx)
            if wui_b[r, c] <= 0:
                break
            assets.append(
                {
                    "lon": round(float(w + (c + 0.5) * block * dx), 4),
                    "lat": round(float(n - (r + 0.5) * block * dy), 4),
                    "wui_km2": round(float(wui_b[r, c]), 3),
                    "people": int(round(float(pop_b[r, c]))),
                }
            )

    log.info("Land report %dx%d in %.1fs", nx, ny, time.time() - t0)
    return {
        "bounds": [w, s, e, n],
        "grid": {"nx": nx, "ny": ny, "pixel_m": round(px_m)},
        "area_km2": round(float(px_km2[inside].sum()), 1),
        "land_km2": round(land_km2, 1),
        "classes": sorted(classes, key=lambda c: -c["km2"]),
        "vegetation_km2": round(float(px_km2[inside & veg].sum()), 2),
        "burnable_km2": round(burnable_km2, 1),
        "built_km2": round(float(px_km2[inside & built].sum()), 2),
        "wui_km2": round(float(px_km2[wui].sum()), 3),
        "population": pop_out,
        "population_status": _pop_state["status"],
        "assets": assets,
        "images": {"landcover": _png(rgba), "population": pop_png},
        "sources": {
            "landcover": "ESA WorldCover 2021 v200 (10 m, ML classification of Sentinel-1/2)",
            "population": "WorldPop 2020 constrained, Italy (100 m, random-forest model)",
        },
    }
