import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FlyToInterpolator, WebMercatorViewport } from 'deck.gl'
import { api, UnauthorizedError } from '../api.js'
import { useAuth } from '../auth.jsx'
import TopBar from '../components/TopBar.jsx'
import { BASEMAPS } from '../components/fire3d/FireMap.jsx'
import MapControls from '../components/fire3d/MapControls.jsx'
import AreaPicker, { useAreaPicker } from '../components/AreaPicker.jsx'
import { ScopeContext } from '../components/analytics/Panel.jsx'
import ResponderMapView from '../components/responder/ResponderMapView.jsx'
import IncidentBrief from '../components/responder/IncidentBrief.jsx'
import RiskOutlook from '../components/responder/RiskOutlook.jsx'
import WhatIf, { NEUTRAL } from '../components/responder/WhatIf.jsx'
import LandExposure from '../components/responder/LandExposure.jsx'
import ResourcePlan from '../components/responder/ResourcePlan.jsx'
import BurnScar, { SCAR_COLORS } from '../components/responder/BurnScar.jsx'
import { ACTION_COLORS, LEVELS, RESOURCE_STYLE, levelHex } from '../components/responder/riskStyle.js'
import { areaRing, ringBounds } from '../geo.js'

const LAYER_OPTIONS = [
  { id: 'live', label: 'Live fires', hint: 'NASA FIRMS, last 48 hours' },
  { id: 'spread', label: 'Fire spread', hint: 'Modelled arrival time, by hour' },
  { id: 'roads', label: 'Roads at risk', hint: 'Coloured by when fire may reach them' },
  { id: 'risk', label: 'Risk hotspots', hint: 'Where fires burn this season × day risk' },
  { id: 'scars', label: 'Landslide risk on burn scars', hint: 'Recently burned steep slopes (30 m elevation)' },
  { id: 'landcover', label: 'Land cover (AI)', hint: 'Trees, shrubs, grass, buildings' },
  { id: 'population', label: 'Population', hint: 'People per km² (WorldPop)' },
]
const errText = (e) => e.message.replace(/^\d+ /, '').replace(/^\{"detail":"(.*)"\}$/, '$1')

function Group({ title, children, defaultOpen = true }) {
  return (
    <details className="panel-group" open={defaultOpen}>
      <summary>{title}</summary>
      <div className="panel-group-body">{children}</div>
    </details>
  )
}

