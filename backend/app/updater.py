"""Continuous NOAA-20 update: the fire record keeps growing after the stored files.

Every 3 hours (dossier, "Live pipeline"):

1. Download NASA FIRMS's open NOAA-20 VIIRS file for Europe (last 48 h, no MAP_KEY).
2. Keep detections over Italy (lat 35.5-47.0, lon 6.7-18.5, as in the dossier).
3. Append new ones to data/state/live/viirs noaa20 live.csv (duplicates skipped).
4. Reload the fire record in the background and swap it in. The loader applies the
   usual rules: confidence filter, volcano and industrial masks (the near-real-time
   file has no type column), and NOAA-20 x 0.953 on days with no S-NPP data. The
   harmonised record needs no re-run: only months before Feb 2012 are converted.

Turn off with IGNIS_LIVE_UPDATE=0.
"""

from __future__ import annotations

import io
import logging
import os
import threading
import time
from datetime import datetime, timezone

import pandas as pd

from .live import _get

log = logging.getLogger(__name__)

URL = "https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-20-viirs-c2/csv/J1_VIIRS_C2_Europe_48h.csv"
LIVE_DIR = os.path.join(os.path.dirname(__file__), "..", "..", "data", "state", "live")
LIVE_FILE = os.path.join(LIVE_DIR, "viirs noaa20 live.csv")
ITALY = (6.7, 35.5, 18.5, 47.0)  # west, south, east, north
EVERY_S = 3 * 3600
FIRST_DELAY_S = 60
KEY = ["latitude", "longitude", "acq_date", "acq_time"]

_status: dict = {"enabled": False, "last_run": None, "last_new": 0, "total_live": 0, "error": None}


def status() -> dict:
    return dict(_status)


def fetch_once() -> int:
    """Download, filter, append. Returns how many new detections were stored."""
    raw = pd.read_csv(io.BytesIO(_get(URL, 60)), dtype={"acq_time": str})
    raw.columns = raw.columns.str.strip().str.lower()
    w, s, e, n = ITALY
    it = raw[(raw["longitude"] >= w) & (raw["longitude"] <= e) & (raw["latitude"] >= s) & (raw["latitude"] <= n)].copy()
    it["acq_time"] = it["acq_time"].astype(str).str.zfill(4)
    it["satellite"] = "N20"
    it["instrument"] = "VIIRS"
    os.makedirs(LIVE_DIR, exist_ok=True)
    if os.path.exists(LIVE_FILE):
        old = pd.read_csv(LIVE_FILE, dtype={"acq_time": str})
        merged = pd.concat([old, it], ignore_index=True)
    else:
        old = pd.DataFrame(columns=it.columns)
        merged = it
    merged["latitude"] = merged["latitude"].round(5)
    merged["longitude"] = merged["longitude"].round(5)
    merged = merged.drop_duplicates(subset=KEY).sort_values(["acq_date", "acq_time"])
    new = len(merged) - len(old)
    if new > 0:
        tmp = LIVE_FILE + ".tmp"
        merged.to_csv(tmp, index=False)
        os.replace(tmp, LIVE_FILE)
    _status["total_live"] = int(len(merged))
    return max(0, new)


def _loop(reload) -> None:
    time.sleep(FIRST_DELAY_S)
    while True:
        try:
            new = fetch_once()
            _status.update(last_run=datetime.now(timezone.utc).isoformat(timespec="seconds"), last_new=new, error=None)
            log.info("NOAA-20 update: %d new detections over Italy", new)
            if new:
                reload()
        except Exception as exc:  # network trouble: try again next time
            _status.update(last_run=datetime.now(timezone.utc).isoformat(timespec="seconds"), error=str(exc)[:200])
            log.warning("NOAA-20 update failed: %s", exc)
        time.sleep(EVERY_S)


def start(reload) -> None:
    """Run the 3-hourly update in a background thread. `reload()` rebuilds and swaps the record."""
    if os.environ.get("IGNIS_LIVE_UPDATE", "1") == "0":
        log.info("NOAA-20 update disabled (IGNIS_LIVE_UPDATE=0)")
        return
    _status["enabled"] = True
    threading.Thread(target=_loop, args=(reload,), daemon=True, name="noaa20-update").start()
