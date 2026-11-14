"""Farmer tools: a safe-burn window for the next 14 days, hour by hour, plus the
legal layer, neighbourhood alerts, a field safety check, smoke-plume preview
and the agricultural burning calendar of the area.

Hour ratings combine:
* Weather (Open-Meteo hourly, 14 days): wind not calm (smoke must disperse) but
  not strong (fire must not spread), humidity, rain, temperature, and the
  boundary-layer height (below a few hundred metres smoke is trapped near the
  ground).
* The AI fire-risk score of the area for the next 7 days (risk.py).
* Daylight: burn from an hour after sunrise until two hours before sunset, so
  it is out before dark.
* The legal layer: the regional high-danger period when burning is banned.
* Valley slots: at most a few burns per ~10 km cell per day.
"""

from __future__ import annotations

import json
import logging
import math
import threading
import time
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

from . import burns, landcover, live, risk
from .areas import AREAS
from .geo import CircleArea, PolygonArea

log = logging.getLogger(__name__)
ROME = ZoneInfo("Europe/Rome")

# --- Legal layer ----------------------------------------------------------------
# Plant residues may be burnt in small piles where they are produced (D.Lgs.
# 152/2006, art. 182 c.6-bis): up to 3 cubic metres per hectare per day. Regions
# declare a high fire-danger period each year when it is banned; the dates
# below are the usual ones and change by yearly decree, so they are guidance.
DEFAULT_BAN = ("06-15", "09-30")
REGION_BANS = {
    "sardegna": ("06-01", "10-31"),
    "sicilia": ("06-15", "10-15"),
    "calabria": ("06-15", "09-30"),
    "puglia": ("06-15", "09-15"),
    "liguria": ("07-01", "09-30"),
}
LAW_URL = "https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2006-04-03;152"
MAX_M3_PER_HA = 3


def region_of(lon: float, lat: float) -> dict | None:
    best, dist = None, 1e9
    for a in AREAS:
        if a["kind"] != "region":
            continue
        w, s, e, n = a["bbox"]
        if w <= lon <= e and s <= lat <= n:
            d = math.hypot(lon - (w + e) / 2, lat - (s + n) / 2)
            if d < dist:
                best, dist = a, d
    return best


def ban_period(region_id: str | None, year: int) -> tuple[date, date]:
    s, e = REGION_BANS.get(region_id or "", DEFAULT_BAN)
    return date.fromisoformat(f"{year}-{s}"), date.fromisoformat(f"{year}-{e}")


def legal_for(region: dict | None, day: date, risk_level: str | None) -> dict:
    s, e = ban_period(region["id"] if region else None, day.year)
    banned = s <= day <= e
    reason = None
    if banned:
        reason = f"High fire-danger period in {region['name'] if region else 'your region'} ({s.strftime('%d %b')} – {e.strftime('%d %b')}): burning residues is banned."
    elif risk_level in ("Very high", "Extreme"):
        reason = f"Fire danger {risk_level}: authorities usually suspend burning on such days."
    return {"banned": banned, "warning": reason, "ban_start": s.isoformat(), "ban_end": e.isoformat()}


# --- Weather ----------------------------------------------------------------------

_wx_cache: dict = {}


def hourly(lon: float, lat: float) -> dict:
    key = (round(lon, 2), round(lat, 2))
    hit = _wx_cache.get(key)
    if hit and time.time() - hit[0] < 1800:
        return hit[1]
    q = urllib.parse.urlencode(
        {
            "latitude": round(lat, 3),
            "longitude": round(lon, 3),
            "hourly": "temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,precipitation,precipitation_probability,boundary_layer_height",
            "daily": "sunrise,sunset",
            "forecast_days": 14,
            "timezone": "Europe/Rome",
            "wind_speed_unit": "kmh",
        }
    )
    try:
        d = json.loads(live._get(f"{live.OPEN_METEO}?{q}", 20))
    except Exception as exc:
        raise live.LiveError("The weather forecast (Open-Meteo) is unavailable right now") from exc
    _wx_cache[key] = (time.time(), d)
    return d


