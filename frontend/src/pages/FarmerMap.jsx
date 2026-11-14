import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FlyToInterpolator, WebMercatorViewport } from 'deck.gl'
import { api, UnauthorizedError } from '../api.js'
import { useAuth } from '../auth.jsx'
import TopBar from '../components/TopBar.jsx'
import PlacePicker from '../components/PlacePicker.jsx'
import MapControls from '../components/fire3d/MapControls.jsx'
import { ScopeContext, Section } from '../components/analytics/Panel.jsx'
import FarmMapView, { FARM_VIEWS, todayFromSpaceDate } from '../components/farmer/FarmMapView.jsx'
import { AlertsStrip, BookingForm, BurnWindow, LegalCard, MyBurns, NeighboursCalendar, SafetyCard, dayLabel, hh } from '../components/farmer/FarmPanels.jsx'
import { CROPS, polygonHa } from '../components/farmer/crops.js'

const FARM_KEY = 'ignis.farm'

// Open on the field with its surroundings: about 2.5 km across, or six times
// the field's size for big fields, so neighbours, smoke and wind are in view.
const MIN_VIEW_KM = 2.5
function fieldView(f, widthPx = 960) {
  let spanKm = Math.sqrt(Math.max(0.1, f.area_ha || 1)) / 10 // square field of that area
  if (f.polygon) {
    const xs = f.polygon.map((p) => p[0])
    const ys = f.polygon.map((p) => p[1])
    spanKm = Math.max((Math.max(...xs) - Math.min(...xs)) * 111.32 * Math.cos((f.lat * Math.PI) / 180), (Math.max(...ys) - Math.min(...ys)) * 110.57)
  }
  const viewKm = Math.max(MIN_VIEW_KM, spanKm * 6)
  // MapLibre/deck.gl zoom uses 512-px tiles: metres per pixel = 78271.5 x cos(lat) / 2^zoom
  const zoom = Math.log2((78271.52 * Math.cos((f.lat * Math.PI) / 180) * widthPx) / (viewKm * 1000))
  return { longitude: f.lon, latitude: f.lat, zoom: Math.max(11, Math.min(17, zoom)) }
}
const FARM_ID_KEY = 'ignis.farmId'
const errText = (e) => e.message.replace(/^\d+ /, '').replace(/^\{"detail":"(.*)"\}$/, '$1')

function readJson(key) {
  try {
    return JSON.parse(localStorage.getItem(key)) || null
  } catch {
    return null
  }
}
function writeJson(key, v) {
  try {
    if (v == null) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(v))
  } catch {
    /* storage unavailable: the farm lives for this visit only */
  }
}
function farmId() {
  let id = null
  try {
    id = localStorage.getItem(FARM_ID_KEY)
  } catch {
    /* ignore */
  }
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('')
    try {
      localStorage.setItem(FARM_ID_KEY, id)
    } catch {
      /* ignore */
    }
  }
  return id
}

function Group({ title, children, defaultOpen = true }) {
  return (
    <details className="panel-group" open={defaultOpen}>
      <summary>{title}</summary>
      <div className="panel-group-body">{children}</div>
    </details>
  )
}

const CITY_GROUPS = [{ kind: 'city', label: 'Towns' }]
const LAYERS = [
  { id: 'wind', label: 'Live wind', hint: 'Streaks drift where smoke would go now' },
  { id: 'today', label: 'From space (NASA, daily)', hint: `Latest full day, ${todayFromSpaceDate()}: clouds and smoke, ~250 m. Zoom out to see it` },
  { id: 'smoke', label: 'Smoke plume', hint: 'For the selected hour' },
  { id: 'escape', label: '“What if it escapes?”', hint: 'Modelled spread' },
  { id: 'fires', label: 'Live fires nearby', hint: 'NASA FIRMS, 48 h' },
  { id: 'neighbours', label: 'Planned burns nearby', hint: 'Booked by other farmers' },
  { id: 'landcover', label: 'Land cover', hint: 'Woodland, crops, buildings' },
]