function Legend({ layersOn, sim, hasRisk }) {
  const [open, setOpen] = useState(() => !window.matchMedia('(max-width: 768px)').matches)
  return (
    <div className={`map-legend ${open ? 'open' : ''}`} style={{ right: 12, top: 12 }}>
      <div className="legend-head">
        <span>Legend</span>
        <button onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={open ? 'Minimise legend' : 'Show legend'}>{open ? '–' : '+'}</button>
      </div>
      {open && (
        <div className="legend-body">
          {layersOn.live && (
            <div className="lg-row">
              <span className="lg-title">Live fire detections</span>
              <div className="legend-bar"><span style={{ background: 'rgb(255,40,0)' }} /><span style={{ background: 'rgb(255,140,0)' }} /><span style={{ background: 'rgb(250,204,21)' }} /></div>
              <div className="legend-labels"><span>&lt;6 h</span><span>&lt;24 h</span><span>48 h</span></div>
            </div>
          )}
          {layersOn.spread && sim && (
            <div className="lg-row">
              <span className="lg-title">Fire could arrive in</span>
              <div className="legend-bar">{['127,0,0', '215,25,28', '253,141,60', '254,204,92', '255,255,178'].map((c) => <span key={c} style={{ background: `rgb(${c})` }} />)}</div>
              <div className="legend-labels"><span>0 h</span><span>{sim.hours} h</span></div>
            </div>
          )}
          {sim && (
            <div className="lg-row">
              <span className="lg-title">Settlements</span>
              {['Evacuate now', 'Prepare to evacuate', 'Monitor'].map((a) => (
                <span key={a} className="lg-inline"><i className="lg-dot" style={{ background: `rgb(${ACTION_COLORS[a].join(',')})` }} />{a}</span>
              ))}
            </div>
          )}
          {sim?.resources?.length > 0 && (
            <div className="lg-row">
              <span className="lg-title">Resources</span>
              {Object.entries(RESOURCE_STYLE).map(([k, r]) => (
                <span key={k} className="lg-inline"><i className="lg-dot letter" style={{ background: `rgb(${r.color.slice(0, 3).join(',')})` }}>{r.letter}</i>{r.name}</span>
              ))}
            </div>
          )}
          {layersOn.live && (
            <div className="lg-row">
              <span className="lg-title">Planned farm burns</span>
              <span className="lg-inline"><i className="lg-dot" style={{ background: 'rgb(132,204,22)' }} />Booked <i className="lg-dot" style={{ background: 'rgb(250,204,21)' }} />Burning <i className="lg-dot" style={{ background: 'rgb(220,38,38)' }} />Escape?</span>
            </div>
          )}
          {layersOn.risk && hasRisk && (
            <div className="lg-row">
              <span className="lg-title">Risk level (selected day)</span>
              <div className="legend-bar">{LEVELS.map((l) => <span key={l} style={{ background: levelHex(l) }} />)}</div>
              <div className="legend-labels"><span>Low</span><span>Extreme</span></div>
            </div>
          )}
          {layersOn.scars && (
            <div className="lg-row">
              <span className="lg-title">Landslide risk on burn scars</span>
              {['High', 'Moderate', 'Low'].map((l) => (
                <span key={l} className="lg-inline"><i className="lg-dot" style={{ background: `rgb(${SCAR_COLORS[l].join(',')})` }} />{l}</span>
              ))}
              <span className="lg-inline"><i className="lg-dot scar-watch-dot" />Heavy rain forecast</span>
            </div>
          )}
          {layersOn.landcover && (
            <div className="lg-row">
              <span className="lg-title">Land cover</span>
              <span className="lg-inline"><i className="lg-dot" style={{ background: '#006400' }} />Trees <i className="lg-dot" style={{ background: '#ffbb22' }} />Shrubs</span>
              <span className="lg-inline"><i className="lg-dot" style={{ background: '#ffff4c' }} />Grass <i className="lg-dot" style={{ background: '#f096ff' }} />Crops</span>
              <span className="lg-inline"><i className="lg-dot" style={{ background: '#fa0000' }} />Built-up <i className="lg-dot" style={{ background: '#ff3cc8' }} />Interface</span>
            </div>
          )}
          {layersOn.population && (
            <div className="lg-row">
              <span className="lg-title">People per km²</span>
              <div className="legend-bar">{['255,237,160', '254,178,76', '240,59,32', '189,0,38', '84,39,143'].map((c) => <span key={c} style={{ background: `rgb(${c})` }} />)}</div>
              <div className="legend-labels"><span>10</span><span>10,000</span></div>
            </div>
          )}
          <div className="lg-row inline"><span className="lg-swatch area-a" />Selected area</div>
        </div>
      )}
    </div>
  )
}

