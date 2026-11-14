from __future__ import annotations

import logging
import math
import os
import secrets
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta, timezone
from typing import Literal

import numpy as np
import pandas as pd
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, model_validator

from .areas import AREAS, DEFAULT_AREA
from .data import GRID_DEG, MODIS, VIIRS, FireStore
from .geo import Area
from .analytics import comparison, side_analytics
from .wind import MAX_DAYS as MAX_WIND_DAYS, WindError, wind_grid
from . import firetype, harmonised, landcover, live, risk

logging.basicConfig(level=logging.INFO)

store: FireStore | None = None
land_cells: set[tuple[int, int]] = set()


@asynccontextmanager
async def lifespan(_: FastAPI):
    global store
    store = FireStore.load()
    harmonised.set_snpp_days(store.detections)
    landcover.ensure_population()  # one-time background download
    # Where Italy has burned before (0.1 degree cells, plus neighbours): live
    # detections outside it (North Africa, the sea) are dropped.
    ci = np.floor(store.cell_days["lat"].to_numpy() / 0.1).astype(int)
    cj = np.floor(store.cell_days["lon"].to_numpy() / 0.1).astype(int)
    known = set(zip(ci.tolist(), cj.tolist()))
    land_cells.update((a + da, b + db) for a, b in known for da in (-1, 0, 1) for db in (-1, 0, 1))
    yield


