# Ignis: fire intelligence for Italy

One harmonised NASA fire record (MODIS + VIIRS), turned into tools for scientists,
fire responders and farmers.

## Part 1 of 10: foundation

- **Backend (FastAPI):** loads NASA FIRMS MODIS and VIIRS (Suomi-NPP) active-fire CSVs from
  `data/raw`, normalises both sensors to one schema and confidence scale, drops low-confidence
  and non-vegetation detections, and aggregates them to *fire cell-days* on a 0.05 degree (~5 km) grid.
- **Sign-in by role** (scientist, farmer, fire responder), no passwords yet.
- **Landing page** with live dataset numbers; each role opens a placeholder page.

## Part 2 of 10: scientist 3D map

- **Area of interest:** region, city (with radius), drawn polygon or rectangle, or a pin; optional
  second area B to compare, outlined in blue.
- **Dates:** a range or a single day, with an optional second period of the same length.
- **3D fire map (deck.gl + MapLibre):** fires grow day by day as hexagons (height = fire activity),
  glowing points sized by fire radiative power and coloured by age, and a heat layer.
- **Timeline:** play, pause and speed controls, with the daily fire count under the slider.
- **Wind layer:** daily direction and maximum speed on a grid (Open-Meteo).
- **Map tools:** zoom, 3D tilt, reset north, fit to area, my location, fullscreen; satellite or
  dark basemap; resizable sidebar.
- **Backend:** `/api/detections` (fires in an area and period, for the animation) and `/api/wind`.

## Part 3 of 10: analytics dashboard

- **Analytics below the map** for every selection (11 cases: one area, all of Italy, a day, a period,
  and comparisons of areas, days and periods): overview cards, fire activity by year with trend,
  seasonal pattern, a year x month calendar heatmap, daily activity, fire intensity (FRP), top regions
  and locations, day/night and overpass times.
- **Compared with past years:** the selected period against the same dates in every other year
  (median, usual range, percentile, rank), with baselines kept within one sensor era.
- **Fair comparisons:** per 1,000 km² and per day, with warnings when two selections differ.
- **Export:** each chart as PNG, SVG or CSV; the whole selection as CSV.
- **Backend:** `/api/analytics`.

## Part 4 of 10: MODIS-VIIRS harmonisation (model v3.1)

- **One record on the VIIRS (Suomi-NPP) scale, 2003 to today:** VIIRS observed from Feb 2012; MODIS
  (Aqua + Terra) converted before that by a per-region model calibrated on 2012-2025
  (`data/harmonization/`). Any area gets its region's monthly conversion, scaled to its own MODIS fires.
- **NOAA-20:** after Suomi-NPP's end (Oct 2026) and on its outage days, NOAA-20 counts x 0.953 continue the
  record; NOAA-20 is otherwise left out so fires are not double-counted. Near-real-time detections at
  volcanoes (Etna, Stromboli) are masked.
- **Dashboard:** harmonised yearly chart with the 80% prediction band and the straight splice for contrast,
  harmonised calendar, and a Harmonisation panel (2012 step test, reliability tier, validation figures).
- **Type of analytics:** harmonised MODIS + VIIRS (2003 on) or VIIRS only (2012 on).

## Part 5 of 10: fire types

- **Every detection classified** as wildfire, agricultural burn, industrial / static source, urban or
  uncertain, from fire events (neighbouring ~1 km cells on the same or next day), ESA WorldCover land
  cover, persistence year after year, night share, season and FIRMS static-source flags.
- **Map:** fires coloured by type (hexagon colour = type, height = intensity), with a filter per type.
- **Dashboard:** share of detections by type and fire types by month.
- **Backend:** `firetype.py` and the WorldCover reader `landcover.py` (cached Italy grid).

## Part 6 of 10: fire responder view

- **7-day AI fire-risk forecast** per area: gradient-boosted trees (Poisson, monotonic weather
  constraints) trained on NASA POWER weather and the area's fire history, scored on held-out years;
  an analog ensemble gives the coming week with an uncertainty band.
- **What-if simulator:** change temperature, humidity, wind, rain and ignition pressure and see the risk.
- **Live NASA FIRMS fires** (last 48 h) grouped into incidents; click one to model its **spread**
  (minimum travel time over terrain, wind and fuel) with settlements at risk, roads cut, evacuation
  advice and resource positions.
- **On the ground:** ESA WorldCover land cover, WorldPop population, the wildland-urban interface.
- **Backend:** `risk.py`, `live.py`; `/api/risk`, `/api/risk/simulate`, `/api/land`, `/api/live/fires`,
  `/api/live/spread`.

## Part 7 of 10: farmer view

- **Field setup:** draw or pin the field, choose the crop.
- **Safe-burn window:** every hour of the next two weeks rated from wind, gusts, humidity,
  temperature, mixing height, rain, the AI fire risk and regional burn bans.
- **Smoke plume, escape model and field safety** (what lies downwind and around the field).
- **Neighbour alerts and valley slots** so burns in one valley don't stack up.
- **Burn registry linked to responders:** booked burns appear on the responder map, and a satellite
  detection at a booked field is tagged as an authorised burn or a possible escape.
- **Live close-up farm map:** satellite or 3D terrain, live wind, NASA image of today.
- **Backend:** `farm.py`, `burns.py`; `/api/farm/*`, `/api/burns`.

## Part 8 of 10: environmental drivers and climate projection

- **Environmental drivers (scientist view):** each weather factor's contribution to the AI model,
  fire activity by fifths of each parameter's anomaly from normal, and for a chosen period how much
  the real weather pushed fire activity up or down.
- **Fire weather to 2050:** three CMIP6 climate models, bias-corrected to NASA POWER and run through
  the same fire-risk model (extreme fire-weather days, summer temperature, fire-season rain).
- **Backend:** `climate.py`; `/api/drivers`, `/api/climate`.

## Part 9 of 10: burn scars, NASA imagery, hotspot download

- **Post-fire landslide risk (responder view):** recently burned 5 km cells checked against Copernicus
  DEM GLO-30 slope (steep = 23 degrees or more, the USGS post-fire debris-flow gradient), faded with time
  since the fire, with 7-day rain-burst triggers and the people living below.
- **NASA image of the day (scientist map):** GIBS true colour for the timeline day (MODIS Terra before
  2018, NOAA-20 VIIRS after).
- **Download hotspots (CSV):** every detection of a search with date, time, position, FRP,
  confidence, sensor and fire type.
- **Backend:** `burnscar.py`; `/api/burnscar`, `/api/hotspots.csv`.

## Part 10 of 10: deployment

- **One container:** the Dockerfile builds the React app and serves it from FastAPI, so the site and
  `/api` share one address (port 7860).
- **Hugging Face Space:** `deploy/huggingface/` holds a Space Dockerfile and step-by-step notes.
- **Local production run:** the `production` entry in `.claude/launch.json`.

## Run it

```
cd backend
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
.venv\Scripts\python -m uvicorn app.main:app --port 8000
```

```
cd frontend
npm install
npm run dev
```

Open http://localhost:5173.

## Data

NASA FIRMS active-fire archive and near-real-time files for Italy: MODIS (Terra, Aqua) from
Nov 2000 and VIIRS (Suomi-NPP, 375 m) from Jan 2012. Any FIRMS CSV dropped into `data/raw`
is detected as MODIS or VIIRS from its columns.