export default function ResponderMap() {
  const { session, logout } = useAuth()
  const token = session.token
  const mapBox = useRef(null)
  const mapArea = useRef(null)

  const [meta, setMeta] = useState(null)
  const [panelOpen, setPanelOpen] = useState(false)
  const pick = useAreaPicker(meta, { regionId: 'sicilia' })
  const area = pick.area

  // Drawing (area A only) or placing an ignition.
  const [drawing, setDrawing] = useState(null)
  const [vertices, setVertices] = useState([])
  const [rectStart, setRectStart] = useState(null)
  const rectStartRef = useRef(null)

  const [basemap, setBasemap] = useState('satellite')
  const [layersOn, setLayersOn] = useState({ live: true, spread: true, roads: true, risk: true, scars: true, landcover: false, population: false })
  const [viewState, setViewState] = useState({ longitude: 14, latitude: 37.6, zoom: 6.5, pitch: 0, bearing: 0 })

  const [risk, setRisk] = useState(null)
  const [riskLoading, setRiskLoading] = useState(false)
  const [riskError, setRiskError] = useState(null)
  const [dayIdx, setDayIdx] = useState(0)
  const [scenario, setScenario] = useState(NEUTRAL)
  const [whatIf, setWhatIf] = useState(null)
  const [whatIfLoading, setWhatIfLoading] = useState(false)

  const [land, setLand] = useState(null)
  const [landLoading, setLandLoading] = useState(false)
  const [landError, setLandError] = useState(null)

  const [scars, setScars] = useState(null)
  const [scarsLoading, setScarsLoading] = useState(false)
  const [scarsError, setScarsError] = useState(null)
  const [live, setLive] = useState(null)
  const [liveError, setLiveError] = useState(null)
  const [incident, setIncident] = useState(null)
  const [ignition, setIgnition] = useState(null) // { points, start }
  const [hoursAhead, setHoursAhead] = useState(6)
  const [windOn, setWindOn] = useState(false)
  const [windSpeed, setWindSpeed] = useState(30)
  const [windDir, setWindDir] = useState(180)
  const [dryness, setDryness] = useState(0)
  const [sim, setSim] = useState(null)
  const [simLoading, setSimLoading] = useState(false)
  const [simError, setSimError] = useState(null)
  const [focus, setFocus] = useState(null)

  const onErr = useCallback((e, set) => {
    if (e.name === 'AbortError') return
    if (e instanceof UnauthorizedError) logout()
    else set(errText(e))
  }, [logout])

  useEffect(() => {
    api('/meta', { token }).then(setMeta).catch((e) => onErr(e, setRiskError))
  }, [token, onErr])

  const ring = useMemo(() => areaRing(area), [area])
  const bounds = useMemo(() => (ring ? ringBounds(ring) : null), [ring])

  const flyTo = useCallback((b, pad = 24) => {
    if (!b || !mapBox.current) return
    const { clientWidth: width, clientHeight: height } = mapBox.current
    if (width < 120 || height < 80) return
    const vp = new WebMercatorViewport({ width, height })
    const p = Math.min(pad, width / 10, height / 10)
    const { longitude, latitude, zoom } = vp.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: { top: p, bottom: p, left: p + 44, right: p } })
    setViewState((v) => ({ ...v, longitude, latitude, zoom: Math.min(zoom, 14), transitionDuration: 900, transitionInterpolator: new FlyToInterpolator() }))
  }, [])
  const flyToArea = useCallback(() => flyTo(bounds), [flyTo, bounds])
  useEffect(flyToArea, [flyToArea])

  const areaKey = useMemo(() => (area ? JSON.stringify(area) : null), [area])

  // Risk outlook (trains a model per area on first use, so it can take a few seconds).
  useEffect(() => {
    if (!areaKey) return
    const ctrl = new AbortController()
    const t = setTimeout(() => {
      setRiskLoading(true)
      setRiskError(null)
      api('/risk', { token, method: 'POST', body: { area: JSON.parse(areaKey) }, signal: ctrl.signal })
        .then((r) => {
          setRisk(r)
          setDayIdx(0)
        })
        .catch((e) => onErr(e, setRiskError))
        .finally(() => !ctrl.signal.aborted && setRiskLoading(false))
    }, 400)
    return () => {
      clearTimeout(t)
      ctrl.abort()
    }
  }, [areaKey, token, onErr])

  // What-if re-forecast.
  const scenarioKey = JSON.stringify(scenario)
  const scenarioActive = scenarioKey !== JSON.stringify(NEUTRAL)
  useEffect(() => {
    if (!areaKey || !scenarioActive || !risk) {
      setWhatIf(null)
      return
    }
    const ctrl = new AbortController()
    const t = setTimeout(() => {
      setWhatIfLoading(true)
      api('/risk/simulate', { token, method: 'POST', body: { area: JSON.parse(areaKey), scenario: JSON.parse(scenarioKey) }, signal: ctrl.signal })
        .then(setWhatIf)
        .catch((e) => onErr(e, setRiskError))
        .finally(() => !ctrl.signal.aborted && setWhatIfLoading(false))
    }, 250)
    return () => {
      clearTimeout(t)
      ctrl.abort()
    }
  }, [areaKey, scenarioKey, scenarioActive, risk, token, onErr])

  // Land cover and population.
  useEffect(() => {
    if (!areaKey) return
    const ctrl = new AbortController()
    let retry
    const load = () => {
      setLandLoading(true)
      setLandError(null)
      api('/land', { token, method: 'POST', body: { area: JSON.parse(areaKey) }, signal: ctrl.signal })
        .then((l) => {
          setLand(l)
          if (!l.population && l.population_status === 'downloading') retry = setTimeout(load, 15000)
        })
        .catch((e) => onErr(e, setLandError))
        .finally(() => !ctrl.signal.aborted && setLandLoading(false))
    }
    const t = setTimeout(load, 500)
    return () => {
      clearTimeout(t)
      clearTimeout(retry)
      ctrl.abort()
    }
  }, [areaKey, token, onErr])

  // Post-fire landslide risk on burn scars.
  useEffect(() => {
    if (!areaKey) return
    const ctrl = new AbortController()
    setScars(null)
    const t = setTimeout(() => {
      setScarsLoading(true)
      setScarsError(null)
      api('/burnscar', { token, method: 'POST', body: { area: JSON.parse(areaKey) }, signal: ctrl.signal })
        .then(setScars)
        .catch((e) => onErr(e, setScarsError))
        .finally(() => !ctrl.signal.aborted && setScarsLoading(false))
    }, 700)
    return () => {
      clearTimeout(t)
      ctrl.abort()
    }
  }, [areaKey, token, onErr])

  // Live fires: on load, on area change, then every 10 minutes.
  useEffect(() => {
    if (!areaKey) return
    const ctrl = new AbortController()
    const load = () =>
      api('/live/fires', { token, method: 'POST', body: { area: JSON.parse(areaKey) }, signal: ctrl.signal })
        .then((l) => {
          setLive(l)
          setLiveError(null)
        })
        .catch((e) => onErr(e, setLiveError))
    load()
    const id = setInterval(load, 600_000)
    return () => {
      clearInterval(id)
      ctrl.abort()
    }
  }, [areaKey, token, onErr])

  // Spread simulation for the chosen incident or ignition.
  const simBody = useMemo(() => {
    if (!ignition) return null
    return JSON.stringify({
      ignitions: ignition.points,
      start: ignition.start,
      hours_ahead: hoursAhead,
      dryness,
      ...(windOn ? { wind_speed: windSpeed, wind_dir: windDir } : {}),
    })
  }, [ignition, hoursAhead, dryness, windOn, windSpeed, windDir])
  useEffect(() => {
    if (!simBody) {
      setSim(null)
      return
    }
    const ctrl = new AbortController()
    let again
    let tries = 0
    const run = (quiet) => {
      if (!quiet) {
        setSimLoading(true)
        setSimError(null)
      }
      api('/live/spread', { token, method: 'POST', body: JSON.parse(simBody), signal: ctrl.signal })
        .then((s) => {
          setSim(s)
          // Roads come from OpenStreetMap and can lag; ask again once they are in.
          if (s.roads_status === 'pending' && tries++ < 6) again = setTimeout(() => run(true), 8000)
        })
        .catch((e) => onErr(e, setSimError))
        .finally(() => !ctrl.signal.aborted && !quiet && setSimLoading(false))
    }
    const t = setTimeout(() => run(false), 300)
    return () => {
      clearTimeout(t)
      clearTimeout(again)
      ctrl.abort()
    }
  }, [simBody, token, onErr])

  // Fly to a new simulation.
  const simKey = sim ? sim.center.join() : null
  useEffect(() => {
    if (sim) flyTo(sim.bounds, 10)
  }, [simKey]) // eslint-disable-line react-hooks/exhaustive-deps

  function pickIncident(inc) {
    setIncident(inc)
    setIgnition({ points: inc.points, start: inc.latest })
    setFocus('spread')
    setLayersOn((o) => ({ ...o, spread: true, roads: true, risk: false }))
    setPanelOpen(false)
  }
  function pickDetection(det) {
    const inc = live?.incidents.find((i) => i.points.some(([lo, la]) => Math.abs(lo - det.lon) < 1e-3 && Math.abs(la - det.lat) < 1e-3))
    if (inc) pickIncident(inc)
  }
  function clearSim() {
    setIncident(null)
    setIgnition(null)
    setFocus(null)
  }

  // --- Map clicks: drawing the area or placing an ignition ---------------------
  function startDraw(_slot, kind) {
    setVertices([])
    rectStartRef.current = null
    setRectStart(null)
    setDrawing({ slot: 'A', kind })
    setPanelOpen(false)
  }
  function stopDraw() {
    setDrawing(null)
    setVertices([])
    rectStartRef.current = null
    setRectStart(null)
  }
  function finishPolygon(vs = vertices) {
    if (vs.length < 3) return
    pick.setPolygon(vs.map(([x, y]) => [+x.toFixed(4), +y.toFixed(4)]))
    stopDraw()
  }
  function beginRect(c) {
    rectStartRef.current = c
    setRectStart(c)
  }
  function finishRect(b) {
    const a = rectStartRef.current
    rectStartRef.current = null
    setRectStart(null)
    if (!a || (Math.abs(a[0] - b[0]) < 1e-4 && Math.abs(a[1] - b[1]) < 1e-4)) return
    const [w, e] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])].map((v) => +v.toFixed(4))
    const [so, n] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])].map((v) => +v.toFixed(4))
    pick.setPolygon([[w, so], [e, so], [e, n], [w, n]])
    stopDraw()
  }
  function onMapClick([lon, lat]) {
    if (!drawing) return
    if (drawing.kind === 'ignite') {
      setIncident(null)
      setIgnition({ points: [[+lon.toFixed(4), +lat.toFixed(4)]], start: null })
      setFocus('spread')
      setLayersOn((o) => ({ ...o, spread: true, roads: true, risk: false }))
      stopDraw()
    } else if (drawing.kind === 'pin') {
      pick.setPin([+lon.toFixed(4), +lat.toFixed(4)])
      stopDraw()
    } else if (drawing.kind === 'rect') {
      if (rectStartRef.current) finishRect([lon, lat])
      else beginRect([lon, lat])
    } else {
      const tolDeg = (360 / (256 * 2 ** viewState.zoom)) * 12
      const first = vertices[0]
      if (vertices.length >= 3 && Math.hypot(lon - first[0], lat - first[1]) < tolDeg) finishPolygon()
      else setVertices((v) => [...v, [lon, lat]])
    }
  }

  // Focus a question: fly to what answers it.
  useEffect(() => {
    if (!sim || !focus) return
    const pts =
      focus === 'settlements' || focus === 'evacuate'
        ? sim.settlements.filter((s) => (focus === 'evacuate' ? s.action === 'Evacuate now' || s.action === 'Prepare to evacuate' : s.action !== 'No action')).map((s) => [s.lon, s.lat])
        : focus === 'resources'
          ? sim.resources.map((r) => [r.lon, r.lat])
          : focus === 'roads'
            ? sim.roads.filter((r) => r.cut_h != null).flatMap((r) => r.path)
            : null
    if (focus === 'roads') setLayersOn((o) => ({ ...o, roads: true }))
    if (!pts?.length) {
      flyTo(sim.bounds, 10)
      return
    }
    const xs = pts.map((p) => p[0])
    const ys = pts.map((p) => p[1])
    const padDeg = 0.01
    flyTo([Math.min(...xs, ...sim.ignitions.map((p) => p[0])) - padDeg, Math.min(...ys, ...sim.ignitions.map((p) => p[1])) - padDeg, Math.max(...xs, ...sim.ignitions.map((p) => p[0])) + padDeg, Math.max(...ys, ...sim.ignitions.map((p) => p[1])) + padDeg], 30)
  }, [focus]) // eslint-disable-line react-hooks/exhaustive-deps

  const riskDays = (whatIf ?? risk?.forecast)?.days
  const riskDay = riskDays?.[dayIdx]
  const isResponder = session.role === 'fire_responder'

  return (
    <div className="app-shell scroll-page">
      <TopBar>
        <button className="btn ghost only-mobile" onClick={() => setPanelOpen((o) => !o)}>{panelOpen ? 'Map' : 'Controls'}</button>
      </TopBar>

      <div className="workspace" style={{ '--panel-w': '290px' }}>
        <aside className={`panel ${panelOpen ? 'open' : ''}`}>
          <Group title="Area of interest">
            <AreaPicker
              picker={pick}
              slot="A"
              meta={meta}
              drawing={drawing?.kind === 'ignite' ? null : drawing}
              vertices={vertices}
              onDraw={startDraw}
              onFinish={() => finishPolygon()}
              onUndo={() => setVertices((v) => v.slice(0, -1))}
              onCancel={stopDraw}
            />
          </Group>

          <Group title="Live fires">
            <div className="live-status">
              <i className={`live-dot ${live?.detections?.length ? 'hot' : ''}`} />
              {live
                ? `${live.detections.length} detections in this area · ${live.italy_total} in Italy (48 h)`
                : liveError || 'Checking NASA FIRMS…'}
            </div>
            {live?.unavailable?.length > 0 && <p className="hint warn">Unavailable now: {live.unavailable.join(', ')}</p>}
            {live?.planned_burns?.length > 0 && (
              <p className="hint">
                {live.planned_burns.length} planned agricultural burn{live.planned_burns.length > 1 ? 's' : ''} booked by farmers
                {live.planned_burns.some((b) => b.status === 'escape') && <b className="warn-text"> · {live.planned_burns.filter((b) => b.status === 'escape').length} possible escape</b>}
              </p>
            )}
            {live?.incidents?.length ? (
              <ul className="incident-list">
                {live.incidents.slice(0, 8).map((i) => (
                  <li key={i.id}>
                    <button className={incident?.id === i.id ? 'on' : ''} onClick={() => pickIncident(i)}>
                      <strong>#{i.id} · {i.detections} detection{i.detections > 1 ? 's' : ''}</strong>
                      {i.planned_burn && (
                        <span className={`burn-tag ${i.planned_burn.status === 'escape' ? 'escape' : ''}`}>
                          {i.planned_burn.status === 'escape' ? 'Planned burn: possible escape' : 'Authorised agricultural burn'}
                        </span>
                      )}
                      <small>{i.near ? `${i.near} · ` : ''}{i.age_h} h ago · {i.max_frp} MW</small>
                    </button>
                  </li>
                ))}
              </ul>
            ) : live ? <p className="hint">No active fires detected here in the last 48 hours.</p> : null}
            <button className={`btn wide ${drawing?.kind === 'ignite' ? 'active' : ''}`} onClick={() => (drawing?.kind === 'ignite' ? stopDraw() : startDraw('A', 'ignite'))}>
              {drawing?.kind === 'ignite' ? 'Click the map to start a fire…' : '🔥 Simulate a fire: click the map'}
            </button>
            <label className="field">
              <span>Model the next <strong>{hoursAhead} h</strong></span>
              <input type="range" min={1} max={12} value={hoursAhead} onChange={(e) => setHoursAhead(+e.target.value)} />
            </label>
            <label className="field">
              <span>Fuel dryness: <strong>{dryness > 0 ? `${dryness} pts drier` : dryness < 0 ? `${-dryness} pts wetter` : 'from humidity'}</strong></span>
              <input type="range" min={-6} max={6} value={dryness} onChange={(e) => setDryness(+e.target.value)} />
            </label>
            <label className="toggle">
              <input type="checkbox" checked={windOn} onChange={(e) => setWindOn(e.target.checked)} />
              <span className="switch" aria-hidden="true" />
              <span className="toggle-text"><strong>Override wind</strong><small>Otherwise the hourly forecast is used</small></span>
            </label>
            {windOn && (
              <>
                <label className="field"><span>Wind speed: <strong>{windSpeed} km/h</strong></span><input type="range" min={0} max={90} value={windSpeed} onChange={(e) => setWindSpeed(+e.target.value)} /></label>
                <label className="field"><span>Wind from: <strong>{windDir}°</strong></span><input type="range" min={0} max={359} step={5} value={windDir} onChange={(e) => setWindDir(+e.target.value)} /></label>
              </>
            )}
          </Group>

          <Group title="Map layers & basemap">
            <div className="toggles">
              {LAYER_OPTIONS.map((l) => (
                <label key={l.id} className="toggle">
                  <input type="checkbox" checked={layersOn[l.id]} onChange={(e) => setLayersOn((o) => ({ ...o, [l.id]: e.target.checked }))} />
                  <span className="switch" aria-hidden="true" />
                  <span className="toggle-text"><strong>{l.label}</strong><small>{l.hint}</small></span>
                </label>
              ))}
            </div>
            <div className="segmented">
              {Object.entries(BASEMAPS).map(([id, b]) => (
                <button key={id} className={basemap === id ? 'on' : ''} onClick={() => setBasemap(id)}>{b.label}</button>
              ))}
            </div>
          </Group>
        </aside>

        <div className="main-col">
          <div className="map-area" ref={mapArea}>
            <div className="map-wrap" ref={mapBox}>
              <ResponderMapView
                viewState={viewState}
                onViewStateChange={setViewState}
                basemap={basemap}
                layersOn={layersOn}
                areaRing={ring}
                riskCells={risk?.history?.cells}
                riskDay={riskDay}
                land={land}
                scars={scars}
                live={live}
                sim={sim}
                focus={focus}
                draft={{ vertices, rectStart, pins: [pick.marker].filter(Boolean) }}
                drawing={drawing?.kind === 'ignite' ? 'pin' : drawing?.kind ?? null}
                onMapClick={onMapClick}
                onRectStart={beginRect}
                onRectEnd={finishRect}
                onPickIncident={pickDetection}
              />
              <Legend layersOn={layersOn} sim={sim} hasRisk={Boolean(riskDay)} />
              <MapControls viewState={viewState} setViewState={setViewState} onFit={flyToArea} fullscreenTarget={mapArea} />
              {riskDay && (
                <div className="map-day-chip" style={{ '--lvl': levelHex(riskDay.level) }}>
                  <span>{dayIdx === 0 ? 'Tomorrow' : riskDay.date}</span>
                  <strong>{riskDay.level} · {Math.round(riskDay.score)}</strong>
                  {whatIf && <em>what-if</em>}
                </div>
              )}
              {drawing && (
                <div className="map-banner">
                  {drawing.kind === 'ignite'
                    ? 'Click where the fire starts'
                    : drawing.kind === 'pin'
                      ? 'Click the map to drop the pin'
                      : drawing.kind === 'rect'
                        ? rectStart ? 'Click the opposite corner' : 'Drag a rectangle, or click its first corner'
                        : `Click to add points (${vertices.length})`}
                  <button onClick={stopDraw}>Cancel</button>
                  {drawing.kind === 'polygon' && vertices.length >= 3 && <button onClick={() => finishPolygon()}>Finish</button>}
                </div>
              )}
              {simLoading && <div className="map-status">Modelling fire spread…</div>}
              {(riskLoading && !risk) && <div className="map-status">Training the risk model…</div>}
            </div>
          </div>

          <ScopeContext.Provider value={pick.label}>
            <section className="stats-section responder" aria-label="Responder intelligence">
              <header className="stats-head">
                <h2>{isResponder ? 'Fire responder intelligence' : 'Land manager intelligence'}</h2>
                <div className="stats-scope"><span><span className="tag a">Area</span>{pick.label}</span></div>
              </header>
              <IncidentBrief sim={sim} loading={simLoading} error={simError} focus={focus} setFocus={setFocus} incident={incident} onClear={clearSim} />
              <RiskOutlook risk={risk} loading={riskLoading} error={riskError} dayIdx={dayIdx} setDayIdx={setDayIdx} scenario={whatIf} />
              <WhatIf risk={risk} scenario={scenario} setScenario={setScenario} result={whatIf} loading={whatIfLoading} />
              <LandExposure land={land} loading={landLoading} error={landError} />
              <BurnScar
                data={scars}
                loading={scarsLoading}
                error={scarsError}
                onFocus={(c) => {
                  setLayersOn((o) => ({ ...o, scars: true }))
                  setViewState((v) => ({ ...v, longitude: c.lon, latitude: c.lat, zoom: 11.5, transitionDuration: 1200, transitionInterpolator: new FlyToInterpolator() }))
                  mapArea.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                }}
              />
              <ResourcePlan risk={risk} scenario={whatIf} land={land} />
            </section>
          </ScopeContext.Provider>
          <p className="page-credits">
            Live fires: NASA FIRMS (VIIRS, MODIS NRT) · Weather: NASA POWER, Open-Meteo · Land cover: ESA WorldCover 2021 · Population: WorldPop 2020 · Terrain: AWS Terrain Tiles · Roads & places: © OpenStreetMap contributors · Basemap © Esri
          </p>
        </div>
      </div>
    </div>
  )
}
