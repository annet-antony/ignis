"""Live fires and short-range fire-spread modelling for responders.

* Live detections: NASA FIRMS near-real-time VIIRS (S-NPP, NOAA-20, NOAA-21)
  and MODIS files for Europe, last 48 hours, refreshed every 10 minutes.
  Detections are grouped into incidents (pixels within ~1.5 km).
* Spread: a minimum-travel-time model (Huygens' principle on a grid, solved
  with Dijkstra over 16 directions). Each cell's rate of spread comes from
  - fuel: ESA WorldCover class (grass and shrubs fast, forest slower, built-up
    and bare ground slow, water none);
  - wind: hourly Open-Meteo forecast, elliptical spread shape whose
    length-to-breadth grows with wind speed (Anderson 1983);
  - terrain: slope from AWS Terrain Tiles; fire runs uphill (Rothermel's slope
    factor) and slows going down;
  - fuel moisture: equilibrium moisture from humidity and temperature (Simard).
* Exposure: settlements are clusters of WorldPop population; roads and place
  names come from OpenStreetMap (Overpass). From arrival times we derive who
  to evacuate, which roads may be cut and where to stage resources.
This is a planning aid, not an operational fire-behaviour model.
"""

from __future__ import annotations

import csv
import heapq
import io
import json
import logging
import math
import ssl
import threading
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, wait as fwait
from datetime import datetime, timedelta, timezone

import certifi
import numpy as np

from .areas import AREAS
from .landcover import _png, population, worldcover

log = logging.getLogger(__name__)
SSL_CONTEXT = ssl.create_default_context(cafile=certifi.where())
UA = {"User-Agent": "ignis-fire-app"}

FIRMS = "https://firms.modaps.eosdis.nasa.gov/data/active_fire"
FIRMS_FILES = {
    "VIIRS S-NPP": f"{FIRMS}/suomi-npp-viirs-c2/csv/SUOMI_VIIRS_C2_Europe_48h.csv",
    "VIIRS NOAA-20": f"{FIRMS}/noaa-20-viirs-c2/csv/J1_VIIRS_C2_Europe_48h.csv",
    "VIIRS NOAA-21": f"{FIRMS}/noaa-21-viirs-c2/csv/J2_VIIRS_C2_Europe_48h.csv",
    "MODIS": f"{FIRMS}/modis-c6.1/csv/MODIS_C6_1_Europe_48h.csv",
}
ITALY = (6.0, 35.0, 19.0, 47.5)
# Persistent hot spots that are not wildfires.
STATIC_SOURCES = [("Etna", 14.995, 37.751, 9.0), ("Stromboli", 15.213, 38.789, 3.0), ("Vulcano", 14.962, 38.404, 2.0)]
OVERPASS = [
    "https://overpass-api.de/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://lz4.overpass-api.de/api/interpreter",
    "https://z.overpass-api.de/api/interpreter",
]
TERRARIUM = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
OPEN_METEO = "https://api.open-meteo.com/v1/forecast"

# Rate of spread on flat ground, no wind, dry fuel (m/min), by WorldCover class.
BASE_ROS = {10: 0.9, 20: 2.2, 30: 3.0, 40: 1.6, 50: 0.08, 60: 0.15, 70: 0.0, 80: 0.0, 90: 0.4, 95: 0.3, 100: 0.6, 0: 0.0}
NDIR = 16


class LiveError(RuntimeError):
    pass


def _get(url: str, timeout: float = 30) -> bytes:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout, context=SSL_CONTEXT) as res:
        return res.read()


def _km(lon1, lat1, lon2, lat2):
    lon1, lat1, lon2, lat2 = map(np.radians, (lon1, lat1, lon2, lat2))
    a = np.sin((lat2 - lat1) / 2) ** 2 + np.cos(lat1) * np.cos(lat2) * np.sin((lon2 - lon1) / 2) ** 2
    return 2 * 6371.0 * np.arcsin(np.sqrt(a))


# --- Live detections --------------------------------------------------------------

_firms_cache = {"t": 0.0, "rows": [], "errors": []}
_firms_lock = threading.Lock()