_now_cache: dict = {}


def weather_now(lon: float, lat: float) -> dict:
    """Current conditions at the field (Open-Meteo, refreshed every 5 minutes)."""
    key = (round(lon, 3), round(lat, 3))
    hit = _now_cache.get(key)
    if hit and time.time() - hit[0] < 300:
        return hit[1]
    q = urllib.parse.urlencode(
        {
            "latitude": round(lat, 4),
            "longitude": round(lon, 4),
            "current": "temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,precipitation,cloud_cover,is_day",
            "timezone": "Europe/Rome",
            "wind_speed_unit": "kmh",
        }
    )
    try:
        c = json.loads(live._get(f"{live.OPEN_METEO}?{q}", 15))["current"]
    except Exception as exc:
        raise live.LiveError("Current weather is unavailable right now") from exc
    blh = None
    try:  # mixing height comes hourly only: take this hour's value
        h = hourly(lon, lat)["hourly"]
        hour = c["time"][:13]
        i = next((k for k, t in enumerate(h["time"]) if t.startswith(hour)), None)
        blh = h["boundary_layer_height"][i] if i is not None else None
    except Exception:
        pass
    out = {
        "time": c["time"],
        "temp": c["temperature_2m"],
        "rh": c["relative_humidity_2m"],
        "wind": c["wind_speed_10m"],
        "dir": c["wind_direction_10m"],
        "gust": c["wind_gusts_10m"],
        "rain": c["precipitation"],
        "cloud": c["cloud_cover"],
        "is_day": bool(c["is_day"]),
        "blh": blh,
        "toward_name": live._bearing_name((c["wind_direction_10m"] + 180) % 360),
    }
    _now_cache[key] = (time.time(), out)
    return out


# --- Rating each hour ---------------------------------------------------------------

LEVEL_RANK = {"Low": 0, "Moderate": 1, "High": 2, "Very high": 3, "Extreme": 4}


def _rate(h: dict, risk_level: str | None, banned: bool, daylight: bool, full: bool) -> tuple[str, list[str], float]:
    """('green'|'amber'|'red'|'banned'|'night', reasons, score 0-100)."""
    if banned:
        return "banned", ["Legal ban period"], 0
    if not daylight:
        return "night", ["Burn only in daylight, finishing two hours before sunset"], 0
    red, amber = [], []
    w, g, rh, t = h["wind"], h["gust"], h["rh"], h["temp"]
    blh, rain, pop = h["blh"], h["rain"], h["rain_prob"]
    if w > 20:
        red.append(f"Wind {w:.0f} km/h: fire may spread")
    elif w > 15:
        amber.append(f"Fresh wind {w:.0f} km/h")
    elif w < 3:
        amber.append("Almost calm: smoke will hang over the field")
    if g > 35:
        red.append(f"Gusts {g:.0f} km/h")
    elif g > 28:
        amber.append(f"Gusts {g:.0f} km/h")
    if rh < 30:
        red.append(f"Very dry air ({rh:.0f}%)")
    elif rh < 40:
        amber.append(f"Dry air ({rh:.0f}%)")
    if t > 30:
        amber.append(f"Hot ({t:.0f} °C)")
    if blh is not None:
        if blh < 250:
            red.append(f"Smoke trapped near the ground (mixing height {blh:.0f} m)")
        elif blh < 600:
            amber.append(f"Low mixing height ({blh:.0f} m): smoke disperses poorly")
    if rain >= 0.5 or pop >= 60:
        amber.append("Rain: piles too wet, smoky burn")
    if risk_level in ("Very high", "Extreme"):
        red.append(f"AI fire danger {risk_level}")
    elif risk_level == "High":
        amber.append("AI fire danger High")
    if full:
        amber.append("Valley burn slots full")
    # Closeness to ideal: wind 6-12 km/h, humidity 50-70%, high mixing height.
    score = 100.0
    score -= min(40, abs(w - 9) * 4)
    score -= min(25, max(0, 50 - rh) * 1.2 + max(0, rh - 85) * 1.0)
    score -= 0 if blh is None else min(25, max(0, 1000 - blh) / 30)
    score -= 15 * LEVEL_RANK.get(risk_level or "Moderate", 1) / 4
    if red:
        return "red", red + amber, max(0, score - 60)
    if amber:
        return "amber", amber, max(0, score - 25)
    return "green", ["Good conditions"], max(5, score)


