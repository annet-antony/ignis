from __future__ import annotations

import logging
import math
import secrets
from contextlib import asynccontextmanager
from typing import Literal

import numpy as np
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from .areas import AREAS, DEFAULT_AREA
from .data import GRID_DEG, VIIRS, FireStore

logging.basicConfig(level=logging.INFO)

store: FireStore | None = None


@asynccontextmanager
async def lifespan(_: FastAPI):
    global store
    store = FireStore.load()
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
    det = store.detections
    return {
        "start": cd["date"].min().date().isoformat(),
        "end": cd["date"].max().date().isoformat(),
        "grid_deg": GRID_DEG,
        "raw_detections": store.raw_counts,
        "harmonized_detections": len(det),
        "cell_days": len(cd),
        "areas": AREAS,
        "default_area": DEFAULT_AREA,
        "viirs_start": det.loc[det["sensor"] == VIIRS, "date"].min().date().isoformat(),
    }
