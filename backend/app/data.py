"""Load the raw FIRMS CSVs and harmonize MODIS + VIIRS into one fire record.

MODIS pixels are ~1 km and VIIRS ~375 m, so one fire yields many more VIIRS
detections than MODIS ones, and the two use different confidence scales.
To get one comparable dataset we:

1. Normalize every detection to a shared schema (lat, lon, date, frp, sensor,
   confidence class low/nominal/high).
2. Drop low-confidence detections and non-vegetation static sources
   (FIRMS `type` 1-3: volcanoes such as Etna, industrial sites, offshore).
3. Snap detections to a common grid (GRID_DEG, ~5 km) and aggregate to
   *fire cell-days*: a cell burning on a day counts once, whichever sensors or
   how many pixels saw it. FRP is the max seen, so overlaps are not doubled.
"""

from __future__ import annotations

import glob
import logging
import os
from dataclasses import dataclass

import numpy as np
import pandas as pd

log = logging.getLogger(__name__)

GRID_DEG = 0.05
MODIS, VIIRS = 1, 2  # bit flags for the `sensors` column

DATA_DIR = os.environ.get(
    "ASTROBOO_DATA_DIR",
    os.path.join(os.path.dirname(__file__), "..", "..", "data", "raw"),
)


def _confidence_class(df: pd.DataFrame, sensor: int) -> pd.Series:
    if sensor == MODIS:
        c = pd.to_numeric(df["confidence"], errors="coerce").fillna(0)
        return pd.Series(np.select([c < 30, c >= 80], ["low", "high"], "nominal"), index=df.index)
    mapping = {"l": "low", "n": "nominal", "h": "high"}
    return df["confidence"].astype(str).str.lower().map(mapping).fillna("nominal")


def _sensor_of(path: str) -> int | None:
    """MODIS or VIIRS from a FIRMS CSV's columns, so any file name works
    (e.g. fire_archive_SV-C2_123.csv, fire_nrt_M-C61_123.csv, modis 2026.csv)."""
    try:
        head = pd.read_csv(path, nrows=200)
    except Exception as exc:
        log.warning("Skipping %s: %s", path, exc)
        return None
    head.columns = head.columns.str.strip().str.lower()
    if not {"latitude", "longitude", "acq_date", "acq_time", "frp", "confidence"} <= set(head.columns):
        log.warning("Skipping %s: not a FIRMS fire file", path)
        return None
    if "bright_ti4" in head.columns:
        return VIIRS
    for col in ("instrument", "satellite"):
        if col in head.columns:
            vals = set(head[col].astype(str).str.upper())
            if vals & {"MODIS", "TERRA", "AQUA", "T", "A"}:
                return MODIS
            if vals & {"VIIRS", "SNPP", "N", "N20", "N21", "NOAA-20", "NOAA-21", "1", "J1", "J2"}:
                return VIIRS
    # VIIRS confidence is a letter (l/n/h); MODIS gives a number 0-100.
    conf = head["confidence"].astype(str).str.lower()
    if conf.isin(["l", "n", "h", "low", "nominal", "high"]).all():
        return VIIRS
    if pd.to_numeric(conf, errors="coerce").notna().all():
        return MODIS
    name = os.path.basename(path).lower()
    if "viirs" in name or "sv-c2" in name or "j1v" in name or "j2v" in name:
        return VIIRS
    if "modis" in name or "m-c61" in name:
        return MODIS
    log.warning("Skipping %s: cannot tell MODIS from VIIRS", path)
    return None


