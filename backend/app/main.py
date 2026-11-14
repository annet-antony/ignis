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
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field, model_validator

from .areas import AREAS, DEFAULT_AREA
from .data import GRID_DEG, MODIS, VIIRS, FireStore
from .geo import Area
from .analytics import comparison, side_analytics
from .wind import MAX_DAYS as MAX_WIND_DAYS, WindError, wind_grid
from . import burns, burnscar, climate, farm, firetype, harmonised, hexcompare, landcover, live, risk, updater

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("ignis")

store: FireStore | None = None
land_cells: set[tuple[int, int]] = set()


def _use_store(new: FireStore) -> None:
    """Make `new` the fire record everywhere (startup, and after each NOAA-20 update)."""
    global store
    harmonised.set_snpp_days(new.detections)
    harmonised.set_region_overlap(new.detections)  # local calibration for small areas
    live.set_static_cells(new.static_cells)  # industrial cells: the live feed has no type flag
    # Where Italy has burned before (0.1 degree cells, plus neighbours): live
    # detections outside it (North Africa, the sea) are dropped.
    ci = np.floor(new.cell_days["lat"].to_numpy() / 0.1).astype(int)
    cj = np.floor(new.cell_days["lon"].to_numpy() / 0.1).astype(int)
    known = set(zip(ci.tolist(), cj.tolist()))
    land_cells.update((a + da, b + db) for a, b in known for da in (-1, 0, 1) for db in (-1, 0, 1))
    store = new
    # Results computed from the old record are stale now.
    risk._ctx_cache.clear()
    hexcompare._cache.clear()
    burnscar._cache.clear()


def _reload_store() -> None:
    _use_store(FireStore.load())
    log.info("Fire record reloaded: data to %s", store.cell_days["date"].max().date())


@asynccontextmanager
async def lifespan(_: FastAPI):
    _use_store(FireStore.load())
    landcover.ensure_population()  # one-time background download
    updater.start(_reload_store)  # NOAA-20 every 3 hours
    yield


app = FastAPI(title="Ignis API", lifespan=lifespan)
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
        "live_update": updater.status(),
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
    # One record, as in the harmonised analytics: MODIS before Feb 2012, VIIRS
    # after, so the same fire isn't drawn (and summed into hexagons) twice.
    sel = harmonised.join_rule(store.detections_in(q.area.contains, q.start.isoformat(), q.end.isoformat()))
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


class HotspotCsvQuery(AreaQuery):
    dataset: Literal["harmonized", "viirs"] = "harmonized"