def _ai_risk(lon, lat, store):
    try:
        ctx = risk.get_context(CircleArea(type="circle", center=(lon, lat), radius_km=10), store)
        return {d["date"]: d for d in risk.forecast(ctx)["days"]}
    except Exception as exc:
        log.warning("AI risk for farm unavailable: %s", exc)
        return {}


def burn_window(field: dict, store, farm_id: str | None = None) -> dict:
    lon, lat = field["lon"], field["lat"]
    wx = hourly(lon, lat)
    region = region_of(lon, lat)
    ai = _ai_risk(lon, lat, store)
    valley = burns.valley_of(lon, lat)
    items = burns._load()
    h = wx["hourly"]
    sun = {d: (datetime.fromisoformat(r), datetime.fromisoformat(s)) for d, r, s in zip(wx["daily"]["time"], wx["daily"]["sunrise"], wx["daily"]["sunset"])}
    now_local = datetime.now(ROME).replace(tzinfo=None)

    days = {}
    for i, ts in enumerate(h["time"]):
        t = datetime.fromisoformat(ts)
        d = t.date().isoformat()
        rise, sset = sun[d]
        if d not in days:
            r = ai.get(d)
            used = burns.slots_used(valley, d, items)
            days[d] = {
                "date": d,
                "risk": {"level": r["level"], "score": r["score"]} if r else None,
                "legal": legal_for(region, t.date(), r["level"] if r else None),
                "sunrise": rise.strftime("%H:%M"),
                "sunset": sset.strftime("%H:%M"),
                "slots_used": used,
                "slots_cap": burns.VALLEY_CAP,
                "hours": [],
            }
        day = days[d]
        hr = {
            "hour": t.hour,
            "temp": h["temperature_2m"][i],
            "rh": h["relative_humidity_2m"][i],
            "wind": h["wind_speed_10m"][i],
            "dir": h["wind_direction_10m"][i],
            "gust": h["wind_gusts_10m"][i],
            "rain": h["precipitation"][i] or 0,
            "rain_prob": h["precipitation_probability"][i] or 0,
            "blh": h["boundary_layer_height"][i],
        }
        daylight = rise + timedelta(hours=1) <= t <= sset - timedelta(hours=2) and t >= now_local - timedelta(minutes=30)
        full = day["slots_used"] >= burns.VALLEY_CAP
        status, reasons, score = _rate(hr, day["risk"]["level"] if day["risk"] else None, day["legal"]["banned"], daylight, full)
        if day["legal"]["warning"] and status == "green" and not day["legal"]["banned"]:
            status, reasons = "amber", [day["legal"]["warning"]]
        day["hours"].append({**hr, "status": status, "reasons": reasons, "score": round(score)})

    # Best windows: runs of 2+ green hours on the same day.
    windows = []
    for d in days.values():
        run = []
        for hr in d["hours"] + [{"status": None}]:
            if hr.get("status") == "green":
                run.append(hr)
                continue
            if len(run) >= 2:
                windows.append({"date": d["date"], "start": run[0]["hour"], "end": run[-1]["hour"] + 1, "score": round(sum(x["score"] for x in run) / len(run)), "hours": len(run)})
            run = []
    windows.sort(key=lambda w: (-w["score"] - min(w["hours"], 4) * 2, w["date"], w["start"]))

    return {
        "field": field,
        "region": {"id": region["id"], "name": region["name"]} if region else None,
        "days": list(days.values()),
        "windows": windows[:6],
        "ai_days": len(ai),
        "legal": {
            "law": "D.Lgs. 152/2006, art. 182 comma 6-bis",
            "law_url": LAW_URL,
            "max_m3_per_ha": MAX_M3_PER_HA,
            "rules": [
                f"Small piles of plant residue only, burnt where they were produced: at most {MAX_M3_PER_HA} m³ per hectare per day.",
                "Banned during your region's high fire-danger period and whenever the Region or Comune suspends burning (high danger, poor air quality).",
                "Burn in daylight, never in strong wind, stay until it is fully out, and keep water and tools at hand.",
                "Keep well away from woodland, hedges, roads and buildings; tell neighbours and, where required, the Comune or forestry service.",
            ],
            "disclaimer": "Dates are the usual ones and are set each year by regional decree; always check your Region's and Comune's current ordinances.",
        },
        "slots": {"valley": valley, "cap": burns.VALLEY_CAP},
    }


