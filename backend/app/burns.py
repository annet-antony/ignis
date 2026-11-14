"""Planned agricultural burns: the link between farmers and responders.

Farmers book a burn slot for their field. Responders see every booking on
their map, and live NASA FIRMS detections at a booked field during its slot
are labelled "authorised burn", which cuts false alarms. After the slot the
app keeps watching: a fire still burning hours later, or one that has spread
well beyond the field, is flagged as a possible escape for both sides.

Bookings live in a small JSON file (data/state/burns.json). There are no user
accounts yet: a farmer is identified by a random farm id kept in their browser.
"""

from __future__ import annotations

import json
import math
import os
import secrets
import threading
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import numpy as np

STATE_DIR = os.path.join(os.path.dirname(__file__), "..", "..", "data", "state")
PATH = os.path.join(STATE_DIR, "burns.json")
ROME = ZoneInfo("Europe/Rome")

VALLEY_DEG = 0.1  # "valley" = ~10 km grid cell
VALLEY_CAP = 3  # burns per valley per day, so smoke stays below safe levels
NEAR_KM = 1.5  # a detection this close to a booked field belongs to its burn
LATE_H = 3  # still burning this long after the slot: possible escape
SPREAD_KM = 1.2  # detections this far from the field during/after the slot: spreading

_lock = threading.Lock()


def _load() -> list[dict]:
    try:
        with open(PATH, encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return []


def _save(items: list[dict]) -> None:
    os.makedirs(STATE_DIR, exist_ok=True)
    tmp = PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(items, f)
    os.replace(tmp, PATH)


def valley_of(lon: float, lat: float) -> str:
    return f"{math.floor(lat / VALLEY_DEG)}:{math.floor(lon / VALLEY_DEG)}"


def _km(lon1, lat1, lon2, lat2):
    lon1, lat1, lon2, lat2 = map(np.radians, (lon1, lat1, lon2, lat2))
    a = np.sin((lat2 - lat1) / 2) ** 2 + np.cos(lat1) * np.cos(lat2) * np.sin((lon2 - lon1) / 2) ** 2
    return 2 * 6371.0 * np.arcsin(np.sqrt(a))


def slot_bounds(b: dict) -> tuple[datetime, datetime]:
    """Start and end of a booking, in UTC."""
    start = datetime.fromisoformat(f"{b['date']}T{b['start']:02d}:00").replace(tzinfo=ROME).astimezone(timezone.utc)
    return start, start + timedelta(hours=b["hours"])


def slots_used(valley: str, day: str, items: list[dict] | None = None) -> int:
    items = _load() if items is None else items
    return sum(1 for b in items if b["valley"] == valley and b["date"] == day and not b.get("cancelled"))


def book(farm_id: str, field: dict, day: date, start: int, hours: int, crop: str, volume_m3: float, area_ha: float | None) -> dict:
    with _lock:
        items = _load()
        valley = valley_of(field["lon"], field["lat"])
        if slots_used(valley, day.isoformat(), items) >= VALLEY_CAP:
            raise ValueError(f"All {VALLEY_CAP} burn slots in this valley are taken on {day.isoformat()}; pick a quieter day.")
        b = {
            "id": secrets.token_hex(4),
            "farm_id": farm_id,
            "created": datetime.now(timezone.utc).isoformat(),
            "field": {"lon": round(field["lon"], 5), "lat": round(field["lat"], 5), "polygon": field.get("polygon")},
            "name": field.get("name") or "Farm field",
            "valley": valley,
            "date": day.isoformat(),
            "start": int(start),
            "hours": int(hours),
            "crop": crop,
            "volume_m3": volume_m3,
            "area_ha": area_ha,
        }
        items.append(b)
        _save(items)
        return b


def cancel(burn_id: str, farm_id: str) -> bool:
    with _lock:
        items = _load()
        for b in items:
            if b["id"] == burn_id and b["farm_id"] == farm_id and not b.get("cancelled"):
                b["cancelled"] = True
                _save(items)
                return True
        return False


def with_status(items: list[dict], detections: list[dict], now: datetime | None = None) -> list[dict]:
    """Each booking with its live status, from NASA FIRMS detections near the field."""
    now = now or datetime.now(timezone.utc)
    lon = np.array([d["lon"] for d in detections]) if detections else np.zeros(0)
    lat = np.array([d["lat"] for d in detections]) if detections else np.zeros(0)
    times = [d["time"] for d in detections]
    out = []
    for b in items:
        if b.get("cancelled"):
            continue
        s, e = slot_bounds(b)
        if e < now - timedelta(days=3):  # keep the registry to recent and upcoming burns
            continue
        dist = _km(b["field"]["lon"], b["field"]["lat"], lon, lat) if len(lon) else np.zeros(0)
        seen = [(times[i], float(dist[i])) for i in range(len(times)) if dist[i] <= 5 and s - timedelta(hours=1) <= times[i] <= e + timedelta(hours=24)]
        at_field = [t for t, d in seen if d <= NEAR_KM]
        late = [t for t in at_field if t > e + timedelta(hours=LATE_H)]
        far = [d for t, d in seen if d > SPREAD_KM and t >= s]
        if now < s:
            status, note = "booked", "Booked"
        elif late:
            status, note = "escape", f"Possible escape: fire still detected {((max(late) - e).total_seconds() / 3600):.0f} h after the slot"
        elif far and at_field:
            status, note = "escape", f"Possible escape: fire detected {max(far):.1f} km from the field"
        elif now <= e + timedelta(hours=LATE_H):
            status, note = ("burning", "Burning now (authorised)") if at_field else ("in_slot", "In its slot")
        else:
            status, note = ("completed", "Completed: seen by satellite during the slot") if at_field else ("completed", "Completed (no satellite detection; passes are a few times a day)")
        out.append({**b, "slot_start": s.isoformat(), "slot_end": e.isoformat(), "status": status, "status_note": note, "detections": len(at_field)})
    return out


def public(b: dict) -> dict:
    """What other users may see of a booking (no farm id)."""
    return {k: v for k, v in b.items() if k != "farm_id"}


def match_incident(points: list[list[float]], latest: str, first: str, bookings: list[dict]) -> dict | None:
    """The booking a live incident belongs to, if its detections sit at a booked field in its slot."""
    t_first = datetime.fromisoformat(first)
    t_last = datetime.fromisoformat(latest)
    for b in bookings:
        s, e = slot_bounds(b)
        if t_last < s - timedelta(hours=1) or t_first > e + timedelta(hours=24):
            continue
        d = min(float(_km(b["field"]["lon"], b["field"]["lat"], p[0], p[1])) for p in points)
        if d <= max(NEAR_KM, SPREAD_KM * 3 if b.get("status") == "escape" else NEAR_KM):
            return {"id": b["id"], "name": b["name"], "crop": b["crop"], "status": b.get("status"), "status_note": b.get("status_note"), "slot_start": s.isoformat(), "slot_end": e.isoformat()}
    return None
