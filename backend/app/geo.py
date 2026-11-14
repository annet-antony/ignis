"""Area-of-interest shapes: bounding box, polygon, and circle around a point.

Each shape exposes `contains(lon, lat)` over numpy arrays and a `bbox` so the
wind grid and map can be fitted to it.
"""

from __future__ import annotations

import math
from typing import Annotated, Literal, Union

import numpy as np
from pydantic import BaseModel, Field, model_validator

EARTH_RADIUS_KM = 6371.0


class BBoxArea(BaseModel):
    type: Literal["bbox"]
    bbox: tuple[float, float, float, float]  # west, south, east, north

    @model_validator(mode="after")
    def _check(self):
        w, s, e, n = self.bbox
        if w >= e or s >= n:
            raise ValueError("bbox needs west < east and south < north")
        return self

    @property
    def bounds(self):
        return self.bbox

    def contains(self, lon, lat):
        w, s, e, n = self.bbox
        return (lon >= w) & (lon <= e) & (lat >= s) & (lat <= n)


class PolygonArea(BaseModel):
    type: Literal["polygon"]
    coords: list[tuple[float, float]] = Field(min_length=3, max_length=500)  # [lon, lat] ring

    @property
    def bounds(self):
        xs, ys = zip(*self.coords)
        return (min(xs), min(ys), max(xs), max(ys))

    def contains(self, lon, lat):
        # Even-odd ray casting, vectorized over the points; edges loop over the ring.
        inside = np.zeros(lon.shape, dtype=bool)
        ring = self.coords
        for (x1, y1), (x2, y2) in zip(ring, ring[1:] + ring[:1]):
            crosses = (y1 > lat) != (y2 > lat)
            with np.errstate(divide="ignore", invalid="ignore"):
                x_at = x1 + (lat - y1) * (x2 - x1) / (y2 - y1)
            inside ^= crosses & (lon < x_at)
        return inside


class CircleArea(BaseModel):
    type: Literal["circle"]
    center: tuple[float, float]  # lon, lat
    radius_km: float = Field(gt=0, le=1000)

    @property
    def bounds(self):
        lon, lat = self.center
        dlat = math.degrees(self.radius_km / EARTH_RADIUS_KM)
        dlon = dlat / max(math.cos(math.radians(lat)), 1e-6)
        return (lon - dlon, lat - dlat, lon + dlon, lat + dlat)

    def contains(self, lon, lat):
        return haversine_km(self.center[0], self.center[1], lon, lat) <= self.radius_km


Area = Annotated[Union[BBoxArea, PolygonArea, CircleArea], Field(discriminator="type")]


def haversine_km(lon1, lat1, lon2, lat2):
    lon1, lat1, lon2, lat2 = map(np.radians, (lon1, lat1, lon2, lat2))
    a = np.sin((lat2 - lat1) / 2) ** 2 + np.cos(lat1) * np.cos(lat2) * np.sin((lon2 - lon1) / 2) ** 2
    return 2 * EARTH_RADIUS_KM * np.arcsin(np.sqrt(a))
