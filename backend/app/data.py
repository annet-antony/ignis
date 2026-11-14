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
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from .firetype import classify

log = logging.getLogger(__name__)

GRID_DEG = 0.05
MODIS, VIIRS = 1, 2  # bit flags for the `sensors` column

DATA_DIR = os.environ.get(
    "ASTROBOO_DATA_DIR",
    os.path.join(os.path.dirname(__file__), "..", "..", "data", "raw"),
)
# NOAA-20 detections added every 3 hours after the stored files (updater.py).
LIVE_DIR = os.path.join(os.path.dirname(__file__), "..", "..", "data", "state", "live")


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


SNPP_SATS = {"N", "SNPP", "NPP", "S-NPP", "SUOMI NPP"}
NOAA20_SATS = {"1", "N20", "NOAA-20", "NOAA20", "J1", "NOAA 20"}


def _one_viirs_stream(det: pd.DataFrame) -> pd.DataFrame:
    """VIIRS on the Suomi-NPP record: NOAA-20 detections are kept only on days with no
    S-NPP data anywhere (outages, and since S-NPP ended in Oct 2026). The harmonisation
    model is on the S-NPP scale; its 0.953 NOAA-20 factor is applied when counting."""
    if "sat" not in det:
        return det
    sat = det["sat"].astype(str).str.upper()
    viirs = det["sensor"] == VIIRS
    snpp_days = set(det.loc[viirs & sat.isin(SNPP_SATS), "date"].unique())
    drop = viirs & sat.isin(NOAA20_SATS) & det["date"].isin(snpp_days)
    if drop.any():
        log.info("NOAA-20: %d detections on S-NPP days left out, %d on S-NPP gap days kept",
                 int(drop.sum()), int((viirs & sat.isin(NOAA20_SATS) & ~drop).sum()))
    return det[~drop].reset_index(drop=True)


def _mask_fixed_sources(det: pd.DataFrame, cell: float = 0.02) -> pd.DataFrame:
    """Near-real-time files have no type column, so volcanoes (Etna, Stromboli, Vulcano)
    would count as fires. Drop untyped detections in ~2 km cells (and their neighbours)
    that the archive flags as volcanic (type 1). Industrial sites are not masked: a
    6 km box around every flagged site also removes real farm fires."""
    flagged = det[det["src_type"] == 1]
    untyped = det["src_type"].isna()
    if flagged.empty or not untyped.any():
        return det
    fi = np.floor(flagged["lat"].to_numpy() / cell).astype(int)
    fj = np.floor(flagged["lon"].to_numpy() / cell).astype(int)
    bad = {(i + di, j + dj) for i, j in set(zip(fi.tolist(), fj.tolist())) for di in (-1, 0, 1) for dj in (-1, 0, 1)}
    ui = np.floor(det["lat"].to_numpy() / cell).astype(int)
    uj = np.floor(det["lon"].to_numpy() / cell).astype(int)
    hit = untyped.to_numpy() & np.fromiter(((a, b) in bad for a, b in zip(ui.tolist(), uj.tolist())), bool, len(det))
    log.info("Masked %d untyped near-real-time detections at volcanoes", int(hit.sum()))
    return det[~hit].reset_index(drop=True)


STATIC_CELL = 0.01  # ~1 km