const STATUS_NOW = { green: 'Good to burn now', amber: 'Burn only with care', red: "Don't burn now", banned: 'Burning banned today', night: 'Not a burning hour' }

// Live conditions at the field, floating over the map.
function LiveCard({ now, plan }) {
  const [open, setOpen] = useState(() => !window.matchMedia('(max-width: 768px)').matches)
  const toward = (now.dir + 180) % 360
  const today = plan?.days?.find((d) => d.date === now.time.slice(0, 10))
  const hourNow = today?.hours.find((h) => h.hour === Number(now.time.slice(11, 13)))
  const updated = now.time.slice(11, 16)
  return (
    <div className={`live-card ${open ? 'open' : ''}`}>
      <button className="live-card-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <i className="live-dot hot" />
        <span>Live at your field</span>
        <small>{updated}</small>
      </button>
      {open && (
        <div className="live-card-body">
          <div className="live-wind">
            <svg viewBox="0 0 64 64" width="64" height="64" aria-label={`Wind from ${Math.round(now.dir)} degrees, smoke goes ${now.toward_name}`}>
              <circle cx="32" cy="32" r="29" fill="none" stroke="rgba(241,244,239,0.35)" strokeWidth="2" />
              <text x="32" y="11" textAnchor="middle" className="compass-n">N</text>
              <g transform={`rotate(${toward} 32 32)`} className="wind-arrow">
                <path d="M32 12 L40 30 L34 28 L34 50 L30 50 L30 28 L24 30 Z" fill="#fde68a" />
              </g>
            </svg>
            <div>
              <strong>{Math.round(now.wind)} km/h</strong>
              <span>gusts {Math.round(now.gust)} · smoke goes {now.toward_name}</span>
            </div>
          </div>
          <div className="live-grid">
            <span>Temp <b>{now.temp.toFixed(1)} °C</b></span>
            <span>Humidity <b>{Math.round(now.rh)}%</b></span>
            <span>Clouds <b>{Math.round(now.cloud)}%</b></span>
            <span>Mixing <b>{now.blh != null ? `${Math.round(now.blh)} m` : '—'}</b></span>
          </div>
          {hourNow && <div className={`live-now ${hourNow.status}`}>{STATUS_NOW[hourNow.status]}{hourNow.status !== 'green' && hourNow.reasons[0] ? `: ${hourNow.reasons[0]}` : ''}</div>}
        </div>
      )}
    </div>
  )
}

