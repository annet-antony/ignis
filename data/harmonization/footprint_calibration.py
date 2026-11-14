"""IGNIS footprint calibration: MODIS fire-pixel footprints on the VIIRS scale, with a
local factor for hexagon-sized areas.

The hexagon comparison estimates burnt footprint from active-fire pixels: VIIRS 375 m
pixels from Feb 2012, the MODIS footprint (3 x 3 VIIRS pixels per detection) before.
MODIS pixels are larger, so its footprint is converted with a ratio measured on the
years both sensors flew:

    region ratio  k_r = sum VIIRS footprint / sum MODIS footprint   (yearly unions, 2013-2025)
    local factor  f   = (V + n0) / (k_r * M + n0)                   (the area's own years)

Test: leave-one-year-out over 2013-2025 on square areas of 0.1 and 0.2 degrees (about the
size of map hexagons): region ratios and local factor from the other years, predict the
held-out year's VIIRS footprint from its MODIS footprint, compare with the real one.

Run from the repository root:  backend/.venv/Scripts/python.exe data/harmonization/footprint_calibration.py
Writes data/harmonization/footprint_calibration.json.
"""

import json
import math
import os
import sys

import numpy as np
import pandas as pd

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "backend"))
from app.data import MODIS, VIIRS, FireStore  # noqa: E402
from app.firetype import INDUSTRIAL  # noqa: E402
from app.harmonised import JOIN, region_of  # noqa: E402

OUT = os.path.join(os.path.dirname(__file__), "footprint_calibration.json")
PIX = 0.375 / 110.57
DLON = PIX / math.cos(math.radians(42))
KM2 = 0.375 * 0.375
YEARS = list(range(2013, 2026))
N0_GRID = [0.0, 1.0, 2.0, 5.0, 10.0, 20.0, 50.0]  # km2
MIN_KM2_PER_YEAR = 0.5  # skip test areas with almost no fire

d = FireStore.load().detections
d = d[(d["date"] >= JOIN) & (d["date"].dt.year <= 2025) & (d["ftype"] != INDUSTRIAL)]
d = d.assign(year=d["date"].dt.year, gx=np.floor(d["lon"] / DLON).astype(np.int64), gy=np.floor(d["lat"] / PIX).astype(np.int64))
v = d[d["sensor"] == VIIRS][["gx", "gy", "year"]]
m = d[d["sensor"] == MODIS][["gx", "gy", "year"]]
m = pd.concat([m.assign(gx=m["gx"] + ox, gy=m["gy"] + oy) for ox in (-1, 0, 1) for oy in (-1, 0, 1)])
pix = pd.concat([v.drop_duplicates().assign(V=1, M=0), m.drop_duplicates().assign(V=0, M=1)])
pix = pix.groupby(["gx", "gy", "year"])[["V", "M"]].max().reset_index()  # one pixel once per sensor and year
lon = (pix["gx"] + 0.5) * DLON
lat = (pix["gy"] + 0.5) * PIX
pix["region"] = region_of(lon.to_numpy(), lat.to_numpy())
pix["lon"], pix["lat"] = lon, lat

reg_year = pix.groupby(["region", "year"])[["V", "M"]].sum() * KM2
reg_all = reg_year.groupby(level=0).sum()
ratio = {r: round(float(reg_all.loc[r, "V"] / reg_all.loc[r, "M"]), 3) for r in reg_all.index}
yr_ratio = (reg_year["V"] / reg_year["M"]).groupby(level=0)
spread = {r: (round(float(g.quantile(0.1)), 3), round(float(g.quantile(0.9)), 3)) for r, g in yr_ratio}


def run(size_deg: float) -> dict:
    b = pix.assign(bi=np.floor(pix["lat"] / size_deg).astype(int), bj=np.floor(pix["lon"] / size_deg).astype(int))
    box = b.groupby(["bi", "bj", "region", "year"])[["V", "M"]].sum() * KM2
    res = {k: [] for k in ["region"] + N0_GRID}
    n_areas = 0
    for _, a in box.groupby(level=[0, 1]):
        a = a.droplevel([0, 1])
        if a["V"].sum() / len(YEARS) < MIN_KM2_PER_YEAR:
            continue
        n_areas += 1
        for y in YEARS:
            if y not in a.index.get_level_values("year"):
                continue
            test = a.xs(y, level="year")
            train = a[a.index.get_level_values("year") != y].groupby(level="region").sum()
            rt = reg_year[reg_year.index.get_level_values("year") != y].groupby(level="region").sum()
            k = (rt["V"] / rt["M"]).replace([np.inf], np.nan)
            e_train = float((train["M"] * k.reindex(train.index)).sum())
            v_train = float(train["V"].sum())
            base = float((test["M"] * k.reindex(test.index)).sum())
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


results = {f"{s}deg": run(s) for s in (0.1, 0.2)}
best = min(N0_GRID, key=lambda n: np.mean([r["yearly_error"][str(n)] for r in results.values()]))
summary = {
    "method": "VIIRS / MODIS fire-pixel footprint ratio per region (yearly unions, 2013-2025) and a local factor f = (V + n0) / (k M + n0)",
    "region_ratio": {r: {"k": ratio[r], "p10": spread[r][0], "p90": spread[r][1]} for r in ratio},
    "n0_km2": best,
    "test": "leave-one-year-out 2013-2025, square areas with >= 0.5 km2 of VIIRS footprint a year; error = sum|pred - actual| / sum actual (yearly)",
    "results": results,
}
with open(OUT, "w", encoding="utf-8") as f:
    json.dump(summary, f, indent=1)
print(json.dumps(summary, indent=1))
