"""IGNIS harmonisation v3.1: one fire record on the VIIRS (S-NPP) scale, 2003 to today.

Join rule (see data/harmonization/ and the methods document):
    harmonised = VIIRS fire cell-days         from 1 Feb 2012 (observed)
               = MODIS converted to VIIRS     before that (model v3.1, guarded
                 blend of a per-region negative binomial and a boosted model)

The model output is precomputed per region-month in ignis_harmonised_v31.json
(5 regions + Italy, 2003 to Nov 2026, with 80% prediction bands that include
model error). Observed VIIRS is on the Suomi-NPP scale: NOAA-20 counts x 0.953
stand in on days S-NPP has no data (outages, and since its end in Oct 2026). Here it is applied
to any area the user picks:

* All of Italy: the file's Italy series is used as is.
* Any other area: for each month before Feb 2012 the area's own MODIS cell-days
  (Aqua + Terra, counted per satellite, as the model was trained) are scaled
  by its region's conversion ratio for that month (harmonised / MODIS), region
  by region. The coefficients are calibrated per region, not for small areas,
  so these values are flagged lower reliability.
* From Feb 2012: the area's VIIRS fire cell-days, counted directly.

Regions are the method's fixed boxes: Sardinia, Sicily, then North (lat >= 43.8),
Centre (lat >= 41.8) and South, exactly as in the technical dossier (v3.1).
"""

from __future__ import annotations

import json
import logging
import os
from functools import lru_cache

import numpy as np
import pandas as pd

from .data import GRID_DEG, MODIS, VIIRS

log = logging.getLogger(__name__)

PATH = os.path.join(os.path.dirname(__file__), "..", "..", "data", "harmonization", "ignis_harmonised_v31.json")
LOCAL_PATH = os.path.join(os.path.dirname(__file__), "..", "..", "data", "harmonization", "local_calibration.json")
LOCAL_END = pd.Timestamp("2025-12-31")  # overlap years used for the local factor (as in the calibration)
JOIN = pd.Timestamp("2012-02-01")
FIRST_YEAR = 2003  # 2000-2002 are Terra only and outside the model
REGIONS = ["Centre", "North", "Sardinia", "Sicily", "South"]