def industrial_cells(det: pd.DataFrame) -> set:
    """~1 km cells the archive flags again and again as static land sources (type 2:
    refineries, steel works, factories) and where those flags are most detections.

    Near-real-time files have no type column, so their detections in these cells are
    dropped. Tight on purpose: one cell, no neighbours, VIIRS-flagged 3+ times (or MODIS
    20+ times), and at least half of the cell's archive detections flagged static."""
    typed = det[det["src_type"].notna()]
    if typed.empty:
        return set()
    ci = np.floor(typed["lat"].to_numpy() / STATIC_CELL).astype(int)
    cj = np.floor(typed["lon"].to_numpy() / STATIC_CELL).astype(int)
    t = pd.DataFrame({"i": ci, "j": cj, "static": (typed["src_type"] == 2).to_numpy(), "viirs": (typed["sensor"] == VIIRS).to_numpy()})
    g = t.groupby(["i", "j"])
    stats = pd.DataFrame({
        "n": g.size(),
        "static": g["static"].sum(),
        "sv": t[t["static"] & t["viirs"]].groupby(["i", "j"]).size(),
        "sm": t[t["static"] & ~t["viirs"]].groupby(["i", "j"]).size(),
    }).fillna(0)
    keep = ((stats["sv"] >= 3) | (stats["sm"] >= 20)) & (stats["static"] >= 0.5 * stats["n"])
    return set(stats.index[keep])


def in_cells(lon: np.ndarray, lat: np.ndarray, cells: set) -> np.ndarray:
    if not cells or not len(lon):
        return np.zeros(len(lon), bool)
    ci = np.floor(np.asarray(lat) / STATIC_CELL).astype(int)
    cj = np.floor(np.asarray(lon) / STATIC_CELL).astype(int)
    return np.fromiter(((a, b) in cells for a, b in zip(ci.tolist(), cj.tolist())), bool, len(ci))


@dataclass
class FireStore:
    detections: pd.DataFrame  # harmonized detections (low confidence removed)
    cell_days: pd.DataFrame  # one row per grid cell per burning day
    raw_counts: dict
    fire_types: dict
    static_cells: set = field(default_factory=set)  # industrial ~1 km cells (see industrial_cells)

    @classmethod
    def load(cls) -> "FireStore":
        files = sorted(glob.glob(os.path.join(DATA_DIR, "*.csv"))) + sorted(glob.glob(os.path.join(LIVE_DIR, "*.csv")))
        kinds = {f: _sensor_of(f) for f in files}
        modis = _load_sensor([f for f, k in kinds.items() if k == MODIS], MODIS)
        viirs = _load_sensor([f for f, k in kinds.items() if k == VIIRS], VIIRS)
        log.info("Fire files: %s", {os.path.basename(f): ("MODIS" if k == MODIS else "VIIRS" if k == VIIRS else "skipped") for f, k in kinds.items()})
        raw_counts = {"modis": len(modis), "viirs": len(viirs)}
        det = pd.concat([modis, viirs], ignore_index=True)
        det = _one_viirs_stream(det)
        det = _mask_fixed_sources(det)
        # Static land sources (refineries, factories) are kept aside: they are not
        # vegetation fires, but they tell the classifier where industry burns.
        static_points = det.loc[det["src_type"] == 2, ["lon", "lat", "sensor"]]
        static_cells = industrial_cells(det)
        hit = det["src_type"].isna().to_numpy() & in_cells(det["lon"].to_numpy(), det["lat"].to_numpy(), static_cells)
        log.info("Industrial cells: %d; masked %d untyped near-real-time detections in them", len(static_cells), int(hit.sum()))
        det = det[~hit]
        det = det[det["src_type"].isna() | (det["src_type"] == 0)]
        det = det[det["conf"] != "low"].drop(columns="src_type").reset_index(drop=True)
        det["ftype"], type_summary = classify(det, static_points)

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
        return cls(detections=det, cell_days=cd, raw_counts=raw_counts, fire_types=type_summary, static_cells=static_cells)

    def detections_in(self, inside, start: str, end: str) -> pd.DataFrame:
        """Detections in [start, end] (dates, inclusive) for which inside(lon, lat) is true.

        `inside` takes and returns numpy arrays, so any area shape plugs in.
        """
        det = self.detections
        in_range = (det["date"] >= pd.Timestamp(start)) & (det["date"] <= pd.Timestamp(end))
        sel = det[in_range]
        return sel[inside(sel["lon"].to_numpy(), sel["lat"].to_numpy())]
