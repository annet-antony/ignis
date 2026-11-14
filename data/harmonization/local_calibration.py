"""IGNIS local calibration: does an area-specific factor improve small-area conversion?

The v3.1 model is calibrated per region. A small area inside a region gets the
region's MODIS -> VIIRS conversion. Fires differ inside a region (fire size,
land cover, cloud), so the area's VIIRS/MODIS ratio can differ from its region's.

Local factor, measured on the overlap years (Feb 2012 - 2025):

    f = (V_area + n0) / (E_area + n0),   E_area = sum over regions of M_area,r * V_r / M_r

V = VIIRS fire cell-days (S-NPP, NOAA-20 x 0.953 on S-NPP gap days), M = MODIS
fire cell-days (Aqua + Terra, per satellite), r = region. n0 (in VIIRS cell-days)
pulls f toward 1 when the area has few fires.

Test: leave-one-year-out over 2013-2025 on square test areas of 0.25 and 0.5
degrees across Italy. For each held-out year, f and the regional ratios are
computed from the other years only; the area's VIIRS cell-days for the held-out
year are predicted from its MODIS cell-days and compared with the real count.

Run from the repository root:  backend/.venv/Scripts/python.exe data/harmonization/local_calibration.py
Writes data/harmonization/local_calibration.json (the chosen n0 and the results).
"""

import json
import os
import sys

import numpy as np
import pandas as pd

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "backend"))
from app.data import MODIS, VIIRS, FireStore  # noqa: E402
from app.harmonised import JOIN, N20_FACTOR, region_of, set_snpp_days  # noqa: E402
from app import harmonised  # noqa: E402

OUT = os.path.join(os.path.dirname(__file__), "local_calibration.json")
YEARS = list(range(2013, 2026))
N0_GRID = [0, 10, 30, 100, 300]
MIN_MODIS_PER_YEAR = 5  # skip test areas with almost no fires

store = FireStore.load()
d = store.detections
set_snpp_days(d)
d = d[(d["date"] >= JOIN) & (d["date"].dt.year <= 2025)].copy()
d["year"] = d["date"].dt.year
d["region"] = region_of(d["lon"].to_numpy(), d["lat"].to_numpy())

# Cell-days per (cell, year): MODIS per satellite; VIIRS on the S-NPP scale.
m = d[d["sensor"] == MODIS].drop_duplicates(["sat", "ci", "cj", "date"])
m = m.groupby(["ci", "cj", "region", "year"]).size().rename("M")
v = d[d["sensor"] == VIIRS]
snpp = v[v["sat"].astype(str).str.upper().isin(harmonised.SNPP)].drop_duplicates(["ci", "cj", "date"])
gap = v[~v["date"].isin(harmonised._snpp_days) & v["sat"].astype(str).str.upper().isin(harmonised.NOAA20)].drop_duplicates(["ci", "cj", "date"])
vv = pd.concat([snpp.assign(w=1.0), gap.assign(w=N20_FACTOR)]).groupby(["ci", "cj", "region", "year"])["w"].sum().rename("V")
cells = pd.concat([m, vv], axis=1).fillna(0).reset_index()

reg_year = cells.groupby(["region", "year"])[["M", "V"]].sum()


def run(size_deg: float) -> dict:
    step = int(round(size_deg / 0.05))
    c = cells.assign(bi=cells["ci"] // step, bj=cells["cj"] // step)
    area_reg_year = c.groupby(["bi", "bj", "region", "year"])[["M", "V"]].sum()
    res = {n0: [] for n0 in ["region"] + N0_GRID}
    n_areas = 0
    for (bi, bj), a in area_reg_year.groupby(level=[0, 1]):
        a = a.droplevel([0, 1])
        if a["M"].sum() / len(YEARS) < MIN_MODIS_PER_YEAR:
            continue
        n_areas += 1
        for y in YEARS:
            test = a.xs(y, level="year") if y in a.index.get_level_values("year") else None
            if test is None:
                continue
            train = a[a.index.get_level_values("year") != y].groupby(level="region").sum()
            rtrain = reg_year[reg_year.index.get_level_values("year") != y].groupby(level="region").sum()
            ratio = (rtrain["V"] / rtrain["M"]).replace([np.inf], np.nan)
            e_train = float((train["M"] * ratio.reindex(train.index)).sum())
            v_train = float(train["V"].sum())
            base = float((test["M"] * ratio.reindex(test.index)).sum())
            actual = float(test["V"].sum())
            res["region"].append((base, actual))
            for n0 in N0_GRID:
                f = (v_train + n0) / (e_train + n0) if e_train + n0 > 0 else 1.0
                res[n0].append((base * f, actual))
    out = {"areas": n_areas, "area_km2": round((size_deg * 111) * (size_deg * 85)), "yearly_error": {}}
    for k, rows in res.items():
        p = np.array(rows)
        out["yearly_error"][str(k)] = round(float(np.abs(p[:, 0] - p[:, 1]).sum() / p[:, 1].sum()), 3)
    return out


results = {f"{s}deg": run(s) for s in (0.25, 0.5)}
# One n0 for every area size: the lowest mean error over both sizes.
best = min(N0_GRID, key=lambda n: np.mean([r["yearly_error"][str(n)] for r in results.values()]))
summary = {
    "method": "area factor f = (V + n0) / (E + n0) on Feb 2012-2025, applied on top of the region's conversion",
    "n0": best,
    "test": "leave-one-year-out 2013-2025, square test areas with >= 5 MODIS cell-days a year; error = sum|pred - actual| / sum actual (yearly)",
    "results": results,
}
with open(OUT, "w", encoding="utf-8") as f:
    json.dump(summary, f, indent=1)
print(json.dumps(summary, indent=1))
