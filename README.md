# Ignis: fire intelligence for Italy

One harmonised NASA fire record (MODIS + VIIRS), turned into tools for scientists,
fire responders and farmers.

## Part 1 of 10: foundation

- **Backend (FastAPI):** loads NASA FIRMS MODIS and VIIRS (Suomi-NPP) active-fire CSVs from
  `data/raw`, normalises both sensors to one schema and confidence scale, drops low-confidence
  and non-vegetation detections, and aggregates them to *fire cell-days* on a 0.05 degree (~5 km) grid.
- **Sign-in by role** (scientist, farmer, fire responder), no passwords yet.
- **Landing page** with live dataset numbers; each role opens a placeholder page.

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