def _load_sensor(files: list[str], sensor: int) -> pd.DataFrame:
    if not files:
        log.warning("No %s files in %s", "MODIS" if sensor == MODIS else "VIIRS", DATA_DIR)
        return pd.DataFrame()
    df = pd.concat((pd.read_csv(f) for f in files), ignore_index=True)
    df.columns = df.columns.str.strip().str.lower()
    # Archive and near-real-time downloads overlap; keep each detection once.
    key = [c for c in ("latitude", "longitude", "acq_date", "acq_time", "satellite") if c in df.columns]
    df = df.drop_duplicates(subset=key).reset_index(drop=True)
    date = pd.to_datetime(df["acq_date"])
    # acq_time is HHMM in UTC; some files read it as int (357), others as "0357"
    hhmm = pd.to_numeric(df["acq_time"], errors="coerce").fillna(0).astype(int)
    out = pd.DataFrame(
        {
            "lat": df["latitude"].astype("float64"),
            "lon": df["longitude"].astype("float64"),
            "date": date,
            "time": date + pd.to_timedelta(hhmm // 100 * 60 + hhmm % 100, unit="min"),
            "frp": pd.to_numeric(df["frp"], errors="coerce").fillna(0.0),
            "conf": _confidence_class(df, sensor),
            "day": df["daynight"].astype(str).str.upper().eq("D") if "daynight" in df.columns else True,
            # Satellite (Terra / Aqua / N...): the harmonisation counts MODIS cell-days per satellite.
            "sat": df["satellite"].astype(str).str.strip() if "satellite" in df.columns else "",
            # FIRMS archive flag: 0 vegetation, 1 volcano, 2 static land source, 3 offshore
            "src_type": pd.to_numeric(df["type"], errors="coerce") if "type" in df.columns else np.nan,
        }
    )
    out["sensor"] = sensor
    return out


@dataclass
class FireStore:
    detections: pd.DataFrame  # harmonized detections (low confidence removed)
    cell_days: pd.DataFrame  # one row per grid cell per burning day
    raw_counts: dict

    @classmethod
    def load(cls) -> "FireStore":
        files = sorted(glob.glob(os.path.join(DATA_DIR, "*.csv")))
        kinds = {f: _sensor_of(f) for f in files}
        modis = _load_sensor([f for f, k in kinds.items() if k == MODIS], MODIS)
        viirs = _load_sensor([f for f, k in kinds.items() if k == VIIRS], VIIRS)
        log.info("Fire files: %s", {os.path.basename(f): ("MODIS" if k == MODIS else "VIIRS" if k == VIIRS else "skipped") for f, k in kinds.items()})
        raw_counts = {"modis": len(modis), "viirs": len(viirs)}
        det = pd.concat([modis, viirs], ignore_index=True)
        det = det[det["src_type"].isna() | (det["src_type"] == 0)]
        det = det[det["conf"] != "low"].drop(columns="src_type").reset_index(drop=True)

        det["ci"] = np.floor(det["lat"] / GRID_DEG).astype("int32")
        det["cj"] = np.floor(det["lon"] / GRID_DEG).astype("int32")
        cd = (
            det.groupby(["ci", "cj", "date"], sort=False)
            .agg(detections=("frp", "size"), frp=("frp", "max"), sensors=("sensor", lambda s: int(np.bitwise_or.reduce(s.unique()))))
            .reset_index()
        )
        cd["lat"] = (cd["ci"] + 0.5) * GRID_DEG
        cd["lon"] = (cd["cj"] + 0.5) * GRID_DEG
        cd = cd.sort_values("date").reset_index(drop=True)
        log.info("Loaded %s detections -> %s fire cell-days", len(det), len(cd))
        return cls(detections=det, cell_days=cd, raw_counts=raw_counts)

    def detections_in(self, inside, start: str, end: str) -> pd.DataFrame:
        """Detections in [start, end] (dates, inclusive) for which inside(lon, lat) is true.

        `inside` takes and returns numpy arrays, so any area shape plugs in.
        """
        det = self.detections
        in_range = (det["date"] >= pd.Timestamp(start)) & (det["date"] <= pd.Timestamp(end))
        sel = det[in_range]
        return sel[inside(sel["lon"].to_numpy(), sel["lat"].to_numpy())]