# --- Neighbourhood alerts ------------------------------------------------------------


def alerts(field: dict, store, window: dict, farm_id: str | None, my_burns: list[dict]) -> list[dict]:
    lon, lat = field["lon"], field["lat"]
    out = []
    for b in my_burns:
        if b["status"] == "escape":
            out.append({"level": "danger", "kind": "escape", "text": f"Your burn on {b['date']} — {b['status_note']}. Call 112 if it is out of control."})
    try:
        lf = live.live_fires(CircleArea(type="circle", center=(lon, lat), radius_km=15))
        bookings = burns.with_status([x for x in burns._load() if not x.get("cancelled")], [])
        for inc in lf["incidents"][:5]:
            d = float(live._km(lon, lat, inc["lon"], inc["lat"]))
            bearing = (math.degrees(math.atan2((inc["lon"] - lon) * math.cos(math.radians(lat)), inc["lat"] - lat)) + 360) % 360
            planned = burns.match_incident(inc["points"], inc["latest"], inc["first"], bookings)
            level = "info" if planned else "danger" if d < 3 and inc["age_h"] < 12 else "warn"
            what = "a planned agricultural burn" if planned else "an active fire"
            out.append({"level": level, "kind": "fire", "text": f"NASA satellites saw {what} {d:.1f} km {live._bearing_name(bearing)} of your field, {inc['age_h']:.0f} h ago.", "lon": inc["lon"], "lat": inc["lat"]})
    except Exception as exc:
        log.warning("Live fires for farm alerts failed: %s", exc)
    for d in window["days"][:4]:
        r = d["risk"]
        if r and LEVEL_RANK[r["level"]] >= 2:
            out.append({"level": "warn" if r["level"] == "High" else "danger", "kind": "risk", "text": f"Fire danger {r['level']} around your field on {datetime.fromisoformat(d['date']).strftime('%a %d %b')}: no burning, watch for fires nearby."})
    for d in window["days"][:3]:
        if d["legal"]["banned"]:
            out.append({"level": "info", "kind": "legal", "text": f"Burning is banned on {datetime.fromisoformat(d['date']).strftime('%a %d %b')} (regional high-danger period)."})
            break
    return out


# --- Field safety check ------------------------------------------------------------

DIRS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"]