def region_of(lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
    r = np.where(lat >= 43.8, "North", np.where(lat >= 41.8, "Centre", "South")).astype(object)
    # The dossier's boxes (v3.1): Sardinia lat 38.85-41.35, lon 8.1-9.85; Sicily lat 36.5-38.3, lon 12.3-15.6.
    r[(lon >= 8.1) & (lon <= 9.85) & (lat >= 38.85) & (lat <= 41.35)] = "Sardinia"
    r[(lon >= 12.3) & (lon <= 15.6) & (lat >= 36.5) & (lat <= 38.3)] = "Sicily"
    return r


@lru_cache(maxsize=1)
def model() -> dict:
    with open(PATH, encoding="utf-8") as f:
        raw = json.load(f)
    m = pd.DataFrame(raw["monthly"])
    conv = m[m["source"] == "converted from MODIS"].copy()
    modis = conv["modis_cell_days"].replace(0, np.nan)
    conv["k"] = conv["harmonised"] / modis
    conv["k_lo"] = conv["pred_lo80"] / modis  # prediction band: includes model error
    conv["k_hi"] = conv["pred_hi80"] / modis
    # Months a region had no MODIS fires: the typical ratio for that region and calendar month.
    for col in ("k", "k_lo", "k_hi"):
        typical = conv.groupby(["region", "month"])[col].transform("median")
        conv[col] = conv[col].fillna(typical)
    ratios = conv.set_index(["region", "year", "month"])[["k", "k_lo", "k_hi"]]
    # Months a region had no MODIS fires still get a small model value (fires MODIS
    # could not see); an area receives its share of it, by its share of the region's MODIS fires.
    zero = conv[conv["modis_cell_days"] == 0].set_index(["region", "year", "month"])[["harmonised", "pred_lo80", "pred_hi80"]]
    region_modis = conv.groupby("region")["modis_cell_days"].sum()
    italy = pd.DataFrame(raw["italy_monthly"]).set_index(["year", "month"])
    annual = pd.DataFrame(raw["annual"])
    log.info("Harmonisation v3.1 loaded: %d converted region-months", len(conv))
    return {"meta": raw["meta"], "ratios": ratios, "zero": zero, "region_modis": region_modis, "italy": italy, "annual": annual}


SNPP = {"N", "SNPP", "NPP", "SUOMI NPP", "S-NPP"}
NOAA20 = {"1", "N20", "NOAA-20", "NOAA20", "J1", "NOAA 20"}
N20_FACTOR = 0.953  # NOAA-20 to S-NPP scale (v3.1)
_snpp_days: set = set()


def set_snpp_days(det: pd.DataFrame) -> None:
    """At startup: days with any Suomi-NPP data in the whole record (not just the
    selected area). On every other day NOAA-20 counts stand in, x 0.953."""
    global _snpp_days
    v = det[det["sensor"] == VIIRS]
    sat = v["sat"].str.upper() if "sat" in v else pd.Series("SNPP", index=v.index)
    _snpp_days = set(v.loc[sat.isin(SNPP), "date"].unique())
    n20 = v[sat.isin(NOAA20) & ~v["date"].isin(_snpp_days)]
    log.info("Harmonisation v3.1: %d S-NPP days; NOAA-20 fills %d other days", len(_snpp_days), n20["date"].nunique())


def _viirs_observed(det: pd.DataFrame, by_region: bool = False) -> pd.Series:
    """VIIRS fire cell-days per (year, month) on the S-NPP scale, from Feb 2012."""
    v = det[(det["sensor"] == VIIRS) & (det["date"] >= JOIN)]
    sat = v["sat"].str.upper() if "sat" in v else pd.Series("SNPP", index=v.index)
    is_snpp = sat.isin(SNPP) | ~sat.isin(NOAA20)  # unknown satellites count as S-NPP
    snpp = v[is_snpp]
    n20 = v[sat.isin(NOAA20) & ~v["date"].isin(_snpp_days)]
    def count(d, w=1.0):
        d = d.drop_duplicates(["ci", "cj", "date"])
        r = region_of(d["lon"].to_numpy(), d["lat"].to_numpy())
        return d.groupby([r, d["date"].dt.year, d["date"].dt.month]).size().astype(float) * w

    per = count(snpp).add(count(n20, N20_FACTOR), fill_value=0)
    per.index = per.index.set_names(["region", "year", "month"])
    if by_region:
        return per
    return per.groupby(level=["year", "month"]).sum()


def yearly_band(series: pd.DataFrame) -> pd.DataFrame:
    """Yearly totals and 80% band; monthly bands combined as independent errors (not simply added)."""
    s = series.assign(dlo=(series["value"] - series["lo"]) ** 2, dhi=(series["hi"] - series["value"]) ** 2)
    y = s.groupby("year").agg(value=("value", "sum"), dlo=("dlo", "sum"), dhi=("dhi", "sum"),
                              splice=("splice", "sum"), modis=("modis", "sum"),
                              conv=("source", lambda x: int((x == "converted").sum())))
    y["lo"] = (y["value"] - np.sqrt(y["dlo"])).clip(lower=0)
    y["hi"] = y["value"] + np.sqrt(y["dhi"])
    return y


def join_rule(det: pd.DataFrame) -> pd.DataFrame:
    """Detections on one scale: MODIS before Feb 2012, VIIRS from Feb 2012."""
    before = det["date"] < JOIN
    return det[(before & (det["sensor"] == MODIS)) | (~before & (det["sensor"] == VIIRS))]


# --- Local calibration (data/harmonization/local_calibration.py) -------------------
# A small area's VIIRS/MODIS ratio can differ from its region's. On the overlap
# years the area's real VIIRS cell-days are compared with what the region's ratio
# predicts from its MODIS cell-days; the factor f = (V + n0) / (E + n0) then
# scales the area's pre-2012 conversion. n0 pulls f toward 1 when there are few fires.

_region_overlap: dict = {}


@lru_cache(maxsize=1)
def local_settings() -> dict | None:
    if not os.path.exists(LOCAL_PATH):
        return None
    with open(LOCAL_PATH, encoding="utf-8") as f:
        return json.load(f)


def _overlap(det: pd.DataFrame) -> pd.DataFrame:
    """MODIS (per satellite) and VIIRS (S-NPP scale) fire cell-days per region, Feb 2012 - 2025."""
    o = det[(det["date"] >= JOIN) & (det["date"] <= LOCAL_END)]
    m = o[o["sensor"] == MODIS].drop_duplicates(["sat", "ci", "cj", "date"])
    mr = pd.Series(region_of(m["lon"].to_numpy(), m["lat"].to_numpy())).value_counts()
    v = o[o["sensor"] == VIIRS]
    sat = v["sat"].astype(str).str.upper()
    snpp = v[sat.isin(SNPP)].drop_duplicates(["ci", "cj", "date"])
    gap = v[sat.isin(NOAA20) & ~v["date"].isin(_snpp_days)].drop_duplicates(["ci", "cj", "date"])
    vr = pd.concat([
        pd.Series(1.0, index=region_of(snpp["lon"].to_numpy(), snpp["lat"].to_numpy())),
        pd.Series(N20_FACTOR, index=region_of(gap["lon"].to_numpy(), gap["lat"].to_numpy())),
    ]).groupby(level=0).sum()
    return pd.DataFrame({"M": mr, "V": vr}).fillna(0)


def set_region_overlap(det: pd.DataFrame) -> None:
    """Region totals on the overlap years; called once at startup (after set_snpp_days)."""
    _region_overlap["table"] = _overlap(det)


def local_factor(det: pd.DataFrame) -> dict | None:
    """The area's local factor, or None when the calibration isn't available."""
    cfg = local_settings()
    reg = _region_overlap.get("table")
    if cfg is None or reg is None:
        return None
    a = _overlap(det)
    ratio = (reg["V"] / reg["M"]).replace([np.inf], np.nan)
    expected = float((a["M"] * ratio.reindex(a.index)).fillna(0).sum())
    observed = float(a["V"].sum())
    n0 = cfg["n0"]
    return {
        "f": round((observed + n0) / (expected + n0), 3),
        "viirs": round(observed),
        "expected": round(expected),
        "n0": n0,
        "results": cfg["results"],
    }


def monthly(det: pd.DataFrame, whole_italy: bool, end: pd.Timestamp) -> pd.DataFrame:
    """Harmonised fire cell-days per month for the detections of one area.

    Columns: year, month, value, lo, hi, source ('converted' | 'observed'),
    modis (Aqua + Terra cell-days, per satellite), splice (raw MODIS + VIIRS cell-days).
    """
    mdl = model()
    months = pd.period_range(pd.Timestamp(FIRST_YEAR, 1, 1), end, freq="M")
    out = pd.DataFrame({"year": months.year, "month": months.month})
    key = pd.MultiIndex.from_arrays([out["year"], out["month"]])
    ym = (det["date"].dt.year, det["date"].dt.month)

    splice = det.drop_duplicates(["ci", "cj", "date"]).groupby([det["date"].dt.year, det["date"].dt.month]).size()
    out["splice"] = splice.reindex(key, fill_value=0).to_numpy()

    md = det[det["sensor"] == MODIS]
    plat = md.drop_duplicates(["ci", "cj", "date", "sat"]) if "sat" in md else md.drop_duplicates(["ci", "cj", "date"])
    plat = pd.DataFrame({
        "region": region_of(plat["lon"].to_numpy(), plat["lat"].to_numpy()),
        "y": plat["date"].dt.year.to_numpy(), "m": plat["date"].dt.month.to_numpy(),
        "before": (plat["date"] < JOIN).to_numpy(),
    })
    out["modis"] = plat.groupby(["y", "m"]).size().reindex(key, fill_value=0).to_numpy()  # all years: MODIS-only check
    counts = plat[plat["before"]].groupby(["region", "y", "m"]).size()

    conv = np.zeros(len(out))
    lo = np.zeros(len(out))
    hi = np.zeros(len(out))
    if whole_italy:
        it = mdl["italy"].reindex(key)
        conv = it["harmonised"].fillna(0).to_numpy()
        lo = it["pred_lo80"].fillna(0).to_numpy()
        hi = it["pred_hi80"].fillna(0).to_numpy()
    elif len(counts):
        c = counts.rename("n").reset_index()
        c.columns = ["region", "year", "month", "n"]
        r = mdl["ratios"].reindex(pd.MultiIndex.from_frame(c[["region", "year", "month"]]))
        c["v"] = c["n"] * r["k"].to_numpy()
        c["lo"] = c["n"] * r["k_lo"].to_numpy()
        c["hi"] = c["n"] * r["k_hi"].to_numpy()
        s = c.groupby(["year", "month"])[["v", "lo", "hi"]].sum().reindex(key, fill_value=0)
        conv, lo, hi = s["v"].to_numpy().copy(), s["lo"].to_numpy().copy(), s["hi"].to_numpy().copy()
        # Zero-MODIS months: the area's share of the model's value for its region.
        share = (c.groupby("region")["n"].sum() / mdl["region_modis"]).clip(upper=1).dropna()
        z = mdl["zero"].reset_index()
        z = z[z["region"].isin(share.index)]
        if len(z):
            w = z["region"].map(share)
            add = pd.DataFrame({"year": z["year"], "month": z["month"], "v": z["harmonised"] * w,
                                "lo": z["pred_lo80"] * w, "hi": z["pred_hi80"] * w}).groupby(["year", "month"]).sum().reindex(key, fill_value=0)
            conv += add["v"].to_numpy()
            lo += add["lo"].to_numpy()
            hi += add["hi"].to_numpy()
        # Local calibration: scale the regional conversion by this area's own factor.
        lf = local_factor(det)
        if lf:
            conv, lo, hi = conv * lf["f"], lo * lf["f"], hi * lf["f"]

    obs = _viirs_observed(det).reindex(key, fill_value=0).to_numpy().astype(float)

    observed = (pd.to_datetime(dict(year=out["year"], month=out["month"], day=1)) >= JOIN).to_numpy()
    out["value"] = np.where(observed, obs, conv)
    out["lo"] = np.where(observed, obs, lo)
    out["hi"] = np.where(observed, obs, hi)
    out["source"] = np.where(observed, "observed", "converted")
    return out


def reliability(whole_italy: bool, region_shares: dict, local: dict | None = None) -> dict:
    """Reliability tiers from the methods document, for this area."""
    if whole_italy:
        return {
            "tier": "Calibrated",
            "yearly": "High",
            "monthly": "Medium (80% band before 2012)",
            "note": "Italy series straight from the model (calibrated on 2012–2025, tested on held-out years: 2.8% yearly, 15.7% monthly error).",
        }
    if local and local["viirs"] >= 100:
        r = local["results"]
        small, mid = r["0.25deg"]["yearly_error"], r["0.5deg"]["yearly_error"]
        return {
            "tier": "Calibrated for this area",
            "yearly": "Medium",
            "monthly": "Low",
            "local_factor": local["f"],
            "note": (
                f"Before 2012 this area uses its region's conversion × a local factor of {local['f']:.2f}, measured on its own "
                f"2012–2025 fires ({local['viirs']:,} VIIRS fire cell-days vs {local['expected']:,} expected from the region). "
                f"On held-out years this cut the yearly error for ~600 km² areas from {small['region'] * 100:.0f}% to "
                f"{small[str(local['n0'])] * 100:.0f}%, and for ~2,400 km² areas from {mid['region'] * 100:.0f}% to {mid[str(local['n0'])] * 100:.0f}%."
            ),
        }
    main = max(region_shares, key=region_shares.get) if region_shares else None
    strong = main in ("South", "Sicily")
    return {
        "tier": "Scaled from region",
        "yearly": "Medium" if strong else "Low",
        "monthly": "Low",
        "note": (
            f"Before 2012 this area uses the {main or 'regional'} calibration scaled to its own MODIS fires; the model is calibrated "
            f"per region, not for small areas. {'Sicily and the South are the best-validated regions.' if strong else 'Sardinia, the Centre and the North are the weakest regions in validation.'} "
            "Use ranks and trends, not exact pre-2012 totals."
        ),
    }


def _sparse(rel: dict, years: pd.DataFrame) -> dict:
    """Too few MODIS fires before 2012 to convert: the small fires MODIS missed cannot be recovered."""
    pre = years.loc[FIRST_YEAR:2011, "modis"]
    per_year = float(pre.mean()) if len(pre) else 0.0
    rel["modis_per_year_before_2012"] = round(per_year, 1)
    if per_year < 20:
        rel.update(
            tier="Too few MODIS fires",
            yearly="Low",
            monthly="Not usable",
            note=f"MODIS saw only ~{per_year:.0f} fire cell-days a year here before 2012, so the pre-2012 values are mostly the "
            "small fires the model has to infer. Compare years from 2012 on (VIIRS observed), or pick a larger area or a region.",
        )
    return rel


def summary(det: pd.DataFrame, series: pd.DataFrame, whole_italy: bool) -> dict:
    """The harmonisation block for the dashboard: yearly lines, the 2012 step test, reliability."""
    md = det[det["sensor"] == MODIS]
    reg = pd.Series(region_of(md["lon"].to_numpy(), md["lat"].to_numpy())).value_counts(normalize=True)
    shares = {k: round(float(v), 3) for k, v in reg.items()}
    years = yearly_band(series)

    def step(col):
        a = years.loc[2008:2012, col].mean() if len(years.loc[2008:2012]) else np.nan  # the dossier's window
        b = years.loc[2013:2017, col].mean() if len(years.loc[2013:2017]) else np.nan
        return round(float(b / a), 2) if a and np.isfinite(a) and a > 0 and np.isfinite(b) else None

    meta = model()["meta"]
    return {
        "model": meta["model"],
        "unit": "fire cell-days (5 km cells), VIIRS-equivalent",
        "join_rule": "VIIRS observed from Feb 2012 (S-NPP scale; NOAA-20 × 0.953 when S-NPP has no data); converted from MODIS (Aqua + Terra) before, with an 80% prediction band",
        "first_year": FIRST_YEAR,
        "whole_italy": whole_italy,
        "regions": shares,
        "reliability": _sparse(reliability(whole_italy, shares, None if whole_italy else local_factor(det)), years),
        "step": {
            "label": "2013–2017 vs 2008–2012, fire cell-days per year",
            "splice": step("splice"),
            "harmonised": step("value"),
            "modis_only": step("modis"),
        },
        "yearly": [
            {"year": int(y), "harmonised": round(float(r.value), 1), "lo": round(float(r.lo), 1), "hi": round(float(r.hi), 1),
             "splice": int(r.splice), "modis": int(r.modis)}
            for y, r in years.iterrows()
        ],
    }


def grid_check() -> None:
    assert abs(GRID_DEG - 0.05) < 1e-9, "the harmonisation model is built on 0.05 degree cells"
