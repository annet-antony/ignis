"""Fire intensity (fire radiative power, FRP) on one scale across the 2012 sensor switch.

FRP is measured per pixel, so MODIS (~1 km) and VIIRS (375 m) values differ for
the same fire. The calibration (data/harmonization/frp_calibration.py, fitted on
Feb 2012-2018 and tested on 2019-2025) gives:

- a per-region VIIRS/MODIS ratio for total FRP, and
- a MODIS threshold for high-intensity fire cell-days (one 5 km cell on one day
  with >= 100 MW on the VIIRS scale), matched so both sensors count the same.

Rules, like the fire-count harmonisation: VIIRS as observed from Feb 2012;
MODIS converted before that; MODIS after Feb 2012 is not used for intensity, so
the same fire is never counted twice. Per-pixel statistics (mean, maximum,
share >= 50 MW) can't be converted, so they come from one sensor per period:
VIIRS from Feb 2012, MODIS before.
"""

from __future__ import annotations

import json
import os
from datetime import date
from functools import lru_cache

import numpy as np
import pandas as pd

from .data import MODIS, VIIRS
from .harmonised import JOIN, region_of

PATH = os.path.join(os.path.dirname(__file__), "..", "..", "data", "harmonization", "frp_calibration.json")


@lru_cache(maxsize=1)
def calibration() -> dict | None:
    if not os.path.exists(PATH):
        return None
    with open(PATH, encoding="utf-8") as f:
        return json.load(f)


def sensor_for(start: date) -> int:
    """The one sensor used for per-pixel intensity statistics of a period starting at `start`."""
    return VIIRS if pd.Timestamp(start) >= JOIN else MODIS


def sensor_name(sensor: int) -> str:
    return "VIIRS" if sensor == VIIRS else "MODIS"


def one_sensor(sel: pd.DataFrame, start: date) -> pd.DataFrame:
    return sel[sel["sensor"] == sensor_for(start)]


def _ratio(det: pd.DataFrame) -> np.ndarray:
    cal = calibration()
    k = {r: v["k"] for r, v in cal["total_frp_ratio"].items()}
    reg = region_of(det["lon"].to_numpy(), det["lat"].to_numpy())
    return np.array([k.get(r, cal["total_frp_ratio_italy"]) for r in reg])


def harmonised_frp(det: pd.DataFrame) -> np.ndarray:
    """Each detection's contribution to total FRP on the VIIRS scale (0 when not used)."""
    after = (det["date"] >= JOIN).to_numpy()
    viirs = (det["sensor"] == VIIRS).to_numpy()
    modis = (det["sensor"] == MODIS).to_numpy()
    out = np.zeros(len(det))
    out[after & viirs] = det["frp"].to_numpy()[after & viirs]
    pre = ~after & modis
    if pre.any():
        out[pre] = det["frp"].to_numpy()[pre] * _ratio(det[pre])
    return out


def _cell_days(det: pd.DataFrame) -> pd.DataFrame:
    return det.groupby(["sensor", "ci", "cj", "date"], observed=True)["frp"].sum().reset_index()


def high_cell_days(det: pd.DataFrame) -> pd.DataFrame:
    """High-intensity fire cell-days on the VIIRS scale: VIIRS >= 100 MW from Feb 2012, MODIS >= matched threshold before."""
    cal = calibration()
    cd = _cell_days(det)
    after = cd["date"] >= JOIN
    keep = (after & (cd["sensor"] == VIIRS) & (cd["frp"] >= cal["high_cell_day_mw_viirs"])) | (
        ~after & (cd["sensor"] == MODIS) & (cd["frp"] >= cal["high_cell_day_mw_modis"])
    )
    return cd[keep]


def yearly(sel: pd.DataFrame) -> dict:
    """Per-year intensity: harmonised (VIIRS scale), MODIS only (scaled, one sensor) and the raw splice."""
    cal = calibration()
    y = sel["date"].dt.year
    harm = pd.Series(harmonised_frp(sel), index=sel.index).groupby(y).sum()
    m = sel["sensor"] == MODIS
    modis_scaled = pd.Series(sel["frp"].to_numpy() * np.where(m, _ratio(sel), 0), index=sel.index)[m.to_numpy()].groupby(y[m]).sum()
    raw_mask = ((sel["date"] < JOIN) & m) | ((sel["date"] >= JOIN) & (sel["sensor"] == VIIRS))
    raw = sel[raw_mask].groupby(y[raw_mask])["frp"].sum()

    cd = _cell_days(sel)
    after = cd["date"] >= JOIN
    hv = cd[after & (cd["sensor"] == VIIRS) & (cd["frp"] >= cal["high_cell_day_mw_viirs"])]
    hm_pre = cd[~after & (cd["sensor"] == MODIS) & (cd["frp"] >= cal["high_cell_day_mw_modis"])]
    hm_all = cd[(cd["sensor"] == MODIS) & (cd["frp"] >= cal["high_cell_day_mw_modis"])]
    # The straight splice uses the VIIRS threshold on raw MODIS cell-days before 2012.
    h_raw_pre = cd[~after & (cd["sensor"] == MODIS) & (cd["frp"] >= cal["high_cell_day_mw_viirs"])]
    return {
        "frp_harm": harm,
        "frp_modis": modis_scaled,
        "frp_raw": raw,
        "hi_harm": pd.concat([hv, hm_pre])["date"].dt.year.value_counts(),
        "hi_modis": hm_all["date"].dt.year.value_counts(),
        "hi_raw": pd.concat([hv, h_raw_pre])["date"].dt.year.value_counts(),
    }


def step_test(series: dict) -> dict | None:
    """Ratio of 2013-2017 to 2008-2012 yearly means, the dossier's window (1x = no change across the switch)."""

    def step(s):
        a = s.reindex(range(2013, 2018), fill_value=0).mean()
        b = s.reindex(range(2008, 2013), fill_value=0).mean()
        return round(float(a / b), 2) if b else None

    out = {
        "total_frp": {"splice": step(series["frp_raw"]), "harmonised": step(series["frp_harm"]), "modis_only": step(series["frp_modis"])},
        "high_cell_days": {"splice": step(series["hi_raw"]), "harmonised": step(series["hi_harm"]), "modis_only": step(series["hi_modis"])},
    }
    return out if out["total_frp"]["harmonised"] is not None else None


def summary() -> dict | None:
    """What the dashboard shows about the intensity calibration."""
    cal = calibration()
    if not cal:
        return None
    v = cal["validation"]
    return {
        "train_years": cal["train_years"],
        "test_years": cal["test_years"],
        "high_mw_viirs": cal["high_cell_day_mw_viirs"],
        "high_mw_modis": cal["high_cell_day_mw_modis"],
        "ratio_italy": cal["total_frp_ratio_italy"],
        "error_total_frp": v["total_frp_yearly_italy_error"],
        "error_high_cell_days": v["high_cell_days_yearly_italy_error"],
        "italy_step": cal["step_test_2013_17_vs_2008_12"],
    }