def field_safety(field: dict) -> dict:
    from scipy.ndimage import distance_transform_edt

    lon, lat = field["lon"], field["lat"]
    half_m = 300
    dlat = half_m / 110570
    dlon = half_m / (111320 * math.cos(math.radians(lat)))
    bounds = (lon - dlon, lat - dlat, lon + dlon, lat + dlat)
    n = 60  # 10 m pixels
    lc = landcover.worldcover(bounds, n, n)
    px = 2 * half_m / n
    xs = (np.arange(n) + 0.5) * px - half_m
    X, Y = np.meshgrid(xs, -xs)  # metres east/north of the field centre
    if field.get("polygon"):
        poly = PolygonArea(type="polygon", coords=[tuple(p) for p in field["polygon"]])
        LON = lon + X / (111320 * math.cos(math.radians(lat)))
        LAT = lat + Y / 110570
        inside = poly.contains(LON.ravel(), LAT.ravel()).reshape(n, n)
        if not inside.any():
            inside = np.hypot(X, Y) <= px
    else:
        inside = np.hypot(X, Y) <= 15  # a pin: assume a burn spot of ~15 m
    dist = distance_transform_edt(~inside) * px  # metres from the field edge
    ang = (np.degrees(np.arctan2(X, Y)) + 360) % 360
    sector = ((ang + 22.5) // 45).astype(int) % 8

    def nearest(mask):
        m = mask & ~inside
        res = []
        for k in range(8):
            d = dist[m & (sector == k)]
            res.append(round(float(d.min())) if d.size else None)
        overall = dist[m]
        return res, (round(float(overall.min())) if overall.size else None)

    woody, woody_min = nearest((lc == 10) | (lc == 20))
    built, built_min = nearest(lc == 50)
    grass, _ = nearest(lc == 30)
    advice = []
    for k in range(8):
        if woody[k] is not None and woody[k] <= 100:
            advice.append({"level": "warn" if woody[k] > 50 else "danger", "text": f"Clear a 5 m firebreak on the {DIRS[k]} side: trees or shrubs {woody[k]} m away."})
    for k in range(8):
        if built[k] is not None and built[k] <= 100:
            advice.append({"level": "warn", "text": f"Buildings {built[k]} m to the {DIRS[k]}: burn only when the wind blows smoke away from them."})
    if not advice:
        advice.append({"level": "ok", "text": "No woodland or buildings within 100 m: keep a 3 m cleared strip around the piles."})

    lut = np.zeros((256, 4), dtype=np.uint8)
    for cid, (_, _, color, _) in landcover.CLASSES.items():
        lut[cid] = (*color, 150)
    rgba = lut[lc]
    rgba[inside] = (255, 255, 255, 60)
    return {
        "bounds": list(bounds),
        "image": landcover._png(rgba),
        "nearest_woodland_m": woody_min,
        "nearest_building_m": built_min,
        "by_direction": [{"dir": DIRS[k], "woodland_m": woody[k], "building_m": built[k], "grass_m": grass[k]} for k in range(8)],
        "advice": advice,
    }


# --- Smoke plume preview --------------------------------------------------------------

_poi_cache: dict = {}
_poi_failed: dict = {}
_poi_lock = threading.Lock()


def _pois(lon, lat):
    """Towns, schools, hospitals and motorways near the field (OpenStreetMap), cached."""
    key = (round(lon, 2), round(lat, 2))
    if key in _poi_cache:
        return _poi_cache[key]
    half = 0.2
    if time.time() - _poi_failed.get(key, 0) < 180:  # OpenStreetMap was busy a moment ago
        return [
            {"kind": "town", "name": c["name"], "lon": c["lon"], "lat": c["lat"]}
            for a in AREAS for c in a["cities"] if abs(c["lon"] - lon) < half and abs(c["lat"] - lat) < half
        ]
    b = f"{lat - half:.3f},{lon - half:.3f},{lat + half:.3f},{lon + half:.3f}"
    q = (
        f'[out:json][timeout:30];(node["place"~"^(city|town|village|hamlet|suburb)$"]({b});'
        f'nwr["amenity"~"^(school|kindergarten|hospital|clinic|nursing_home)$"]({b});'
        f'way["highway"~"^(motorway|trunk)$"]({b}););out center qt;'
    )
    body = urllib.parse.urlencode({"data": q}).encode()
    from concurrent.futures import ThreadPoolExecutor, as_completed


    def ask(url):
        req = urllib.request.Request(url, data=body, headers=live.UA)
        with urllib.request.urlopen(req, timeout=25, context=live.SSL_CONTEXT) as res:
            return json.load(res)

    result = None
    ex = ThreadPoolExecutor(len(live.OVERPASS))
    futs = [ex.submit(ask, u) for u in live.OVERPASS]
    try:
        for f in as_completed(futs, timeout=12):
            try:
                result = f.result()
                break
            except Exception:
                continue
    except Exception:
        pass
    ex.shutdown(wait=False, cancel_futures=True)
    pois = []
    for el in (result or {}).get("elements", []):
        tags = el.get("tags", {})
        c = el if "lat" in el else el.get("center")
        if not c:
            continue
        if "place" in tags:
            kind = "town"
        elif tags.get("amenity") in ("hospital", "clinic", "nursing_home"):
            kind = "hospital"
        elif "amenity" in tags:
            kind = "school"
        else:
            kind = "motorway"
        pois.append({"kind": kind, "name": tags.get("name") or tags.get("ref") or kind, "lon": c["lon"], "lat": c["lat"]})
    if result is None:  # fall back to our own list of main cities
        _poi_failed[key] = time.time()
        for a in AREAS:
            for cty in a["cities"]:
                if abs(cty["lon"] - lon) < half and abs(cty["lat"] - lat) < half:
                    pois.append({"kind": "town", "name": cty["name"], "lon": cty["lon"], "lat": cty["lat"]})
    else:
        with _poi_lock:
            _poi_cache[key] = pois
    return pois


def _cone(lon, lat, toward_deg, length_km, half_angle):
    pts = [[lon, lat]]
    for a in np.linspace(toward_deg - half_angle, toward_deg + half_angle, 13):
        b = math.radians(a)
        pts.append([lon + length_km * math.sin(b) / (111.32 * math.cos(math.radians(lat))), lat + length_km * math.cos(b) / 110.57])
    pts.append([lon, lat])
    return pts


def smoke_day(field: dict, day: str) -> dict:
    lon, lat = field["lon"], field["lat"]
    wx = hourly(lon, lat)
    h = wx["hourly"]
    pois = _pois(lon, lat)
    # People: WorldPop on a ~250 m grid around the field.
    half = 0.2
    bounds = (lon - half, lat - half, lon + half, lat + half)
    nx = ny = 160
    pop = landcover.population(bounds, nx, ny)
    gx = bounds[0] + (np.arange(nx) + 0.5) * (2 * half) / nx
    gy = bounds[3] - (np.arange(ny) + 0.5) * (2 * half) / ny
    GX, GY = np.meshgrid(gx, gy)
    dist_grid = live._km(lon, lat, GX, GY)
    bear_grid = (np.degrees(np.arctan2((GX - lon) * math.cos(math.radians(lat)), GY - lat)) + 360) % 360
    hours = []
    for i, ts in enumerate(h["time"]):
        if not ts.startswith(day):
            continue
        wind, frm, blh = h["wind_speed_10m"][i], h["wind_direction_10m"][i], h["boundary_layer_height"][i]
        toward = (frm + 180) % 360
        length = float(np.clip(wind * 1.5, 1.5, 20))
        half_angle = 15 + 25 * max(0.0, 1 - wind / 15)
        diff = np.abs((bear_grid - toward + 180) % 360 - 180)
        in_cone = (diff <= half_angle) & (dist_grid <= length) & (dist_grid > 0.15)
        people = int(round(float(pop[in_cone].sum()))) if pop is not None else None
        hit = []
        for p in pois:
            d = float(live._km(lon, lat, p["lon"], p["lat"]))
            b = (math.degrees(math.atan2((p["lon"] - lon) * math.cos(math.radians(lat)), p["lat"] - lat)) + 360) % 360
            if 0.15 < d <= length and abs((b - toward + 180) % 360 - 180) <= half_angle:
                hit.append({**p, "km": round(d, 1)})
        hit.sort(key=lambda p: (p["kind"] != "hospital", p["kind"] != "school", p["km"]))
        hours.append(
            {
                "hour": int(ts[11:13]),
                "wind": wind,
                "from": frm,
                "toward": round(toward),
                "toward_name": live._bearing_name(toward),
                "length_km": round(length, 1),
                "blh": blh,
                "trapped": blh is not None and blh < 400,
                "cone": [[round(x, 5), round(y, 5)] for x, y in _cone(lon, lat, toward, length, half_angle)],
                "people": people,
                "hits": hit[:8],
            }
        )
    return {"date": day, "hours": hours, "pois_source": "openstreetmap" if (round(lon, 2), round(lat, 2)) in _poi_cache else "cities", "population": pop is not None}


# --- When the neighbours burn ------------------------------------------------------------


def burn_calendar(field: dict, store, radius_km: float = 30) -> dict:
    """Agricultural burns within radius_km of the field, on the harmonised VIIRS scale.

    Same rule as the scientist view: VIIRS observed from Feb 2012 (NOAA-20 x 0.953 on
    S-NPP gap days); before that MODIS cell-days (per satellite, as the model counts)
    converted month by month with the area's harmonised factor (harmonised value /
    MODIS cell-days for all fires within the radius). Without this, burning would seem
    to jump in 2012 only because VIIRS sees smaller fires. 2000-2002 (Terra only) are
    outside the model and left out.
    """
    from . import harmonised
    from .data import MODIS, VIIRS
    from .firetype import AGRICULTURAL

    lon, lat = field["lon"], field["lat"]
    det = store.detections
    circle = det[live._km(lon, lat, det["lon"].to_numpy(), det["lat"].to_numpy()) <= radius_km]
    end = det["date"].max()

    # Monthly conversion factor for this circle (all fire types, as the model is calibrated).
    hm = harmonised.monthly(circle, False, end)
    conv = hm[hm["source"] == "converted"]
    factor = {(int(r.year), int(r.month)): (r.value / r.modis if r.modis else 0.0) for r in conv.itertuples()}

    agr = circle[circle["ftype"] == AGRICULTURAL]
    after = agr["date"] >= harmonised.JOIN
    # From Feb 2012: VIIRS cell-days, NOAA-20 days weighted 0.953.
    v = agr[after & (agr["sensor"] == VIIRS)].drop_duplicates(["ci", "cj", "date"])
    vw = pd.Series(np.where(v["sat"].astype(str).str.upper().isin(harmonised.NOAA20), harmonised.N20_FACTOR, 1.0), index=v.index)
    # Before: MODIS cell-days per satellite x the month's factor.
    m = agr[~after & (agr["sensor"] == MODIS) & (agr["date"].dt.year >= harmonised.FIRST_YEAR)].drop_duplicates(["ci", "cj", "date", "sat"])
    mw = pd.Series([factor.get((d.year, d.month), 0.0) for d in m["date"]], index=m.index, dtype=float)
    days = pd.concat([v["date"], m["date"]])
    weights = pd.concat([vw, mw])

    years = list(range(harmonised.FIRST_YEAR, int(end.year) + 1))
    by_month = weights.groupby([days.dt.year.to_numpy(), days.dt.month.to_numpy()]).sum()
    matrix = [[round(float(by_month.get((y, mo), 0.0)), 1) for mo in range(1, 13)] for y in years]
    converted = [[pd.Timestamp(y, mo, 1) < harmonised.JOIN for mo in range(1, 13)] for y in years]
    week = ((days.dt.dayofyear - 1) // 7).clip(upper=51).to_numpy()
    n_years = max(1, len(years) - (0 if end.month == 12 and end.day == 31 else 1))
    weekly = [round(float(weights[week == k].sum()) / n_years, 2) for k in range(52)]
    top = sorted(range(52), key=lambda k: -weekly[k])[:3]
    return {
        "radius_km": radius_km,
        "years": years,
        "matrix": matrix,
        "converted": converted,
        "unit": "agricultural fire cell-days (VIIRS scale)",
        "monthly": [round(sum(r[mo] for r in matrix), 1) for mo in range(12)],
        "weekly": weekly,
        "peak_weeks": top,
        "total": round(float(weights.sum())),
    }