app = FastAPI(title="astroBoo API", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# --- Auth -------------------------------------------------------------------
# Role-based sign-in without passwords for now. Tokens live in memory, so a
# backend restart signs everyone out.

Role = Literal["scientist", "farmer", "land_manager", "fire_responder"]
ROLE_NAMES = {
    "scientist": "Scientist",
    "farmer": "Farmer",
    "land_manager": "Land manager",
    "fire_responder": "Fire responder",
}
sessions: dict[str, str] = {}


class LoginRequest(BaseModel):
    role: Role


@app.post("/api/auth/login")
def login(body: LoginRequest):
    token = secrets.token_urlsafe(24)
    sessions[token] = body.role
    return {"token": token, "role": body.role, "name": ROLE_NAMES[body.role]}


def current_role(authorization: str = Header(default="")) -> str:
    token = authorization.removeprefix("Bearer ").strip()
    role = sessions.get(token)
    if not role:
        raise HTTPException(status_code=401, detail="Not signed in")
    return role


@app.get("/api/auth/me")
def me(role: str = Depends(current_role)):
    return {"role": role, "name": ROLE_NAMES[role]}


@app.post("/api/auth/logout")
def logout(authorization: str = Header(default="")):
    sessions.pop(authorization.removeprefix("Bearer ").strip(), None)
    return {"ok": True}


# --- Data -------------------------------------------------------------------


@app.get("/api/health")
def health():
    return {"ok": store is not None}


@app.get("/api/public/summary")
def public_summary():
    """Headline dataset numbers for the landing page (no sign-in needed)."""
    cd = store.cell_days
    start, end = cd["date"].min(), cd["date"].max()
    # A grid cell is GRID_DEG tall (~111 km per degree) but narrower east-west
    # (scaled by cos(latitude)), so report the average side at the data's mid-latitude.
    mid_lat = math.radians(cd["lat"].mean())
    grid_km = GRID_DEG * 111 * (1 + math.cos(mid_lat)) / 2
    return {
        "start": start.date().isoformat(),
        "end": end.date().isoformat(),
        "years": round((end - start).days / 365.25),
        "raw_detections": sum(store.raw_counts.values()),
        "harmonized_detections": len(store.detections),
        "cell_days": len(cd),
        "cells": int(cd.groupby(["ci", "cj"]).ngroups),
        "grid_km": round(grid_km),
    }


@app.get("/api/meta")
def meta(_: str = Depends(current_role)):
    cd = store.cell_days
    return {
        "start": cd["date"].min().date().isoformat(),
        "end": cd["date"].max().date().isoformat(),
        "grid_deg": GRID_DEG,
        "raw_detections": store.raw_counts,
        "harmonized_detections": len(store.detections),
        "cell_days": len(cd),
        "areas": AREAS,
        "default_area": DEFAULT_AREA,
        "viirs_start": _viirs_start().isoformat(),
        "fire_types": firetype.TYPES,
        "fire_type_rules": firetype.RULES,
        "fire_type_summary": store.fire_types,
    }




class AreaQuery(BaseModel):
    area: Area
    start: date
    end: date

    @model_validator(mode="after")
    def _check(self):
        if self.start > self.end:
            raise ValueError("start must be on or before end")
        return self


MAX_POINTS = 150_000


def _summarize(sel: pd.DataFrame, start: date, end: date):
    """Per-day counts and headline totals for detections between start and end."""
    n_days = (end - start).days + 1
    day_idx = (sel["date"] - pd.Timestamp(start)).dt.days.to_numpy()
    daily = np.bincount(day_idx, minlength=n_days).tolist() if len(sel) else [0] * n_days
    summary = {
        "detections": len(sel),
        "fire_days": int(np.count_nonzero(daily)),
        "cell_days": int(sel.groupby(["ci", "cj", "date"]).ngroups) if len(sel) else 0,
        "max_frp": round(float(sel["frp"].max()), 1) if len(sel) else 0,
        "modis": int((sel["sensor"] == MODIS).sum()),
        "viirs": int((sel["sensor"] == VIIRS).sum()),
    }
    if len(sel):
        peak = int(np.argmax(daily))
        summary["peak_day"] = {"date": (start + timedelta(days=peak)).isoformat(), "detections": daily[peak]}
    return n_days, daily, summary


@app.post("/api/detections")
def detections(q: AreaQuery, _: str = Depends(current_role)):
    """Harmonized detections inside an area, with times, for the animated map.

    Times are minutes since `t0` (start date, 00:00 UTC), sorted ascending, so
    the client can slice "everything up to the slider" with a binary search.
    Columns are parallel arrays to keep the payload small.
    """
    sel = store.detections_in(q.area.contains, q.start.isoformat(), q.end.isoformat())
    truncated = len(sel) > MAX_POINTS
    if truncated:  # keep the strongest fires; they matter most on the map
        sel = sel.nlargest(MAX_POINTS, "frp")
    sel = sel.sort_values("time")

    t0 = pd.Timestamp(q.start)
    n_days, daily, summary = _summarize(sel, q.start, q.end)

    return {
        "t0": t0.isoformat(),
        "n_days": n_days,
        "bounds": q.area.bounds,
        "truncated": truncated,
        "summary": summary,
        "daily": daily,
        "cols": {
            "lon": sel["lon"].round(4).tolist(),
            "lat": sel["lat"].round(4).tolist(),
            "t": ((sel["time"] - t0).dt.total_seconds() // 60).astype(int).tolist(),
            "frp": sel["frp"].round(1).tolist(),
            "conf": (sel["conf"] == "high").astype(int).add(1).tolist(),  # 1 nominal, 2 high
            "sensor": sel["sensor"].tolist(),
            "ftype": sel["ftype"].tolist(),  # see /api/meta fire_types
        },
    }


class Side(BaseModel):
    """One side of an analytics selection: an area (None = whole dataset) and
    an optional period (None = all available history)."""

    area: Area | None = None
    start: date | None = None
    end: date | None = None

    @model_validator(mode="after")
    def _check(self):
        if (self.start is None) != (self.end is None):
            raise ValueError("give both start and end, or neither")
        if self.start and self.start > self.end:
            raise ValueError("start must be on or before end")
        return self


class AnalyticsQuery(BaseModel):
    a: Side
    b: Side | None = None
    # "harmonized": MODIS + VIIRS on the shared 5 km grid (2001-2026).
    # "viirs": VIIRS detections only, from the sensor's start in 2012.
    dataset: Literal["harmonized", "viirs"] = "harmonized"


def _viirs_start() -> date:
    det = store.detections
    return det.loc[det["sensor"] == VIIRS, "date"].min().date()


@app.post("/api/analytics")
def analytics(q: AnalyticsQuery, _: str = Depends(current_role)):
    """Dashboard modules for one side, or two sides plus a fair comparison."""
    cd = store.cell_days
    data_start, data_end = cd["date"].min().date(), cd["date"].max().date()
    viirs_only = q.dataset == "viirs"
    trimmed = []
    if viirs_only:
        data_start = _viirs_start()
        for name, side in (("A", q.a), ("B", q.b)):
            if side and side.start:
                if side.end < data_start:
                    raise HTTPException(400, f"VIIRS data starts on {data_start.isoformat()}; side {name}'s dates are earlier. Pick later dates or use harmonized data.")
                if side.start < data_start:
                    side.start = data_start
                    trimmed.append(name)

    def one(side: Side):
        inside = side.area.contains if side.area else (lambda lon, lat: np.ones(len(lon), dtype=bool))
        all_det = store.detections_in(inside, data_start.isoformat(), data_end.isoformat())
        harm = harm_summary = None
        if viirs_only:
            all_det = all_det[all_det["sensor"] == VIIRS]
        else:
            # Model v3: VIIRS from Feb 2012, MODIS converted to the VIIRS scale before.
            harm = harmonised.monthly(all_det, side.area is None, pd.Timestamp(data_end))
            harm_summary = harmonised.summary(all_det, harm, side.area is None)
            all_det = harmonised.join_rule(all_det)
        out = side_analytics(all_det, side.area, side.start, side.end, data_start, data_end, harm, harm_summary)
        if viirs_only:
            out["sensors"]["sensor_era"] = "VIIRS only"
        return out

    a = one(q.a)
    out = {
        "data_start": data_start.isoformat(),
        "data_end": data_end.isoformat(),
        "dataset": {
            "id": q.dataset,
            "label": "VIIRS only (2012 onwards)" if viirs_only else "Harmonised MODIS + VIIRS (model v3.1)",
            "start": data_start.isoformat(),
            "end": data_end.isoformat(),
            "trimmed": trimmed,
        },
        "a": a,
    }
    if q.b:
        b = one(q.b)
        out["b"] = b
        out["comparison"] = comparison(a, b)
    return out


@app.post("/api/wind")
def wind(q: AreaQuery, _: str = Depends(current_role)):
    """Daily wind (max speed, dominant direction) on a grid over the area."""
    if (q.end - q.start).days + 1 > MAX_WIND_DAYS:
        raise HTTPException(400, f"Wind is limited to {MAX_WIND_DAYS} days; pick a shorter range")
    try:
        return wind_grid(q.area.bounds, q.start.isoformat(), q.end.isoformat())
    except WindError as exc:
        raise HTTPException(502, str(exc)) from exc


# --- Fire responder: risk forecast, what-if and exposure -----------------------------


class RiskQuery(BaseModel):
    area: Area


class ScenarioIn(BaseModel):
    temp: float = Field(0, ge=-10, le=12)
    rh: float = Field(0, ge=-50, le=50)
    wind: float = Field(1, ge=0.2, le=3)
    dry: bool = False
    rain: list[float] = Field(default_factory=lambda: [0.0] * risk.HORIZON, max_length=risk.HORIZON)
    ignitions: float = Field(1, ge=0.2, le=3)


class SimulateQuery(RiskQuery):
    scenario: ScenarioIn


@app.post("/api/risk")
def fire_risk(q: RiskQuery, _: str = Depends(current_role)):
    """Seven-day fire-risk outlook for an area, with the model's skill and the inputs."""
    try:
        return risk.risk_report(risk.get_context(q.area, store))
    except risk.RiskError as exc:
        raise HTTPException(502, str(exc)) from exc


@app.post("/api/risk/simulate")
def fire_risk_simulate(q: SimulateQuery, _: str = Depends(current_role)):
    """The same outlook under a what-if scenario (weather changes, rain, ignition pressure)."""
    try:
        ctx = risk.get_context(q.area, store)
        return risk.forecast(ctx, risk.Scenario(**q.scenario.model_dump()))
    except risk.RiskError as exc:
        raise HTTPException(502, str(exc)) from exc


@app.post("/api/land")
def land(q: RiskQuery, _: str = Depends(current_role)):
    """AI land cover (trees, vegetation, buildings) and population exposure for an area."""
    try:
        return landcover.land_report(q.area)
    except landcover.LandError as exc:
        raise HTTPException(502, str(exc)) from exc


class LiveQuery(BaseModel):
    area: Area | None = None


@app.post("/api/live/fires")
def live_fires(q: LiveQuery, _: str = Depends(current_role)):
    """NASA FIRMS near-real-time detections (last 48 h) in the area, grouped into incidents."""
    in_italy = lambda lon, lat: (math.floor(lat / 0.1), math.floor(lon / 0.1)) in land_cells  # noqa: E731
    out = live.live_fires(q.area, in_italy)
    return out


class SpreadQuery(BaseModel):
    ignitions: list[tuple[float, float]] = Field(min_length=1, max_length=400)  # [lon, lat]
    start: datetime | None = None  # when the fire was seen; defaults to now
    hours_ahead: int = Field(6, ge=1, le=12)
    wind_speed: float | None = Field(None, ge=0, le=150)  # km/h, overrides the forecast
    wind_dir: float | None = Field(None, ge=0, le=360)  # degrees the wind blows from
    dryness: float = Field(0, ge=-6, le=6)  # fuel moisture change, percentage points drier


@app.post("/api/live/spread")
def live_spread(q: SpreadQuery, _: str = Depends(current_role)):
    """Where a fire could spread over the next hours, and what it threatens."""
    now = datetime.now(timezone.utc)
    start = (q.start or now).astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)
    start = min(start, now.replace(minute=0, second=0, microsecond=0))
    since = max(0, math.ceil((now - start).total_seconds() / 3600))
    stale = since > 12
    if stale:  # an old detection: treat it as the fire's position now
        start, since = now.replace(minute=0, second=0, microsecond=0), 0
    hours = min(24, since + q.hours_ahead)
    wind = {"speed": q.wind_speed, "dir": q.wind_dir} if q.wind_speed is not None or q.wind_dir is not None else None
    try:
        out = live.simulate_spread(q.ignitions, start, hours, wind, q.dryness)
    except live.LiveError as exc:
        raise HTTPException(502, str(exc)) from exc
    out["now_h"] = round((now - start).total_seconds() / 3600, 2)
    out["stale"] = stale
    return out