@app.post("/api/hotspots.csv")
def hotspots_csv(q: HotspotCsvQuery, _: str = Depends(current_role)):
    """Every hotspot in the area and dates (no map sampling), as a CSV file."""
    sel = store.detections_in(q.area.contains, q.start.isoformat(), q.end.isoformat())
    if q.dataset == "viirs":
        sel = sel[sel["sensor"] == VIIRS]
    else:
        # Same record as the map and analytics: MODIS before Feb 2012, VIIRS after,
        # so the file matches the hotspot count shown next to the download button.
        sel = harmonised.join_rule(sel)
    sel = sel.sort_values("time")
    types = {t["id"]: t["label"] for t in firetype.TYPES}
    out = pd.DataFrame({
        "date": sel["time"].dt.strftime("%Y-%m-%d"),
        "time_utc": sel["time"].dt.strftime("%H:%M"),
        "latitude": sel["lat"].round(5),
        "longitude": sel["lon"].round(5),
        "frp_mw": sel["frp"].round(1),
        "confidence": sel["conf"],
        "sensor": sel["sensor"].map({MODIS: "MODIS", VIIRS: "VIIRS"}),
        "fire_type": sel["ftype"].map(types) if "ftype" in sel else "",
    })
    name = f"ignis-hotspots-{q.start.isoformat()}-to-{q.end.isoformat()}.csv"
    return Response(
        out.to_csv(index=False),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{name}"', "X-Hotspot-Count": str(len(out))},
    )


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
        full_det = all_det  # before the join rule: MODIS after 2012 is the one-sensor intensity reference
        if viirs_only:
            all_det = all_det[all_det["sensor"] == VIIRS]
        else:
            # Model v3: VIIRS from Feb 2012, MODIS converted to the VIIRS scale before.
            harm = harmonised.monthly(all_det, side.area is None, pd.Timestamp(data_end))
            harm_summary = harmonised.summary(all_det, harm, side.area is None)
            all_det = harmonised.join_rule(all_det)
        out = side_analytics(all_det, side.area, side.start, side.end, data_start, data_end, harm, harm_summary, None if viirs_only else full_det)
        if viirs_only:
            out["sensors"]["sensor_era"] = "VIIRS only"
        return out

    a = one(q.a)
    out = {
        "data_start": data_start.isoformat(),
        "data_end": data_end.isoformat(),
        "dataset": {
            "id": q.dataset,
            "label": "VIIRS only (2012 onwards)" if viirs_only else "Harmonised MODIS + VIIRS",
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


class DriversQuery(BaseModel):
    area: Area | None = None  # None: all of Italy
    start: date | None = None
    end: date | None = None


ITALY_BBOX = {"type": "bbox", "bbox": (6.6, 36.6, 18.6, 47.1)}


@app.post("/api/drivers")
def fire_drivers(q: DriversQuery, _: str = Depends(current_role)):
    """How weather (NASA POWER) drives fire activity in an area: model contributions,
    observed effect of each parameter, and attribution for a chosen period."""
    from .geo import BBoxArea

    area = q.area or BBoxArea(**ITALY_BBOX)
    try:
        return risk.drivers(risk.get_context(area, store), q.start, q.end)
    except risk.RiskError as exc:
        raise HTTPException(502, str(exc)) from exc


@app.post("/api/climate")
def fire_climate(q: DriversQuery, _: str = Depends(current_role)):
    """Fire weather to 2050: CMIP6 climate models run through the area's fire-risk model."""
    from .geo import BBoxArea

    area = q.area or BBoxArea(**ITALY_BBOX)
    try:
        return climate.projection(risk.get_context(area, store))
    except risk.RiskError as exc:
        raise HTTPException(502, str(exc)) from exc


@app.post("/api/burnscar")
def burn_scar(q: RiskQuery, _: str = Depends(current_role)):
    """Post-fire landslide risk: recently burned steep slopes (Copernicus DEM), rain triggers, people below."""
    try:
        return burnscar.report(q.area, store)
    except Exception as exc:  # remote DEM / forecast trouble
        log.exception("burn-scar analysis failed")
        raise HTTPException(502, f"Burn-scar analysis unavailable: {exc}") from exc


class HexCompareQuery(BaseModel):
    # One or two hexagons, each a ring of [lon, lat] vertices.
    cells: list[list[tuple[float, float]]] = Field(min_length=1, max_length=2)
    start: date
    end: date
    quick: bool = False  # local fire data only (instant); the full request adds terrain and land cover


@app.post("/api/hexcompare")
def hex_compare(q: HexCompareQuery, _: str = Depends(current_role)):
    """Profile of one or two map hexagons: fire activity, burnt-area estimate, history, terrain, land cover, weather."""
    for c in q.cells:
        if not 3 <= len(c) <= 24:
            raise HTTPException(422, "Each hexagon needs 3 to 24 vertices")
        xs, ys = zip(*c)
        if max(xs) - min(xs) > 0.6 or max(ys) - min(ys) > 0.6:
            raise HTTPException(422, "Hexagon too large")
    try:
        return hexcompare.compare(store, [[list(v) for v in c] for c in q.cells], q.start, q.end, q.quick)
    except Exception as exc:
        log.exception("hexagon comparison failed")
        raise HTTPException(502, f"Hexagon comparison unavailable: {exc}") from exc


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
    # Planned agricultural burns: shown on the responder map, and live fires at a
    # booked field in its slot are labelled as authorised (or as escapes).
    planned = burns.with_status(burns._load(), live._firms_all()["rows"])
    for inc in out["incidents"]:
        inc["planned_burn"] = burns.match_incident(inc["points"], inc["latest"], inc["first"], planned)
    out["planned_burns"] = [burns.public(b) for b in planned]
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



# --- Farmers: safe burn window, smoke, escape, burn registry ----------------------


class FarmField(BaseModel):
    lon: float = Field(ge=-180, le=180)
    lat: float = Field(ge=-90, le=90)
    polygon: list[tuple[float, float]] | None = Field(None, min_length=3, max_length=200)
    name: str | None = Field(None, max_length=80)


class FarmQuery(BaseModel):
    field: FarmField
    farm_id: str | None = Field(None, max_length=64)


def _my_burns(farm_id: str | None):
    if not farm_id:
        return []
    mine = [b for b in burns._load() if b.get("farm_id") == farm_id]
    return [burns.public(b) for b in burns.with_status(mine, live._firms_all()["rows"])]


@app.post("/api/farm/plan")
def farm_plan(q: FarmQuery, _: str = Depends(current_role)):
    """Safe-burn window (14 days, hourly), legal layer, alerts and the area's burning calendar."""
    field = q.field.model_dump()
    try:
        window = farm.burn_window(field, store, q.farm_id)
    except live.LiveError as exc:
        raise HTTPException(502, str(exc)) from exc
    mine = _my_burns(q.farm_id)
    return {
        **window,
        "alerts": farm.alerts(field, store, window, q.farm_id, mine),
        "calendar": farm.burn_calendar(field, store),
        "my_burns": mine,
    }


@app.post("/api/farm/now")
def farm_now(q: FarmQuery, _: str = Depends(current_role)):
    """Weather at the field right now, for the live card on the farm map."""
    try:
        return farm.weather_now(q.field.lon, q.field.lat)
    except live.LiveError as exc:
        raise HTTPException(502, str(exc)) from exc


@app.post("/api/farm/safety")
def farm_safety(q: FarmQuery, _: str = Depends(current_role)):
    """Woodland and buildings around the field (ESA WorldCover, 10 m), with firebreak advice."""
    try:
        return farm.field_safety(q.field.model_dump())
    except Exception as exc:
        raise HTTPException(502, "Land cover is unavailable right now") from exc


class SmokeQuery(FarmQuery):
    date: date


@app.post("/api/farm/smoke")
def farm_smoke(q: SmokeQuery, _: str = Depends(current_role)):
    """Smoke drift cone for every hour of a day, with the people and places it reaches."""
    try:
        return farm.smoke_day(q.field.model_dump(), q.date.isoformat())
    except live.LiveError as exc:
        raise HTTPException(502, str(exc)) from exc


class EscapeQuery(SmokeQuery):
    hour: int = Field(ge=0, le=23)
    hours: int = Field(2, ge=1, le=4)


@app.post("/api/farm/escape")
def farm_escape(q: EscapeQuery, _: str = Depends(current_role)):
    """If the burn got away at this hour: where it could reach, from the spread model."""
    f = q.field
    ign = [tuple(p) for p in f.polygon] if f.polygon else [(f.lon, f.lat)]
    start = datetime.fromisoformat(f"{q.date.isoformat()}T{q.hour:02d}:00").replace(tzinfo=burns.ROME).astimezone(timezone.utc)
    try:
        out = live.simulate_spread(ign, start, q.hours)
        # The "industrial heat source" note is for satellite incidents, not a planned burn.
        out["brief"]["spread"] = out["brief"]["spread"].split(" Note:")[0]
        return out
    except live.LiveError as exc:
        raise HTTPException(502, str(exc)) from exc


class BurnBooking(FarmQuery):
    date: date
    start: int = Field(ge=0, le=23)
    hours: int = Field(ge=1, le=6)
    crop: str = Field(max_length=40)
    volume_m3: float = Field(ge=0, le=500)
    area_ha: float | None = Field(None, ge=0, le=10000)


@app.get("/api/burns")
def list_burns(farm_id: str | None = None, _: str = Depends(current_role)):
    """Recent and upcoming planned burns with their live status (for the responder map)."""
    items = burns.with_status(burns._load(), live._firms_all()["rows"])
    return {"burns": [{**burns.public(b), "mine": bool(farm_id) and b.get("farm_id") == farm_id} for b in items]}


@app.post("/api/burns")
def book_burn(q: BurnBooking, _: str = Depends(current_role)):
    if not q.farm_id:
        raise HTTPException(400, "farm_id is required")
    field = q.field.model_dump()
    region = farm.region_of(q.field.lon, q.field.lat)
    legal = farm.legal_for(region, q.date, None)
    if legal["banned"]:
        raise HTTPException(400, legal["warning"])
    if q.date < datetime.now(burns.ROME).date():
        raise HTTPException(400, "Pick a date from today on.")
    if q.area_ha and q.volume_m3 > farm.MAX_M3_PER_HA * q.area_ha:
        raise HTTPException(400, f"At most {farm.MAX_M3_PER_HA} m³ per hectare per day may be burnt ({farm.MAX_M3_PER_HA * q.area_ha:.1f} m³ for this field).")
    try:
        b = burns.book(q.farm_id, field, q.date, q.start, q.hours, q.crop, q.volume_m3, q.area_ha)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    return burns.public(b)


@app.delete("/api/burns/{burn_id}")
def cancel_burn(burn_id: str, farm_id: str, _: str = Depends(current_role)):
    if not burns.cancel(burn_id, farm_id):
        raise HTTPException(404, "Booking not found")
    return {"ok": True}


# --- The web app ---------------------------------------------------------------
# In production (Docker) the built React app lives in frontend/dist and is
# served from here, so the site and /api share one address. In development
# Vite serves the frontend instead and this block does nothing.

STATIC_DIR = os.path.realpath(
    os.environ.get("ASTROBOO_STATIC_DIR", os.path.join(os.path.dirname(__file__), "..", "..", "frontend", "dist"))
)

if os.path.isfile(os.path.join(STATIC_DIR, "index.html")):

    @app.get("/{path:path}", include_in_schema=False)
    def web_app(path: str):
        if path.startswith("api/"):
            raise HTTPException(404, "Not found")
        target = os.path.realpath(os.path.join(STATIC_DIR, path))
        if path and target.startswith(STATIC_DIR + os.sep) and os.path.isfile(target):
            # Hashed build assets never change; everything else is revalidated.
            cache = "public, max-age=31536000, immutable" if "/assets/" in target.replace(os.sep, "/") else "no-cache"
            return FileResponse(target, headers={"Cache-Control": cache})
        # Client-side routes (/scientist, /fire-responder, ...) all load the app.
        return FileResponse(os.path.join(STATIC_DIR, "index.html"), headers={"Cache-Control": "no-cache"})
