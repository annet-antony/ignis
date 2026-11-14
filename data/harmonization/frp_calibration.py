"""IGNIS intensity harmonisation: MODIS fire radiative power (FRP) on the VIIRS scale.

Fire radiative power is measured per pixel, so a MODIS pixel (~1 km) and a VIIRS
pixel (375 m) report different values for the same fire. This calibrates the two
the same way the fire-count harmonisation does, on the years both flew:

1. Total FRP: per region, VIIRS yearly total FRP / MODIS yearly total FRP.
   Fitted on Feb 2012 - 2018, tested on 2019 - 2025 (held out).
2. High-intensity fire cell-days (one 5 km cell on one day): a cell-day whose
   summed VIIRS FRP is >= 100 MW. The MODIS threshold is chosen so MODIS gives
   the same count as VIIRS over the training years (quantile matching), then
   tested on the held-out years.
3. Step test across the 2012 sensor switch (2013-2017 vs 2008-2012, as in the dossier): straight
   splice vs harmonised vs MODIS only (one sensor, no switch).

Run from the repository root:  backend/.venv/Scripts/python.exe data/harmonization/frp_calibration.py
Writes data/harmonization/frp_calibration.json, which the backend reads.
"""

import json
import os
import sys

import numpy as np
import pandas as pd

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "backend"))
from app.data import MODIS, VIIRS, FireStore  # noqa: E402
from app.harmonised import JOIN, region_of  # noqa: E402

OUT = os.path.join(os.path.dirname(__file__), "frp_calibration.json")
TRAIN = (2012, 2018)  # 2012 from Feb (JOIN)
TEST = (2019, 2025)
HIGH_MW = 100.0  # high-intensity fire cell-day on the VIIRS scale
REGIONS = ["North", "Centre", "South", "Sardinia", "Sicily"]

d = FireStore.load().detections
d = d[(d["date"] >= JOIN) | (d["sensor"] == MODIS)].copy()
d["region"] = region_of(d["lon"].to_numpy(), d["lat"].to_numpy())
d["year"] = d["date"].dt.year
overlap = d[(d["date"] >= JOIN) & (d["year"] <= TEST[1])]

# --- 1. Total FRP per region-year -------------------------------------------------
tot = overlap.groupby(["region", "year", "sensor"])["frp"].sum().unstack("sensor").fillna(0)
tot.columns = ["modis" if c == MODIS else "viirs" for c in tot.columns]
train = tot[(tot.index.get_level_values("year") <= TRAIN[1])]
test = tot[(tot.index.get_level_values("year") >= TEST[0])]
ratio = {}
for r in REGIONS:
    tr = train.loc[r]
    k = float(tr["viirs"].sum() / tr["modis"].sum())
    yearly = (tot.loc[r]["viirs"] / tot.loc[r]["modis"]).replace([np.inf], np.nan).dropna()
    ratio[r] = {"k": round(k, 3), "p10": round(float(yearly.quantile(0.1)), 3), "p90": round(float(yearly.quantile(0.9)), 3)}

pred = test.apply(lambda row: row["modis"] * ratio[row.name[0]]["k"], axis=1)
err_ry = (pred - test["viirs"]).abs() / test["viirs"]
it_obs = test.groupby("year")["viirs"].sum()
it_pred = pred.groupby("year").sum()
err_it = ((it_pred - it_obs).abs() / it_obs)

# --- 2. High-intensity fire cell-days --------------------------------------------
cd = d.groupby(["sensor", "ci", "cj", "date"])["frp"].sum().reset_index()
cd["year"] = cd["date"].dt.year
cd_ov = cd[(cd["date"] >= JOIN) & (cd["year"] <= TEST[1])]
cd_tr = cd_ov[cd_ov["year"] <= TRAIN[1]]
n_high_v = int(((cd_tr["sensor"] == VIIRS) & (cd_tr["frp"] >= HIGH_MW)).sum())
m_tr = np.sort(cd_tr.loc[cd_tr["sensor"] == MODIS, "frp"].to_numpy())[::-1]
t_modis = float(m_tr[n_high_v - 1]) if n_high_v <= len(m_tr) else float(m_tr[-1])
cd_te = cd_ov[cd_ov["year"] >= TEST[0]]
hv = cd_te[(cd_te["sensor"] == VIIRS) & (cd_te["frp"] >= HIGH_MW)].groupby("year").size()
hm = cd_te[(cd_te["sensor"] == MODIS) & (cd_te["frp"] >= t_modis)].groupby("year").size()
err_hi = ((hm - hv).abs() / hv)

# --- 3. Step test across the switch (Italy) --------------------------------------
yr_m = d[d["sensor"] == MODIS].groupby("year")["frp"].sum()
k_it = float(train["viirs"].sum() / train["modis"].sum())
pre = d[(d["sensor"] == MODIS) & (d["date"] < JOIN)]
post = d[(d["sensor"] == VIIRS) & (d["date"] >= JOIN)]
pre_h = pre.assign(f=pre["frp"] * pre["region"].map({r: ratio[r]["k"] for r in REGIONS})).groupby("year")["f"].sum()
raw = pd.concat([pre.groupby("year")["frp"].sum(), post.groupby("year")["frp"].sum()]).groupby(level=0).sum()
harm = pd.concat([pre_h, post.groupby("year")["frp"].sum()]).groupby(level=0).sum()


def step(s):
    a = s.reindex(range(2013, 2018)).mean()
    b = s.reindex(range(2008, 2013)).mean()
    return round(float(a / b), 2)


hi_v = cd[(cd["sensor"] == VIIRS) & (cd["date"] >= JOIN) & (cd["frp"] >= HIGH_MW)].groupby("year").size()
hi_m = cd[(cd["sensor"] == MODIS) & (cd["frp"] >= t_modis)].groupby("year").size()
hi_m_pre = cd[(cd["sensor"] == MODIS) & (cd["date"] < JOIN) & (cd["frp"] >= t_modis)].groupby("year").size()
hi_raw = cd[(cd["sensor"] == MODIS) & (cd["date"] < JOIN) & (cd["frp"] >= HIGH_MW)].groupby("year").size()
hi_harm = pd.concat([hi_m_pre, hi_v]).groupby(level=0).sum()
hi_splice = pd.concat([hi_raw, hi_v]).groupby(level=0).sum()

out = {
    "method": "IGNIS intensity harmonisation: per-region VIIRS/MODIS total-FRP ratio and a quantile-matched MODIS threshold for high-intensity fire cell-days",
    "train_years": f"Feb {TRAIN[0]}-{TRAIN[1]}",
    "test_years": f"{TEST[0]}-{TEST[1]}",
    "total_frp_ratio": ratio,
    "total_frp_ratio_italy": round(k_it, 3),
    "high_cell_day_mw_viirs": HIGH_MW,
    "high_cell_day_mw_modis": round(t_modis, 1),
    "validation": {
        "total_frp_yearly_italy_error": round(float(err_it.mean()), 3),
        "total_frp_region_year_median_error": round(float(err_ry.median()), 3),
        "high_cell_days_yearly_italy_error": round(float(err_hi.mean()), 3),
    },
    "step_test_2013_17_vs_2008_12": {
        "total_frp": {"splice": step(raw), "harmonised": step(harm), "modis_only": step(yr_m)},
        "high_cell_days": {"splice": step(hi_splice), "harmonised": step(hi_harm), "modis_only": step(hi_m)},
    },
}
with open(OUT, "w", encoding="utf-8") as f:
    json.dump(out, f, indent=1)
print(json.dumps(out, indent=1))