export default function FarmerMap() {
  const { session, logout } = useAuth()
  const token = session.token
  const fid = useMemo(farmId, [])
  const mapBox = useRef(null)
  const mapArea = useRef(null)

  const [meta, setMeta] = useState(null)
  const [panelOpen, setPanelOpen] = useState(false)
  const [farm, setFarm] = useState(() => readJson(FARM_KEY))
  const [editing, setEditing] = useState(() => !readJson(FARM_KEY))
  const [draftFarm, setDraftFarm] = useState(() => readJson(FARM_KEY) || { name: 'My field', crop: 'olive', area_ha: 1 })
  const [drawing, setDrawing] = useState(null) // 'pin' | 'polygon'
  const [vertices, setVertices] = useState([])
  const [cityId, setCityId] = useState(null)
  const [geoError, setGeoError] = useState(null)

  const [view, setView] = useState('sharp')
  const [layersOn, setLayersOn] = useState({ wind: true, today: false, smoke: true, escape: true, fires: true, neighbours: true, landcover: false })
  const [weatherNow, setWeatherNow] = useState(null)
  // Open straight on the saved field, already zoomed in (no fly-in needed).
  const [viewState, setViewState] = useState(() => {
    const f = readJson(FARM_KEY)
    if (!f) return { longitude: 13.4, latitude: 37.9, zoom: 7, pitch: 0, bearing: 0 }
    return { ...fieldView(f, Math.max(360, window.innerWidth - 320)), pitch: 0, bearing: 0 }
  })

  const [plan, setPlan] = useState(null)
  const [planError, setPlanError] = useState(null)
  const [planLoading, setPlanLoading] = useState(false)
  const [safety, setSafety] = useState(null)
  const [safetyLoading, setSafetyLoading] = useState(false)
  const [sel, setSel] = useState(null)
  const [smoke, setSmoke] = useState(null)
  const [smokeLoading, setSmokeLoading] = useState(false)
  const [escape, setEscape] = useState(null)
  const [escapeLoading, setEscapeLoading] = useState(false)
  const [live, setLive] = useState(null)
  const [booking, setBooking] = useState(null)
  const [bookBusy, setBookBusy] = useState(false)
  const [bookError, setBookError] = useState(null)
  const [refresh, setRefresh] = useState(0)

  const onErr = useCallback((e, set) => {
    if (e.name === 'AbortError') return
    if (e instanceof UnauthorizedError) logout()
    else set?.(errText(e))
  }, [logout])

  useEffect(() => {
    api('/meta', { token }).then(setMeta).catch((e) => onErr(e, setPlanError))
  }, [token, onErr])

  const cities = useMemo(
    () => (meta ? meta.areas.flatMap((a) => a.cities.map((c) => ({ ...c, kind: 'city', parent: a.name }))).sort((a, b) => a.name.localeCompare(b.name)) : []),
    [meta],
  )

  const fly = useCallback((lon, lat, zoom, bounds) => {
    let target = { longitude: lon, latitude: lat, zoom }
    if (bounds && mapBox.current) {
      const { clientWidth: width, clientHeight: height } = mapBox.current
      if (width > 120 && height > 80) {
        const vp = new WebMercatorViewport({ width, height })
        const f = vp.fitBounds([[bounds[0], bounds[1]], [bounds[2], bounds[3]]], { padding: 60 })
        target = { longitude: f.longitude, latitude: f.latitude, zoom: Math.min(f.zoom, 18.5) }
      }
    }
    setViewState((v) => ({ ...v, ...target, transitionDuration: 900, transitionInterpolator: new FlyToInterpolator() }))
  }, [])

  // Open at the farm: zoomed in on the field.
  const field = farm ? { lon: farm.lon, lat: farm.lat, polygon: farm.polygon || null, name: farm.name } : null
  const fieldKey = field ? JSON.stringify(field) : null
  const flyToField = useCallback(() => {
    if (!farm) return
    const v = fieldView(farm, mapBox.current?.clientWidth || 960)
    fly(v.longitude, v.latitude, v.zoom)
  }, [farm, fly])
  const firstField = useRef(fieldKey)
  useEffect(() => {
    if (fieldKey === firstField.current) return // the map already opened on it
    firstField.current = fieldKey
    const t = setTimeout(flyToField, 150)
    return () => clearTimeout(t)
  }, [fieldKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // Plan: window, legal, alerts, neighbours' calendar, my bookings. Refreshes every 10 minutes.
  useEffect(() => {
    if (!fieldKey) return
    const ctrl = new AbortController()
    const load = () => {
      setPlanLoading(true)
      setPlanError(null)
      api('/farm/plan', { token, method: 'POST', body: { field: JSON.parse(fieldKey), farm_id: fid }, signal: ctrl.signal })
        .then((p) => {
          setPlan(p)
          setSel((s) => {
            if (s && p.days.some((d) => d.date === s.date)) return s
            const w = p.windows[0]
            if (w) return { date: w.date, hour: w.start }
            const d = p.days.find((x) => x.hours.some((h) => h.status !== 'night' && h.status !== 'banned')) ?? p.days[0]
            const h = d.hours.find((x) => x.status !== 'night' && x.status !== 'banned') ?? d.hours[10]
            return { date: d.date, hour: h.hour }
          })
        })
        .catch((e) => onErr(e, setPlanError))
        .finally(() => !ctrl.signal.aborted && setPlanLoading(false))
    }
    load()
    const id = setInterval(load, 600_000)
    return () => {
      clearInterval(id)
      ctrl.abort()
    }
  }, [fieldKey, fid, token, onErr, refresh])

  useEffect(() => {
    if (!fieldKey) return
    const ctrl = new AbortController()
    setSafetyLoading(true)
    api('/farm/safety', { token, method: 'POST', body: { field: JSON.parse(fieldKey) }, signal: ctrl.signal })
      .then(setSafety)
      .catch(() => setSafety(null))
      .finally(() => !ctrl.signal.aborted && setSafetyLoading(false))
    return () => ctrl.abort()
  }, [fieldKey, token])

  // Live fires and other farmers' planned burns within ~20 km.
  useEffect(() => {
    if (!fieldKey) return
    const f = JSON.parse(fieldKey)
    const ctrl = new AbortController()
    const load = () =>
      api('/live/fires', { token, method: 'POST', body: { area: { type: 'circle', center: [f.lon, f.lat], radius_km: 20 } }, signal: ctrl.signal })
        .then(setLive)
        .catch((e) => onErr(e))
    load()
    const id = setInterval(load, 600_000)
    return () => {
      clearInterval(id)
      ctrl.abort()
    }
  }, [fieldKey, token, onErr, refresh])

  // Weather at the field right now (refreshes every 5 minutes).
  useEffect(() => {
    if (!fieldKey) return
    const ctrl = new AbortController()
    const load = () =>
      api('/farm/now', { token, method: 'POST', body: { field: JSON.parse(fieldKey) }, signal: ctrl.signal })
        .then(setWeatherNow)
        .catch((e) => onErr(e))
    load()
    const id = setInterval(load, 300_000)
    return () => {
      clearInterval(id)
      ctrl.abort()
    }
  }, [fieldKey, token, onErr])

  // Smoke for the selected day.
  const selDate = sel?.date
  useEffect(() => {
    if (!fieldKey || !selDate) return
    const ctrl = new AbortController()
    setSmokeLoading(true)
    api('/farm/smoke', { token, method: 'POST', body: { field: JSON.parse(fieldKey), date: selDate }, signal: ctrl.signal })
      .then(setSmoke)
      .catch((e) => onErr(e))
      .finally(() => !ctrl.signal.aborted && setSmokeLoading(false))
    return () => ctrl.abort()
  }, [fieldKey, selDate, token, onErr])

  useEffect(() => setEscape(null), [sel?.date, sel?.hour, fieldKey])

  function runEscape() {
    if (!sel || !field) return
    setEscapeLoading(true)
    api('/farm/escape', { token, method: 'POST', body: { field, date: sel.date, hour: sel.hour, hours: 2 } })
      .then((e) => {
        setEscape(e)
        setLayersOn((o) => ({ ...o, escape: true }))
        fly(field.lon, field.lat, 13.5)
      })
      .catch((e) => onErr(e, setPlanError))
      .finally(() => setEscapeLoading(false))
  }

  function submitBooking({ hours, volume }) {
    setBookBusy(true)
    setBookError(null)
    api('/burns', {
      token,
      method: 'POST',
      body: { field, farm_id: fid, date: booking.date, start: booking.hour, hours, crop: CROPS.find((c) => c.id === farm.crop)?.name ?? farm.crop, volume_m3: volume, area_ha: farm.area_ha || null },
    })
      .then(() => {
        setBooking(null)
        setRefresh((r) => r + 1)
      })
      .catch((e) => onErr(e, setBookError))
      .finally(() => setBookBusy(false))
  }
  function cancelBooking(b) {
    api(`/burns/${b.id}?farm_id=${fid}`, { token, method: 'DELETE' })
      .then(() => setRefresh((r) => r + 1))
      .catch((e) => onErr(e, setPlanError))
  }

  // --- Setting up the farm ---------------------------------------------------------
  function onMapClick([lon, lat]) {
    if (drawing === 'pin') {
      setDraftFarm((d) => ({ ...d, lon: +lon.toFixed(5), lat: +lat.toFixed(5), polygon: null }))
      setDrawing(null)
    } else if (drawing === 'polygon') {
      const tolDeg = (360 / (256 * 2 ** viewState.zoom)) * 12
      const first = vertices[0]
      if (vertices.length >= 3 && Math.hypot(lon - first[0], lat - first[1]) < tolDeg) finishPolygon()
      else setVertices((v) => [...v, [lon, lat]])
    }
  }
  function finishPolygon(vs = vertices) {
    if (vs.length < 3) return
    const poly = vs.map(([x, y]) => [+x.toFixed(5), +y.toFixed(5)])
    const lon = poly.reduce((s, p) => s + p[0], 0) / poly.length
    const lat = poly.reduce((s, p) => s + p[1], 0) / poly.length
    setDraftFarm((d) => ({ ...d, polygon: poly, lon: +lon.toFixed(5), lat: +lat.toFixed(5), area_ha: Math.round(polygonHa(poly) * 100) / 100 }))
    setDrawing(null)
    setVertices([])
  }
  function useMyLocation() {
    setGeoError(null)
    if (!navigator.geolocation) return setGeoError('Location is not available in this browser.')
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setDraftFarm((d) => ({ ...d, lon: +p.coords.longitude.toFixed(5), lat: +p.coords.latitude.toFixed(5), polygon: null }))
        fly(p.coords.longitude, p.coords.latitude, 16)
      },
      () => setGeoError('Could not get your location; pick your town or drop a pin instead.'),
      { enableHighAccuracy: true, timeout: 10000 },
    )
  }
  function saveFarm() {
    const f = { ...draftFarm }
    writeJson(FARM_KEY, f)
    setFarm(f)
    setEditing(false)
    setPanelOpen(false)
    setPlan(null)
    setSafety(null)
    setSmoke(null)
  }

  const smokeHour = smoke && sel && smoke.date === sel.date ? smoke.hours.find((h) => h.hour === sel.hour) : null
  const nearbyPlanned = useMemo(
    () => (live?.planned_burns ?? []).map((b) => ({ ...b, mine: plan?.my_burns?.some((m) => m.id === b.id) })),
    [live, plan],
  )
  const shownField = editing ? (draftFarm.lon != null ? { lon: draftFarm.lon, lat: draftFarm.lat, polygon: draftFarm.polygon, name: draftFarm.name } : null) : field

  return (
    <div className="app-shell scroll-page">
      <TopBar>
        <button className="btn ghost only-mobile" onClick={() => setPanelOpen((o) => !o)}>{panelOpen ? 'Map' : 'My farm'}</button>
      </TopBar>

      <div className="workspace" style={{ '--panel-w': '290px' }}>
        <aside className={`panel ${panelOpen ? 'open' : ''}`}>
          <Group title="My farm">
            {editing ? (
              <div className="farm-setup">
                <p className="hint">Set your field once; the app remembers it on this device and always opens there.</p>
                <div className="field">
                  <span>1. Find your area</span>
                  <PlacePicker
                    id="farm-city"
                    options={cities}
                    groups={CITY_GROUPS}
                    value={cityId}
                    onChange={(id) => {
                      setCityId(id)
                      const c = cities.find((x) => x.id === id)
                      if (c) fly(c.lon, c.lat, 13)
                    }}
                    disabled={!meta}
                    placeholder="Choose your town"
                    searchPlaceholder="Search towns…"
                  />
                </div>
                <button className="btn wide" onClick={useMyLocation}>📍 Use my location</button>
                {geoError && <p className="hint warn">{geoError}</p>}
                <span className="field-label">2. Mark your field on the map</span>
                <div className="two-col">
                  <button className={`btn ${drawing === 'pin' ? 'active' : ''}`} onClick={() => { setVertices([]); setDrawing(drawing === 'pin' ? null : 'pin'); setPanelOpen(false) }}>Drop a pin</button>
                  <button className={`btn ${drawing === 'polygon' ? 'active' : ''}`} onClick={() => { setVertices([]); setDrawing(drawing === 'polygon' ? null : 'polygon'); setPanelOpen(false) }}>Draw outline</button>
                </div>
                {draftFarm.lon != null && (
                  <p className="hint">{draftFarm.polygon ? `Field outline with ${draftFarm.polygon.length} points` : 'Pin'} at {draftFarm.lat.toFixed(4)}, {draftFarm.lon.toFixed(4)}</p>
                )}
                <span className="field-label">3. About the field</span>
                <label className="field"><span>Name</span><input value={draftFarm.name} maxLength={60} onChange={(e) => setDraftFarm((d) => ({ ...d, name: e.target.value }))} /></label>
                <label className="field">
                  <span>Main crop</span>
                  <select value={draftFarm.crop} onChange={(e) => setDraftFarm((d) => ({ ...d, crop: e.target.value }))}>
                    {CROPS.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </label>
                <label className="field"><span>Area (hectares)</span><input type="number" min={0.1} step={0.1} value={draftFarm.area_ha ?? ''} onChange={(e) => setDraftFarm((d) => ({ ...d, area_ha: +e.target.value }))} /></label>
                <div className="two-col">
                  {farm && <button className="btn" onClick={() => { setEditing(false); setDraftFarm(farm) }}>Cancel</button>}
                  <button className="btn active" disabled={draftFarm.lon == null || !draftFarm.name} onClick={saveFarm}>Save my farm</button>
                </div>
              </div>
            ) : (
              <div className="farm-summary">
                <strong>{farm.name}</strong>
                <span>{CROPS.find((c) => c.id === farm.crop)?.name} · {farm.area_ha ? `${farm.area_ha} ha` : 'area not set'}</span>
                <span className="hint">{plan?.region?.name ?? ''} · {farm.lat.toFixed(4)}, {farm.lon.toFixed(4)}</span>
                <div className="two-col">
                  <button className="btn" onClick={flyToField}>Zoom to field</button>
                  <button className="btn" onClick={() => fly(farm.lon, farm.lat, 18.7)}>Close-up</button>
                </div>
                <button className="btn wide" onClick={() => { setDraftFarm(farm); setEditing(true) }}>Edit farm</button>
              </div>
            )}
          </Group>

          {!editing && (
            <Group title="My burns" defaultOpen={false}>
              <MyBurns burns={plan?.my_burns} onCancel={cancelBooking} />
            </Group>
          )}

          <Group title="Map layers">
            <div className="toggles">
              {LAYERS.map((l) => (
                <label key={l.id} className="toggle">
                  <input type="checkbox" checked={layersOn[l.id]} onChange={(e) => setLayersOn((o) => ({ ...o, [l.id]: e.target.checked }))} />
                  <span className="switch" aria-hidden="true" />
                  <span className="toggle-text"><strong>{l.label}</strong><small>{l.hint}</small></span>
                </label>
              ))}
            </div>
            <div className="segmented">
              {Object.entries(FARM_VIEWS).map(([id, b]) => (
                <button
                  key={id}
                  className={view === id ? 'on' : ''}
                  onClick={() => {
                    setView(id)
                    setViewState((v) => ({ ...v, pitch: id === 'terrain' ? 60 : 0, zoom: id === 'terrain' ? Math.min(v.zoom, 15) : v.zoom, transitionDuration: 700 }))
                  }}
                >
                  {b.label}
                </button>
              ))}
            </div>
            {view === 'terrain' && <p className="hint">Drag with the right mouse button (or two fingers) to turn the view. Terrain detail stops at about 5 m; switch to Satellite for the sharpest close-up.</p>}
          </Group>
        </aside>

        <div className="main-col">
          <div className="map-area" ref={mapArea}>
            <div className="map-wrap" ref={mapBox}>
              <FarmMapView
                viewState={viewState}
                onViewStateChange={setViewState}
                view={view}
                weatherNow={editing ? null : weatherNow}
                field={shownField}
                fieldAreaHa={editing ? draftFarm.area_ha : farm?.area_ha}
                layersOn={layersOn}
                safety={editing ? null : safety}
                smokeHour={editing ? null : smokeHour}
                escape={editing ? null : escape}
                liveFires={live?.detections}
                planned={nearbyPlanned}
                draft={{ vertices, rectStart: null, pins: [] }}
                drawing={drawing}
                onMapClick={onMapClick}
              />
              <MapControls viewState={viewState} setViewState={setViewState} onFit={flyToField} fullscreenTarget={mapArea} />
              {drawing && (
                <div className="map-banner">
                  {drawing === 'pin' ? 'Click your field to drop the pin' : `Click the corners of your field (${vertices.length})`}
                  {drawing === 'polygon' && vertices.length > 0 && <button onClick={() => setVertices((v) => v.slice(0, -1))}>Undo</button>}
                  <button onClick={() => { setDrawing(null); setVertices([]) }}>Cancel</button>
                  {drawing === 'polygon' && vertices.length >= 3 && <button onClick={() => finishPolygon()}>Finish</button>}
                </div>
              )}
              {!editing && sel && plan && (
                <div className="map-day-chip farm-chip">
                  <span>{dayLabel(sel.date)} {hh(sel.hour)}</span>
                  <strong>{smokeHour ? `Smoke → ${smokeHour.toward_name}` : ''}</strong>
                </div>
              )}
              {!editing && weatherNow && <LiveCard now={weatherNow} plan={plan} />}
              {planLoading && !plan && <div className="map-status">Checking weather, fire danger and the rules for your field…</div>}
            </div>
          </div>

          <ScopeContext.Provider value={farm?.name ?? ''}>
            <section className="stats-section farmer" aria-label="Farm burn planner">
              <header className="stats-head">
                <h2>Burn planner</h2>
                {farm && <div className="stats-scope"><span><span className="tag a">Field</span>{farm.name}{plan?.region ? ` · ${plan.region.name}` : ''}</span></div>}
              </header>
              {editing && <div className="stats-empty">Set up your farm in the panel on the left: find your town, mark your field on the map and save.</div>}
              {!editing && planError && <p className="hint warn">{planError}</p>}
              {!editing && plan && (
                <>
                  <AlertsStrip alerts={plan.alerts} />
                  {booking && (
                    <BookingForm farm={farm} slot={booking} plan={plan} busy={bookBusy} error={bookError} onSubmit={submitBooking} onCancel={() => { setBooking(null); setBookError(null) }} />
                  )}
                  <BurnWindow
                    plan={plan}
                    sel={sel}
                    setSel={setSel}
                    smoke={smoke}
                    smokeLoading={smokeLoading}
                    onEscape={runEscape}
                    escapeLoading={escapeLoading}
                    escape={escape}
                    onBook={(s) => { setBooking(s); setBookError(null); window.scrollTo?.({ top: 0 }) }}
                  />
                  <Section title="Rules and field safety" defaultOpen={false}>
                    <div className="stats-cols">
                      <LegalCard plan={plan} sel={sel} />
                      <SafetyCard safety={safety} loading={safetyLoading} />
                    </div>
                  </Section>
                  <NeighboursCalendar cal={plan.calendar} crop={farm.crop} />                </>
              )}
            </section>
          </ScopeContext.Provider>
        </div>
      </div>
    </div>
  )
}
