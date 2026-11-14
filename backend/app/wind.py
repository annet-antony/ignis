"""Historical daily wind for a grid of points, from the Open-Meteo archive API.

Open-Meteo is free and needs no key. One request covers every grid point and
the whole date range; results are cached in memory per area and range.
"""

from __future__ import annotations

import json
import logging
import ssl
import urllib.parse
import urllib.request
from functools import lru_cache

import certifi
import numpy as np

log = logging.getLogger(__name__)

# Use Mozilla's CA bundle rather than the OS store: some Windows machines carry
# an expired root that makes every HTTPS request fail verification.
SSL_CONTEXT = ssl.create_default_context(cafile=certifi.where())

ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"
GRID_N = 5  # points per side
MAX_DAYS = 400


class WindError(RuntimeError):
    pass


def wind_grid(bounds: tuple[float, float, float, float], start: str, end: str) -> dict:
    # Round so tiny pans/edits reuse the cache.
    key = tuple(round(v, 2) for v in bounds)
    return _fetch(key, start, end)


@lru_cache(maxsize=64)
def _fetch(bounds: tuple[float, float, float, float], start: str, end: str) -> dict:
    w, s, e, n = bounds
    # Cell centres of an N×N grid, so points sit inside the area, not on its edge.
    lons = w + (np.arange(GRID_N) + 0.5) * (e - w) / GRID_N
    lats = s + (np.arange(GRID_N) + 0.5) * (n - s) / GRID_N
    pts = [(round(float(lo), 3), round(float(la), 3)) for la in lats for lo in lons]

    query = urllib.parse.urlencode(
        {
            "latitude": ",".join(str(p[1]) for p in pts),
            "longitude": ",".join(str(p[0]) for p in pts),
            "start_date": start,
            "end_date": end,
            "daily": "wind_speed_10m_max,wind_direction_10m_dominant",
            "wind_speed_unit": "kmh",
            "timezone": "UTC",
        }
    )
    req = urllib.request.Request(f"{ARCHIVE_URL}?{query}", headers={"User-Agent": "ignis-fire-app"})
    try:
        with urllib.request.urlopen(req, timeout=20, context=SSL_CONTEXT) as res:
            payload = json.load(res)
    except Exception as exc:  # network, HTTP or JSON errors all mean "no wind"
        log.warning("Open-Meteo request failed: %s", exc)
        raise WindError("Wind data is unavailable right now") from exc

    if isinstance(payload, dict):  # a single location comes back unwrapped
        payload = [payload]
    if not payload or "daily" not in payload[0]:
        raise WindError(payload[0].get("reason", "Unexpected wind response") if payload else "Empty wind response")

    return {
        "points": pts,
        "dates": payload[0]["daily"]["time"],
        # per point: one value per day (null where the archive has no value)
        "speed": [p["daily"]["wind_speed_10m_max"] for p in payload],
        "direction": [p["daily"]["wind_direction_10m_dominant"] for p in payload],
        "units": {"speed": "km/h", "direction": "degrees, the direction wind blows from"},
    }