def _firms_all():
    with _firms_lock:
        if time.time() - _firms_cache["t"] < 600:
            return _firms_cache
        rows, errors = [], []

        def load(item):
            name, url = item
            try:
                return name, _get(url, 30).decode("utf-8", "replace")
            except Exception as exc:
                return name, exc

        with ThreadPoolExecutor(4) as ex:
            for name, text in ex.map(load, FIRMS_FILES.items()):
                if isinstance(text, Exception):
                    errors.append(name)
                    continue
                for r in csv.DictReader(io.StringIO(text)):
                    try:
                        lat, lon = float(r["latitude"]), float(r["longitude"])
                    except (KeyError, ValueError):
                        continue
                    if not (ITALY[0] <= lon <= ITALY[2] and ITALY[1] <= lat <= ITALY[3]):
                        continue
                    conf = str(r.get("confidence", "")).lower()
                    if name == "MODIS":
                        c = float(conf or 0)
                        conf = "low" if c < 30 else "high" if c >= 80 else "nominal"
                    else:
                        conf = {"l": "low", "n": "nominal", "h": "high"}.get(conf[:1], "nominal")
                    if conf == "low":
                        continue
                    if any(_km(lon, lat, sx, sy) <= rad for _, sx, sy, rad in STATIC_SOURCES):
                        continue
                    hhmm = int(r["acq_time"])
                    t = datetime.fromisoformat(r["acq_date"]).replace(tzinfo=timezone.utc) + timedelta(hours=hhmm // 100, minutes=hhmm % 100)
                    rows.append({"lon": lon, "lat": lat, "time": t, "frp": float(r.get("frp") or 0), "sensor": name, "conf": conf})
        if rows or not errors:
            _firms_cache.update(t=time.time(), rows=rows, errors=errors)
        else:
            _firms_cache["errors"] = errors
        return _firms_cache


def _cluster(points, km=1.5):
    """Union-find of points closer than km."""
    n = len(points)
    parent = list(range(n))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    if n:
        lon = np.array([p["lon"] for p in points])
        lat = np.array([p["lat"] for p in points])
        for i in range(n):
            close = np.nonzero(_km(lon[i], lat[i], lon[i + 1 :], lat[i + 1 :]) <= km)[0] + i + 1
            for j in close:
                parent[find(int(j))] = find(i)
    groups = {}
    for i in range(n):
        groups.setdefault(find(i), []).append(points[i])
    return list(groups.values())


def _nearest_place(lon, lat):
    best, dist = None, 1e9
    for a in AREAS:
        for c in a["cities"]:
            d = float(_km(lon, lat, c["lon"], c["lat"]))
            if d < dist:
                best, dist = c["name"], d
    return best, dist


_photon_cache: dict = {}


def _photon_name(lon, lat):
    """Municipality (and district) at a point, from Photon's OpenStreetMap geocoder."""
    key = (round(lon, 3), round(lat, 3))
    if key not in _photon_cache:
        name = None
        try:
            r = json.loads(_get(f"https://photon.komoot.io/reverse?lon={lon:.5f}&lat={lat:.5f}&limit=1", 8))
            if r.get("features"):
                p = r["features"][0]["properties"]
                town = p.get("city") or p.get("town") or p.get("village") or p.get("county")
                part = p.get("locality") or p.get("district")
                name = f"{town} ({part})" if town and part and part != town else town
        except Exception as exc:
            log.info("Photon reverse geocoding failed: %s", exc)
        _photon_cache[key] = name
    return _photon_cache[key]


def _city(name):
    for a in AREAS:
        for c in a["cities"]:
            if c["name"] == name:
                return c["lon"], c["lat"]
    return 0.0, 0.0


_static_cells: set = set()


def set_static_cells(cells: set) -> None:
    """Industrial ~1 km cells from the archive (data.industrial_cells): the live feed has no type flag."""
    global _static_cells
    _static_cells = set(cells)


def live_fires(area, land_filter=None) -> dict:
    data = _firms_all()
    now = datetime.now(timezone.utc)
    rows = data["rows"]
    if _static_cells and rows:
        from .data import in_cells

        ind = in_cells(np.array([r["lon"] for r in rows]), np.array([r["lat"] for r in rows]), _static_cells)
        rows = [r for r, bad in zip(rows, ind) if not bad]
    if land_filter is not None:
        rows = [r for r in rows if land_filter(r["lon"], r["lat"])]
    italy_total = len(rows)
    if area is not None:
        lon = np.array([r["lon"] for r in rows]) if rows else np.zeros(0)
        lat = np.array([r["lat"] for r in rows]) if rows else np.zeros(0)
        keep = area.contains(lon, lat) if rows else np.zeros(0, bool)
        rows = [r for r, k in zip(rows, keep) if k]
    rows = sorted(rows, key=lambda r: r["time"])
    incidents = []
    for g in _cluster(rows):
        latest = max(p["time"] for p in g)
        clon = float(np.mean([p["lon"] for p in g]))
        clat = float(np.mean([p["lat"] for p in g]))
        place, dist = _nearest_place(clon, clat)
        incidents.append(
            {
                "lon": round(clon, 4),
                "lat": round(clat, 4),
                "detections": len(g),
                "max_frp": round(max(p["frp"] for p in g), 1),
                "total_frp": round(sum(p["frp"] for p in g), 1),
                "first": min(p["time"] for p in g).isoformat(),
                "latest": latest.isoformat(),
                "age_h": round((now - latest).total_seconds() / 3600, 1),
                "near": f"{dist:.0f} km from {place}" if place else None,
                "points": [[round(p["lon"], 4), round(p["lat"], 4)] for p in g],
            }
        )
    incidents.sort(key=lambda i: (-i["total_frp"]))
    for i, inc in enumerate(incidents):
        inc["id"] = i + 1
    return {
        "fetched": datetime.fromtimestamp(data["t"], timezone.utc).isoformat() if data["t"] else None,
        "now": now.isoformat(),
        "sources": list(FIRMS_FILES),
        "unavailable": data["errors"],
        "italy_total": italy_total,
        "detections": [
            {"lon": round(r["lon"], 4), "lat": round(r["lat"], 4), "frp": r["frp"], "sensor": r["sensor"], "conf": r["conf"], "time": r["time"].isoformat(), "age_h": round((now - r["time"]).total_seconds() / 3600, 1)}
            for r in rows
        ],
        "incidents": incidents,
    }


# --- Inputs for the spread model ----------------------------------------------------


def _tile_xy(lon, lat, z):
    n = 2**z
    x = (lon + 180) / 360 * n
    y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
    return x, y


_tile_cache: dict = {}


def _terrarium(z, x, y):
    key = (z, x, y)
    if key not in _tile_cache:
        from PIL import Image

        try:
            img = np.asarray(Image.open(io.BytesIO(_get(TERRARIUM.format(z=z, x=x, y=y), 20))).convert("RGB")).astype(float)
            _tile_cache[key] = img[..., 0] * 256 + img[..., 1] + img[..., 2] / 256 - 32768
        except Exception as exc:
            log.warning("Terrain tile %s failed: %s", key, exc)
            _tile_cache[key] = np.zeros((256, 256))
        if len(_tile_cache) > 400:
            _tile_cache.pop(next(iter(_tile_cache)))
    return _tile_cache[key]


def elevation(lons, lats, cell_m):
    z = int(np.clip(round(math.log2(156543 * math.cos(math.radians(float(np.mean(lats)))) / max(cell_m / 2, 1))), 8, 13))
    fx, fy = _tile_xy_vec(lons, lats, z)
    tx, ty = np.floor(fx).astype(int), np.floor(fy).astype(int)
    need = sorted(set(zip(tx.ravel().tolist(), ty.ravel().tolist())))
    with ThreadPoolExecutor(8) as ex:
        tiles = dict(zip(need, ex.map(lambda k: _terrarium(z, k[0], k[1]), need)))
    px = np.clip(((fx - tx) * 256).astype(int), 0, 255)
    py = np.clip(((fy - ty) * 256).astype(int), 0, 255)
    out = np.zeros(lons.shape)
    for (x, y), t in tiles.items():
        m = (tx == x) & (ty == y)
        out[m] = t[py[m], px[m]]
    return np.maximum(out, 0)


def _tile_xy_vec(lons, lats, z):
    n = 2**z
    x = (lons + 180) / 360 * n
    y = (1 - np.arcsinh(np.tan(np.radians(lats))) / np.pi) / 2 * n
    return x, y


def hourly_weather(lon, lat, start: datetime, hours: int):
    q = urllib.parse.urlencode(
        {
            "latitude": round(lat, 3),
            "longitude": round(lon, 3),
            "hourly": "temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m",
            "past_days": 2,
            "forecast_days": 16,
            "wind_speed_unit": "kmh",
            "timezone": "GMT",
        }
    )
    try:
        d = json.loads(_get(f"{OPEN_METEO}?{q}", 20))["hourly"]
    except Exception as exc:
        raise LiveError("Hourly weather (Open-Meteo) is unavailable right now") from exc
    times = [datetime.fromisoformat(t).replace(tzinfo=timezone.utc) for t in d["time"]]
    out = []
    for h in range(hours + 1):
        t = start + timedelta(hours=h)
        i = min(range(len(times)), key=lambda k: abs((times[k] - t).total_seconds()))
        out.append(
            {
                "time": t.isoformat(),
                "temp": d["temperature_2m"][i],
                "rh": d["relative_humidity_2m"][i],
                "wind": d["wind_speed_10m"][i],
                "gust": d["wind_gusts_10m"][i],
                "dir": d["wind_direction_10m"][i],  # blowing FROM, degrees
            }
        )
    return out


_osm_cache: dict = {}
_osm_failed: dict = {}
_osm_pending: set = set()
_osm_lock = threading.Lock()


def _overpass(bbox):
    w, s, e, n = bbox
    b = f"{s:.3f},{w:.3f},{n:.3f},{e:.3f}"
    q = (
        f'[out:json][timeout:40];way["highway"~"^(motorway|trunk|primary|secondary|tertiary)$"]({b});out geom qt;'
        f'node["place"~"^(city|town|village|hamlet|suburb)$"]({b});out qt;'
    )
    body = urllib.parse.urlencode({"data": q}).encode()
    result = {}

    def ask(url):
        req = urllib.request.Request(url, data=body, headers=UA)
        with urllib.request.urlopen(req, timeout=60, context=SSL_CONTEXT) as res:
            return json.load(res)

    from concurrent.futures import as_completed

    ex = ThreadPoolExecutor(len(OVERPASS))
    futs = [ex.submit(ask, u) for u in OVERPASS]
    for f in as_completed(futs):
        try:
            r = f.result()
            if r.get("elements") is not None:
                result = r
                break
        except Exception as exc:
            log.warning("Overpass mirror failed: %s", exc)
    ex.shutdown(wait=False, cancel_futures=True)
    roads, places = [], []
    for el in result.get("elements", []):
        tags = el.get("tags", {})
        if el["type"] == "way" and "geometry" in el:
            roads.append(
                {
                    "name": tags.get("name") or tags.get("ref") or "Unnamed road",
                    "ref": tags.get("ref"),
                    "class": tags.get("highway"),
                    "path": [[round(p["lon"], 5), round(p["lat"], 5)] for p in el["geometry"]],
                }
            )
        elif el["type"] == "node":
            places.append({"name": tags.get("name"), "kind": tags.get("place"), "lon": el["lon"], "lat": el["lat"]})
    return {"roads": roads, "places": [p for p in places if p["name"]], "ok": bool(result)}


def osm_features(bbox, wait_s: float = 25):
    """Roads and place names, waiting at most wait_s; slow answers land in the cache for the next call."""
    key = tuple(round(v, 2) for v in bbox)
    with _osm_lock:
        if key in _osm_cache:
            return _osm_cache[key]
        if time.time() - _osm_failed.get(key, 0) < 90:
            return {"roads": [], "places": [], "ok": False}
        start = key not in _osm_pending
        _osm_pending.add(key)
    if start:
        def run():
            try:
                res = _overpass(key)
                with _osm_lock:
                    if res["ok"]:
                        _osm_cache[key] = res
                    else:
                        _osm_failed[key] = time.time()
            finally:
                with _osm_lock:
                    _osm_pending.discard(key)

        threading.Thread(target=run, daemon=True).start()
    t0 = time.time()
    while time.time() - t0 < wait_s:
        with _osm_lock:
            if key in _osm_cache:
                return _osm_cache[key]
            if key not in _osm_pending:
                return {"roads": [], "places": [], "ok": False} if key in _osm_failed else None
        time.sleep(0.25)
    return None


# --- Spread model ---------------------------------------------------------------------


def _emc(rh, t):
    """Equilibrium fine-fuel moisture content, % (Simard 1968)."""
    rh = min(max(rh, 1), 100)
    if rh < 10:
        return 0.03229 + 0.281073 * rh - 0.000578 * rh * t
    if rh < 50:
        return 2.22749 + 0.160107 * rh - 0.01478 * t
    return 21.0606 + 0.005565 * rh**2 - 0.00035 * rh * t - 0.483199 * rh


def _lb_ratio(wind_kmh):
    u = wind_kmh * 0.4 / 1.609  # 10 m wind -> midflame, mph
    return max(1.0, 0.936 * math.exp(0.2566 * u) + 0.461 * math.exp(-0.1548 * u) - 0.397)


def simulate_spread(ignitions, start: datetime, hours: int = 6, wind_override=None, extra_dry: float = 0.0):
    ignitions = [(float(lo), float(la)) for lo, la in ignitions][:400]
    clon = float(np.mean([p[0] for p in ignitions]))
    clat = float(np.mean([p[1] for p in ignitions]))
    t_all = time.time()
    total_h = hours
    weather = hourly_weather(clon, clat, start, total_h)
    if wind_override:
        for w in weather:
            if wind_override.get("speed") is not None:
                w["wind"] = float(wind_override["speed"])
                w["gust"] = float(wind_override["speed"]) * 1.4
            if wind_override.get("dir") is not None:
                w["dir"] = float(wind_override["dir"])
    max_wind = max(w["wind"] for w in weather)
    # Domain: big enough for a fast grass run downwind for the whole horizon.
    head_m_min = 3.0 * math.exp(0.06 * max_wind)
    half_km = float(np.clip(head_m_min * 60 * total_h / 1000 * 0.75 + 2, 4, 22))
    spread_km = max(float(_km(clon, clat, p[0], p[1])) for p in ignitions)
    half_km = min(30.0, half_km + spread_km)
    dlat = half_km / 110.57
    dlon = half_km / (111.32 * math.cos(math.radians(clat)))
    bbox = (clon - dlon, clat - dlat, clon + dlon, clat + dlat)
    N = 170
    cell_m = 2 * half_km * 1000 / N
    w_, s_, e_, n_ = bbox
    lons = w_ + (np.arange(N) + 0.5) * (e_ - w_) / N
    lats = n_ - (np.arange(N) + 0.5) * (n_ - s_) / N
    LON, LAT = np.meshgrid(lons, lats)

    with ThreadPoolExecutor(4) as ex:
        f_lc = ex.submit(worldcover, bbox, N, N)
        f_dem = ex.submit(elevation, LON, LAT, cell_m)
        f_pop = ex.submit(population, bbox, N, N)
        f_osm = ex.submit(osm_features, bbox, 8)
        fwait([f_lc, f_dem, f_pop])
        lc, dem, pop = f_lc.result(), f_dem.result(), f_pop.result()
    base = np.vectorize(lambda c: BASE_ROS.get(int(c), 0.3))(lc).astype(float)

    # Slope (rise over run) towards each of 16 directions.
    gy, gx = np.gradient(dem, cell_m)  # gy: +south (rows go south), gx: +east
    nbrs = [(-1, 0), (-1, 1), (0, 1), (1, 1), (1, 0), (1, -1), (0, -1), (-1, -1), (-2, 1), (-1, 2), (1, 2), (2, 1), (2, -1), (1, -2), (-1, -2), (-2, -1)]
    nb_bear = [math.atan2(dc, -dr) for dr, dc in nbrs]  # bearing from north, clockwise
    nb_dist = [math.hypot(dr, dc) * cell_m for dr, dc in nbrs]

    # Rate of spread per hour and neighbour direction (m/min).
    ros = np.zeros((total_h + 1, len(nbrs), N, N), dtype=np.float32)
    for h, wx in enumerate(weather):
        m = _emc(wx["rh"], wx["temp"]) - extra_dry
        moist = float(np.clip(math.exp(-0.11 * (m - 8)), 0.08, 2.2))
        wind = max(wx["wind"], 0.0)
        head = math.exp(0.06 * wind)
        lb = _lb_ratio(wind)
        ecc = math.sqrt(1 - 1 / lb**2)
        to_bear = math.radians((wx["dir"] + 180) % 360)
        for k, bear in enumerate(nb_bear):
            theta = bear - to_bear
            shape = (1 - ecc) / (1 - ecc * math.cos(theta))
            slope = -(gy * math.cos(bear)) + gx * math.sin(bear)  # rise per metre along bearing (gy points south)
            sf = np.where(slope > 0, np.exp(3.533 * np.power(np.clip(slope, 0, 1.5), 1.2)), np.clip(1 + slope * 1.2, 0.45, 1))
            ros[h, k] = base * moist * head * shape * sf

    # Dijkstra on arrival time (minutes); weather looked up at the departure hour.
    INF = np.inf
    T = np.full((N, N), INF)
    heap = []
    for lo, la in ignitions:
        c = int((lo - w_) / (e_ - w_) * N)
        r = int((n_ - la) / (n_ - s_) * N)
        if 0 <= r < N and 0 <= c < N:
            T[r, c] = 0.0
            heap.append((0.0, r, c))
    heapq.heapify(heap)
    limit = total_h * 60.0
    done = np.zeros((N, N), bool)
    ros_list = ros  # local
    while heap:
        t, r, c = heapq.heappop(heap)
        if done[r, c]:
            continue
        done[r, c] = True
        h = min(int(t // 60), total_h)
        for k, (dr, dc) in enumerate(nbrs):
            rr, cc = r + dr, c + dc
            if rr < 0 or cc < 0 or rr >= N or cc >= N or done[rr, cc]:
                continue
            v = 0.5 * (ros_list[h, k, r, c] + ros_list[h, k, rr, cc])
            if v <= 0.01:
                continue
            nt = t + nb_dist[k] / v
            if nt < T[rr, cc] and nt <= limit:
                T[rr, cc] = nt
                heapq.heappush(heap, (nt, rr, cc))
    Th = T / 60.0  # hours

    osm = f_osm.result() if f_osm.done() else None
    if osm is None:
        osm = osm_features(bbox, 0)
    result = _impacts(Th, lc, pop, dem, LON, LAT, bbox, N, cell_m, ignitions, weather, total_h, osm, start)
    result["model_seconds"] = round(time.time() - t_all, 1)
    return result


def _components(mask):
    """8-connected components; returns list of index arrays."""
    N0, N1 = mask.shape
    seen = np.zeros_like(mask, bool)
    comps = []
    for r0, c0 in zip(*np.nonzero(mask)):
        if seen[r0, c0]:
            continue
        stack = [(r0, c0)]
        seen[r0, c0] = True
        cells = []
        while stack:
            r, c = stack.pop()
            cells.append((r, c))
            for dr in (-1, 0, 1):
                for dc in (-1, 0, 1):
                    rr, cc = r + dr, c + dc
                    if 0 <= rr < N0 and 0 <= cc < N1 and mask[rr, cc] and not seen[rr, cc]:
                        seen[rr, cc] = True
                        stack.append((rr, cc))
        comps.append(np.array(cells))
    return comps


def _bearing_name(deg):
    names = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"]
    return names[int(((deg % 360) + 22.5) // 45) % 8]


def _impacts(Th, lc, pop, dem, LON, LAT, bbox, N, cell_m, ignitions, weather, hours, osm, start):
    w_, s_, e_, n_ = bbox
    cell_km2 = (cell_m / 1000) ** 2
    burned = np.isfinite(Th)
    clon = float(np.mean([p[0] for p in ignitions]))
    clat = float(np.mean([p[1] for p in ignitions]))

    # Growth and head direction.
    growth = [{"hour": h, "km2": round(float((Th <= h).sum() * cell_km2), 2)} for h in range(1, hours + 1)]
    if burned.any():
        dkm = _km(clon, clat, LON, LAT)
        far = np.where(burned, dkm, -1)
        r, c = np.unravel_index(np.argmax(far), far.shape)
        head_bearing = (math.degrees(math.atan2((LON[r, c] - clon) * math.cos(math.radians(clat)), LAT[r, c] - clat)) + 360) % 360
        head_km = float(far[r, c])
    else:
        head_bearing, head_km = 0.0, 0.0
    max_ros = round(head_km * 1000 / max(hours * 60, 1), 1)

    # Arrival-time image: red (first hour) to pale yellow (last).
    ramp = np.array([[127, 0, 0], [215, 25, 28], [253, 141, 60], [254, 204, 92], [255, 255, 178]], float)
    v = np.where(burned, np.clip(Th / max(hours, 1), 0, 1), 0)
    idx = v * (len(ramp) - 1)
    lo = np.floor(idx).astype(int)
    hi = np.minimum(lo + 1, len(ramp) - 1)
    tt = (idx - lo)[..., None]
    rgb = ramp[lo] * (1 - tt) + ramp[hi] * tt
    rgba = np.dstack([rgb, np.where(burned, 175, 0)]).astype(np.uint8)
    # Hourly isochrone edges drawn darker.
    edge = np.zeros_like(burned)
    for h in range(1, hours + 1):
        inside = Th <= h
        e = inside & ~(np.roll(inside, 1, 0) & np.roll(inside, -1, 0) & np.roll(inside, 1, 1) & np.roll(inside, -1, 1))
        edge |= e
    rgba[edge & burned] = (60, 0, 0, 230)

    # Settlements: clusters of people, named from OSM places or our city list.
    places = (osm or {}).get("places", [])
    settlements = []
    if pop is not None:
        mask = pop >= max(0.3, float(cell_km2 * 150))  # at least ~150 people/km2
        for comp in _components(mask):
            p = float(pop[comp[:, 0], comp[:, 1]].sum())
            if p < 50:
                continue
            rr, cc = comp[:, 0], comp[:, 1]
            arrival = Th[rr, cc]
            first = float(np.nanmin(np.where(np.isfinite(arrival), arrival, np.nan))) if np.isfinite(arrival).any() else None
            dist = float(_km(clon, clat, LON[rr, cc], LAT[rr, cc]).min())
            slon = float(np.average(LON[rr, cc], weights=pop[rr, cc] + 1e-9))
            slat = float(np.average(LAT[rr, cc], weights=pop[rr, cc] + 1e-9))
            # Edge facing the fire: the cell nearest the ignition.
            k = int(np.argmin(_km(clon, clat, LON[rr, cc], LAT[rr, cc])))
            name = None
            if places:
                pd_ = [float(_km(slon, slat, q["lon"], q["lat"])) for q in places]
                j = int(np.argmin(pd_))
                if pd_[j] < max(2.5, math.sqrt(len(comp) * cell_km2)):
                    name = places[j]["name"]
            if not name:
                nm, d = _nearest_place(slon, slat)
                if nm and d < 3:
                    name = nm
                elif nm:
                    b = math.degrees(math.atan2((slon - _city(nm)[0]) * math.cos(math.radians(slat)), slat - _city(nm)[1]))
                    name = f"Locality {d:.0f} km {_bearing_name(b)} of {nm}"
                else:
                    name = f"Locality at {slat:.3f}, {slon:.3f}"
            exposed = float(pop[rr, cc][np.isfinite(arrival)].sum())
            settlements.append(
                {
                    "name": name,
                    "lon": round(slon, 4),
                    "lat": round(slat, 4),
                    "people": int(round(p)),
                    "people_reached": int(round(exposed)),
                    "arrival_h": round(first, 2) if first is not None else None,
                    "distance_km": round(dist, 1),
                    "edge": [round(float(LON[rr[k], cc[k]]), 4), round(float(LAT[rr[k], cc[k]]), 4)],
                }
            )
    for st in settlements:
        a = st["arrival_h"]
        st["action"] = (
            "Evacuate now" if a is not None and a <= 2
            else "Prepare to evacuate" if a is not None
            else "Monitor" if st["distance_km"] <= 6
            else "No action"
        )
    rank = {"Evacuate now": 0, "Prepare to evacuate": 1, "Monitor": 2, "No action": 3}
    settlements.sort(key=lambda s: (rank[s["action"]], s["arrival_h"] if s["arrival_h"] is not None else 99, s["distance_km"]))
    settlements = settlements[:60]
    # Name the most relevant unnamed places by reverse geocoding.
    unnamed = [st for st in settlements[:14] if st["name"].startswith("Locality")]
    if unnamed:
        with ThreadPoolExecutor(6) as ex:
            for st, nm in zip(unnamed, ex.map(lambda st: _photon_name(st["lon"], st["lat"]), unnamed)):
                if nm:
                    st["name"] = nm

    # Roads: first time the fire reaches any point along them.
    roads_out = []
    if osm is not None:
        for rd in osm["roads"]:
            pts = np.array(rd["path"])
            cs = ((pts[:, 0] - w_) / (e_ - w_) * N).astype(int)
            rs = ((n_ - pts[:, 1]) / (n_ - s_) * N).astype(int)
            ok = (cs >= 0) & (cs < N) & (rs >= 0) & (rs < N)
            if not ok.any():
                continue
            t = Th[rs[ok], cs[ok]]
            first = float(t.min()) if np.isfinite(t).any() else None
            roads_out.append({**rd, "cut_h": round(first, 2) if first is not None else None, "times": [None if not np.isfinite(x) else round(float(x), 2) for x in Th[np.clip(rs, 0, N - 1), np.clip(cs, 0, N - 1)]]})
    cut = sorted([r for r in roads_out if r["cut_h"] is not None], key=lambda r: r["cut_h"])
    # Merge segments of the same road for the list.
    road_list = {}
    for r in cut:
        k = r["ref"] or r["name"]
        if k not in road_list:
            road_list[k] = {"name": r["name"], "ref": r["ref"], "class": r["class"], "cut_h": r["cut_h"]}

    # Resources.
    resources = []
    head_rad = math.radians(head_bearing)
    road_pts = np.array([p for r in roads_out for p in r["path"]]) if roads_out else np.zeros((0, 2))
    road_t = np.array([(-1 if t is None else t) for r in roads_out for t in r["times"]]) if roads_out else np.zeros(0)

    def snap(lon, lat, avoid_h=1.0):
        """Nearest road point the fire will not reach within avoid_h hours."""
        if not len(road_pts):
            return lon, lat, False
        safe = (road_t < 0) | (road_t > avoid_h)
        if not safe.any():
            return lon, lat, False
        d = _km(lon, lat, road_pts[safe, 0], road_pts[safe, 1])
        j = int(np.argmin(d))
        if d[j] > 3:
            return lon, lat, False
        return float(road_pts[safe][j, 0]), float(road_pts[safe][j, 1]), True

    def offset(lon, lat, bearing_deg, km):
        b = math.radians(bearing_deg)
        return lon + km * math.sin(b) / (111.32 * math.cos(math.radians(lat))), lat + km * math.cos(b) / 110.57

    if burned.any():
        # Flank anchor points at the 2-hour front, either side of the head.
        for side, name in ((-70, "Left flank"), (70, "Right flank")):
            lon, lat = offset(clon, clat, head_bearing + side, max(0.8, head_km * 0.35))
            lon, lat, on_road = snap(lon, lat, 2)
            resources.append({"kind": "crew", "label": f"{name}: ground crews + engines", "why": "Attack from the flank, anchored behind the fire, not in front of the head", "lon": round(lon, 4), "lat": round(lat, 4), "on_road": on_road})
        # Command post / staging upwind.
        lon, lat = offset(clon, clat, head_bearing + 180, 2.5)
        lon, lat, on_road = snap(lon, lat, 99)
        resources.append({"kind": "command", "label": "Incident command post & staging", "why": "Upwind of the origin, outside the modelled spread", "lon": round(lon, 4), "lat": round(lat, 4), "on_road": on_road})
    for st in [s for s in settlements if s["action"] in ("Evacuate now", "Prepare to evacuate")][:3]:
        lon, lat, on_road = snap(*st["edge"], avoid_h=(st["arrival_h"] or 0) + 0.5)
        resources.append({"kind": "protect", "label": f"Structure protection: {st['name']}", "why": f"Fire may arrive in ~{st['arrival_h']:.1f} h; defend the edge facing the fire", "lon": round(lon, 4), "lat": round(lat, 4), "on_road": on_road})
    # Open water wide enough (~300 m) for a helicopter bucket or a scooper.
    from .landcover import _box_mean

    water = (lc == 80) | (lc == 0)
    water = water & (_box_mean(water, max(1, int(round(150 / cell_m)))) >= 0.95)
    if water.any():
        dkm = np.where(water & ~burned, _km(clon, clat, LON, LAT), np.inf)
        r, c = np.unravel_index(np.argmin(dkm), dkm.shape)
        if np.isfinite(dkm[r, c]):
            resources.append({"kind": "water", "label": "Aerial water source (helicopter dip / scooping)", "why": f"Nearest open water, {dkm[r, c]:.1f} km from the fire", "lon": round(float(LON[r, c]), 4), "lat": round(float(LAT[r, c]), 4), "on_road": False})
    if burned.any():
        lon, lat = offset(clon, clat, head_bearing, max(1.0, head_km * 0.6))
        resources.append({"kind": "air", "label": "Aerial drops ahead of the head", "why": "Retardant line across the direction of fastest spread", "lon": round(lon, 4), "lat": round(lat, 4), "on_road": False})

    # Fuel and terrain summary inside the modelled area.
    lc_b = lc[burned]
    fuel_names = {10: "forest", 20: "shrubland", 30: "grassland", 40: "cropland", 50: "built-up", 60: "bare ground", 90: "wetland"}
    vals, counts = np.unique(lc_b, return_counts=True) if burned.any() else (np.array([]), np.array([]))
    fuels = sorted(({"class": fuel_names.get(int(v), "other"), "share": round(float(c / counts.sum()), 3)} for v, c in zip(vals, counts)), key=lambda x: -x["share"])
    slope_deg = np.degrees(np.arctan(np.hypot(*np.gradient(dem, cell_m))))

    evac = [s for s in settlements if s["action"] == "Evacuate now"]
    prep = [s for s in settlements if s["action"] == "Prepare to evacuate"]
    wx0 = weather[0]
    built_share = next((f["share"] for f in fuels if f["class"] == "built-up"), 0)
    industrial = (
        " Note: the detections sit on built-up land; this may be an industrial heat source (e.g. a refinery flare) rather than a wildfire."
        if built_share >= 0.6 else ""
    )
    brief = {
        "spread": (
            f"Modelled to spread mainly towards the {_bearing_name(head_bearing)}, about {head_km:.1f} km in {hours} h "
            f"(head ~{max_ros:.0f} m/min), covering ~{growth[-1]['km2']:.1f} km². Wind {wx0['wind']:.0f} km/h from {_bearing_name(wx0['dir'])}"
            f" (gusts {wx0['gust']:.0f}), humidity {wx0['rh']:.0f}%."
            if burned.sum() > 1 else "The model shows little spread: fuel is sparse or wet around the ignition."
        ) + industrial,
        "settlements": (
            f"{len(evac) + len(prep)} settlements could be reached within {hours} h ("
            + ", ".join(f"{s['name']} ~{s['arrival_h']:.1f} h" for s in (evac + prep)[:5]) + ")."
            if evac or prep else "No settlement is reached within the modelled time; " + (f"nearest: {settlements[0]['name']} at {settlements[0]['distance_km']} km." if settlements else "no populated places nearby.")
        ),
        "roads": (
            f"{len(road_list)} roads may be cut: " + ", ".join(f"{r['ref'] or r['name']} (~{r['cut_h']:.1f} h)" for r in list(road_list.values())[:6]) + "."
            if road_list else ("Road data is still loading from OpenStreetMap." if osm is None else "No main road is reached within the modelled time." if osm.get("ok") else "Road data is unavailable right now (OpenStreetMap servers busy); try again in a minute.")
        ),
        "evacuate": (
            "Evacuate now: " + ", ".join(f"{s['name']} ({s['people']:,} people)" for s in evac[:6]) + ". " if evac else "No immediate evacuations. "
        ) + ("Prepare: " + ", ".join(s["name"] for s in prep[:6]) + "." if prep else ""),
        "resources": "; ".join(r["label"] for r in resources[:6]) + "." if resources else "No positioning advice: the fire is not modelled to spread.",
    }

    return {
        "start": start.isoformat(),
        "hours": hours,
        "center": [round(clon, 4), round(clat, 4)],
        "ignitions": [[round(a, 4), round(b, 4)] for a, b in ignitions],
        "bounds": [w_, s_, e_, n_],
        "cell_m": round(cell_m),
        "image": _png(rgba),
        "growth": growth,
        "head": {"bearing": round(head_bearing), "direction": _bearing_name(head_bearing), "km": round(head_km, 2), "ros_m_min": max_ros},
        "weather": weather,
        "fuels": fuels[:5],
        "terrain": {"min_m": round(float(dem.min())), "max_m": round(float(dem.max())), "mean_slope_deg": round(float(slope_deg[burned].mean()) if burned.any() else 0, 1)},
        "settlements": settlements,
        "roads": [{"name": r["name"], "ref": r["ref"], "class": r["class"], "cut_h": r["cut_h"], "path": r["path"], "times": r["times"]} for r in roads_out],
        "roads_cut": list(road_list.values()),
        "roads_status": "pending" if osm is None else "ok" if osm.get("ok") else "unavailable",
        "resources": resources,
        "brief": brief,
        "population_available": pop is not None,
    }
