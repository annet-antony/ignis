"""
IGNIS harmonisation v3: MODIS -> VIIRS-equivalent fire cell-days (guarded blend).

    from harmonize_v3 import convert_month
    convert_month("South", 2007, 7, parts=[30, 55, 80, 41], weather=dict(T2M=26.1, RH2M=55.0, WS2M=2.4, GWETTOP=0.35))

parts   = Aqua+Terra fire cell-days in days 1-7, 8-14, 15-21, 22-end of the month (0.05 degree cells,
          confidence nominal+high, vegetation fires). Their sum is the monthly MODIS count.
weather = NASA POWER monthly regional means (T2M degC, RH2M %, WS2M m/s, GWETTOP 0-1).
Returns a dict: harmonised value, the two parts, the weight given to the boosted model, and an 80% range.

Rule for a full series: use real VIIRS counts from 2012-02; use this conversion before that.
Only the five calibrated regions are valid (Centre, North, Sardinia, Sicily, South).
Needs scikit-learn (same major version as in harmonization_model_v3.json), numpy, scipy, joblib.
"""
import json, math, os
import numpy as np, joblib
from scipy.stats import nbinom

_D = os.path.dirname(os.path.abspath(__file__))
_NB = json.load(open(os.path.join(_D, "harmonization_nb_v31.json")))
_M = json.load(open(os.path.join(_D, "harmonization_model_v3.json")))
_G = joblib.load(os.path.join(_D, "gbm_quarter_month.joblib"))
_C, _S = _NB["coefficients_by_region"], _NB["season_of_month"]


def nb_part(region, month, modis_cell_days):
    c = _C[region]
    return math.exp(c["const"] + c.get("season_" + _S[str(int(month))], 0.0) + c["lx"] * math.log1p(modis_cell_days))


def gbm_part(region, month, parts, weather):
    reg = _M["region_codes"][region]
    rows = [[reg, month, math.log1p(p), math.sin(2 * math.pi * month / 12), math.cos(2 * math.pi * month / 12),
             weather["T2M"], weather["RH2M"], weather["WS2M"], weather["GWETTOP"]] for p in parts]
    return float(_G.predict(np.array(rows, dtype=float)).sum())


def convert_month(region, year, month, parts, weather):
    if region not in _C:
        raise ValueError(f"No calibration for region {region!r}")
    x = float(sum(parts)); a = nb_part(region, month, x); c = gbm_part(region, month, parts, weather)
    q, m = _M["guard"]["q90"][region], _M["guard"]["max"][region]
    g = 0.5 * min(1.0, max(0.0, (m - x) / (m - q)))
    mu = (1 - g) * a + g * c
    n = 1 / _M["dispersion_for_predictive_interval"][region]; p = n / (n + max(mu, 1e-6))
    return dict(harmonised=mu, nb_part=a, gbm_part=c, gbm_weight=g, pred_lo80=float(nbinom.ppf(0.1, n, p)), pred_hi80=float(nbinom.ppf(0.9, n, p)))
