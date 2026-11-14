import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FlyToInterpolator, WebMercatorViewport } from 'deck.gl'
import { api, UnauthorizedError } from '../api.js'
import { useAuth } from '../auth.jsx'
import TopBar from '../components/TopBar.jsx'
import FireMap, { BASEMAPS } from '../components/fire3d/FireMap.jsx'
import MapControls from '../components/fire3d/MapControls.jsx'
import MapLegend from '../components/fire3d/MapLegend.jsx'
import Timeline from '../components/fire3d/Timeline.jsx'
import HexCompareDialog, { HexPickBar } from '../components/fire3d/HexCompare.jsx'
import AreaPicker, { useAreaPicker } from '../components/AreaPicker.jsx'
import DateField from '../components/DateField.jsx'
import AnalyticsDashboard from '../components/analytics/AnalyticsDashboard.jsx'
import { HEAT_WINDOW, POINT_WINDOW, hexDomains, hexLatRef, hexRing } from '../components/fire3d/layers.js'
import { areaRing, boundsWidthKm, lowerBound, ringBounds, upperBound } from '../geo.js'

const DAY = 1440
const MAX_WIND_DAYS = 400
const PANEL_W_KEY = 'ignis.sidebarWidth'
const PANEL_MIN = 220
const PANEL_MAX = 460
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const fmtDay = (iso) => {
  const [y, m, d] = iso.split('-').map(Number)
  return `${d} ${MONTHS[m - 1]} ${y}`
}
const periodLabel = (a, b) => (a === b ? fmtDay(a) : `${fmtDay(a)} – ${fmtDay(b)}`)
const daysBetween = (a, b) => (a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 864e5) + 1 : 0)
const addDays = (iso, n) => new Date(Date.parse(iso) + n * 864e5).toISOString().slice(0, 10)

// Which detections the analytics dashboard uses.
const DATASETS = [
  { id: 'viirs', label: 'Use VIIRS Data only (2012 onwards)' },
  { id: 'harmonized', label: 'Use Harmonized (MODIS+VIIRS) Data (2003 - Present)' },
]

const LAYER_OPTIONS = [
  { id: 'points', label: 'Glowing fires', hint: 'Sized by FRP, colored by age' },
  { id: 'heat', label: 'Heat', hint: 'Burning at the current time' },
  { id: 'wind', label: 'Wind', hint: 'Daily direction and max speed' },
  { id: 'nasa', label: 'NASA image of the day', hint: 'MODIS / VIIRS true colour for the day on the timeline: smoke, burn scars, clouds' },
]

// NASA GIBS true-colour image date for the timeline day (MODIS Terra before
// NOAA-20 VIIRS existed; never today, whose image is still incomplete).
function nasaImageDate(t0, now) {
  if (!t0) return null
  const day = new Date(Date.parse(t0.slice(0, 10)) + Math.floor(now / DAY) * 864e5)
  const latest = new Date(Date.now() - 864e5)
  return (day > latest ? latest : day).toISOString().slice(0, 10)
}

// A titled, collapsible box in the sidebar.
function Group({ title, children, defaultOpen = true }) {
  return (
    <details className="panel-group" open={defaultOpen}>
      <summary>{title}</summary>
      <div className="panel-group-body">{children}</div>
    </details>
  )
}

export default function ScientistMap() {
  const { session, logout } = useAuth()
  const token = session.token
  const mapBox = useRef(null)
  const mapArea = useRef(null) // map + timeline, for fullscreen

  const [meta, setMeta] = useState(null)
  const [panelOpen, setPanelOpen] = useState(false) // phones: filters sheet
  // Desktop sidebar: drag its edge to resize, or collapse it. Width is remembered per browser.
  const [panelW, setPanelW] = useState(() => {
    try {
      return Number(localStorage.getItem(PANEL_W_KEY)) || 272
    } catch {
      return 272
    }
  })
  const [panelCollapsed, setPanelCollapsed] = useState(false)

  function startResize(e) {
    e.preventDefault()
    const left = e.currentTarget.parentElement.getBoundingClientRect().left
    let w = panelW
    const move = (ev) => {
      w = Math.round(Math.min(PANEL_MAX, Math.max(PANEL_MIN, ev.clientX - left)))
      setPanelW(w)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      document.body.classList.remove('resizing')
      try {
        localStorage.setItem(PANEL_W_KEY, String(w))
      } catch {
        /* storage unavailable: width just isn't remembered */
      }
    }
    document.body.classList.add('resizing')
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  // Areas: A is the selection; B (comparison) offers exactly the same tools.
  const pickA = useAreaPicker(meta, { regionId: 'italy' })
  const pickB = useAreaPicker(meta, { regionId: 'sicilia' })
  const area = pickA.area

  // Map drawing is shared, so it records which side (A or B) it is drawing for.
  const [drawing, setDrawing] = useState(null) // { slot: 'A' | 'B', kind: 'polygon' | 'rect' | 'pin' }
  const [vertices, setVertices] = useState([])
  const [rectStart, setRectStart] = useState(null)
  const rectStartRef = useRef(null) // read synchronously when a drag ends

  // Dates
  const [dateMode, setDateMode] = useState('range') // 'range' | 'day'
  const [day, setDay] = useState(null)
  const [start, setStart] = useState(null)
  const [end, setEnd] = useState(null)
  const [from, to] = dateMode === 'day' ? [day, day] : [start, end]
  const hasDates = Boolean(from && to && from <= to)

  // Comparison: B can differ from A by area, by dates, or both (each switch is independent).
  const [cmpArea, setCmpArea] = useState(false)
  const [cmpPeriod, setCmpPeriod] = useState(false)
  const comparing = cmpArea || cmpPeriod
  const [cmpDay, setCmpDay] = useState(null)
  const [cmpStart, setCmpStart] = useState(null)
  const [cmpEnd, setCmpEnd] = useState(null)
  // B's dates follow A's kind: a single day against a single day, a range against an equally long range.
  const [bFrom, bTo] = !cmpPeriod ? [from, to] : dateMode === 'day' ? [cmpDay, cmpDay] : [cmpStart, cmpEnd]
  const daysA = daysBetween(from, to)
  const daysB = daysBetween(bFrom, bTo)
  const periodError =
    cmpPeriod && dateMode === 'range' && hasDates && bFrom && bTo && daysA !== daysB
      ? `Choose equal periods: A has ${daysA} days, B has ${daysB}.`
      : null

  // Which of the 11 analytics cases the selection is. "No area" means Italy as a
  // whole (the full dataset); "no dates" means all available history.
  const aIsAll = pickA.mode === 'place' && pickA.regionId === 'italy' && !pickA.city
  const bPeriodReady = cmpPeriod && hasDates && Boolean(bFrom && bTo) && !periodError
  const caseId = (() => {
    const oneDay = dateMode === 'day'
    if (cmpArea && cmpPeriod) return bPeriodReady ? (oneDay ? 10 : 11) : null
    if (cmpPeriod) return bPeriodReady ? (oneDay ? 8 : 9) : null
    if (cmpArea) return !hasDates ? 5 : oneDay ? 6 : 7
    if (aIsAll) return hasDates ? 2 : null
    return !hasDates ? 1 : oneDay ? 3 : 4
  })()
  const analyticsNote0 = periodError
    ? `Comparison paused: ${periodError}`
    : cmpPeriod && !hasDates
      ? "Choose A's dates first; then pick B's dates to compare periods."
      : cmpPeriod && !(bFrom && bTo)
        ? "Choose B's dates to compare periods."
        : null

  // Analytics shown below the timeline
  const [dataset, setDataset] = useState('harmonized') // 'harmonized' | 'viirs'
  const viirsStart = meta?.viirs_start
  // VIIRS-only analytics cannot cover periods that end before the sensor started.
  const viirsTooEarly =
    dataset === 'viirs' && viirsStart && hasDates && ((to && to < viirsStart) || (caseId >= 8 && bTo && bTo < viirsStart))
  const analyticsNote = viirsTooEarly
    ? `VIIRS-only analytics start on ${viirsStart}. Pick dates from then on, or switch to harmonized data.`
    : analyticsNote0
  const [analytics, setAnalytics] = useState(null)
  const [analyticsLoading, setAnalyticsLoading] = useState(false)
  const [analyticsError, setAnalyticsError] = useState(null)

  // Data + playback
  const [data, setData] = useState(null)
  const [dataB, setDataB] = useState(null) // side B's fires while comparing
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [now, setNow] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(DAY)

  // Display
  const [layersOn, setLayersOn] = useState({ hexagons: true, points: true, heat: true, wind: false, nasa: false })
  const [csvBusy, setCsvBusy] = useState(false)
  const fmtInt = (n) => Number(n || 0).toLocaleString('en-US')
  // Every hotspot of the current search (area + dates), straight from the server.
  const downloadHotspots = async () => {
    if (!area || !mapFrom) return
    setCsvBusy(true)
    try {
      const res = await fetch('/api/hotspots.csv', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ area, start: mapFrom, end: mapTo, dataset }),
      })
      if (!res.ok) throw new Error(String(res.status))
      const blob = await res.blob()
      const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || 'ignis-hotspots.csv'
      const url = URL.createObjectURL(blob)
      const el = document.createElement('a')
      el.href = url
      el.download = name
      el.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch {
      setError('Could not download the hotspots.')
    } finally {
      setCsvBusy(false)
    }
  }
  // Fire types: colour points by type and hide the types you do not want to see.
  const [colorByType, setColorByType] = useState(true)
  const [hiddenTypes, setHiddenTypes] = useState(() => new Set())
  const [basemap, setBasemap] = useState('satellite')
  // Opens flat (2D); the 3D control tilts it.
  const [viewState, setViewState] = useState({ longitude: 12.5, latitude: 41.9, zoom: 5, pitch: 0, bearing: 0 })
  const [wind, setWind] = useState(null)
  const [windNote, setWindNote] = useState(null)

  const handleError = useCallback(
    (e) => {
      if (e.name === 'AbortError') return
      if (e instanceof UnauthorizedError) logout()
      else setError(e.message.replace(/^\d+ /, ''))
    },
    [logout],
  )

  useEffect(() => {
    api('/meta', { token }).then(setMeta).catch(handleError)
  }, [token, handleError])

  const ring = useMemo(() => areaRing(area), [area])
  const boundsA = useMemo(() => (ring ? ringBounds(ring) : null), [ring])
  const widthKm = boundsA ? boundsWidthKm(boundsA) : 1000
  const ringB = useMemo(() => (cmpArea ? areaRing(pickB.area) : null), [cmpArea, pickB.area])
  // When comparing areas, frame both A and B.
  const bounds = useMemo(() => {
    if (!boundsA || !ringB) return boundsA
    const b = ringBounds(ringB)
    return [Math.min(boundsA[0], b[0]), Math.min(boundsA[1], b[1]), Math.max(boundsA[2], b[2]), Math.max(boundsA[3], b[3])]
  }, [boundsA, ringB])

  const flyToArea = useCallback(() => {
    if (!bounds || !mapBox.current) return
    const { clientWidth: width, clientHeight: height } = mapBox.current
    if (width < 120 || height < 80) return // not laid out yet (fitBounds asserts on a tiny box)
    const vp = new WebMercatorViewport({ width, height })
    const pad = Math.min(24, width / 10, height / 10)
    const { longitude, latitude, zoom } = vp.fitBounds([[bounds[0], bounds[1]], [bounds[2], bounds[3]]], {
      padding: { top: pad, bottom: pad, left: pad + 44, right: pad }, // left: map controls
    })
    setViewState((v) => ({ ...v, longitude, latitude, zoom, transitionDuration: 900, transitionInterpolator: new FlyToInterpolator() }))
  }, [bounds])

  // Fly to area A whenever it changes.
  useEffect(flyToArea, [flyToArea])

  // Load detections for the map (area A, period A). With an area but no dates
  // (cases 1 and 5) the map shows the whole history.
  const [mapFrom, mapTo] = hasDates ? [from, to] : (caseId === 1 || caseId === 5) && meta ? [meta.start, meta.end] : [null, null]
  useEffect(() => {
    if (!area || !mapFrom) {
      setData(null)
      setPlaying(false)
      return
    }
    const ctrl = new AbortController()
    const t = setTimeout(() => {
      setLoading(true)
      setError(null)
      api('/detections', { token, method: 'POST', body: { area, start: mapFrom, end: mapTo }, signal: ctrl.signal })
        .then((d) => {
          setPlaying(false)
          setData(d)
          if (d.n_days <= 3) setSpeed(60) // a single day plays hour by hour
          setNow(d.n_days * DAY) // show the whole period first; press play to watch it unfold
        })
        .catch(handleError)
        .finally(() => !ctrl.signal.aborted && setLoading(false))
    }, 300)
    return () => {
      clearTimeout(t)
      ctrl.abort()
    }
  }, [area, mapFrom, mapTo, token, handleError])

  // One analytics request per selection: side A, plus side B when comparing
  // (B swaps in its own area and/or dates).
  const analyticsBody = useMemo(() => {
    if (!caseId || !area || viirsTooEarly) return null
    const side = (ar, s0, s1) => ({ area: ar, ...(s0 && s1 ? { start: s0, end: s1 } : {}) })
    const body = { a: side(caseId === 2 ? null : area, hasDates ? from : null, to) }
    if (caseId >= 5) body.b = side(cmpArea ? pickB.area : area, hasDates ? bFrom : null, bTo)
    body.dataset = dataset
    return JSON.stringify(body)
  }, [caseId, area, hasDates, from, to, cmpArea, pickB.area, bFrom, bTo, dataset, viirsTooEarly])

  // Environmental drivers: side A's area (Italy when none) and period.
  const driversQuery = useMemo(() => {
    if (!caseId || !area) return null
    return { area: caseId === 2 ? null : area, ...(hasDates ? { start: from, end: to } : {}) }
  }, [caseId, area, hasDates, from, to])

  useEffect(() => {
    if (!analyticsBody) {
      setAnalytics(null)
      return
    }
    const ctrl = new AbortController()
    const t = setTimeout(() => {
      setAnalyticsLoading(true)
      setAnalyticsError(null)
      api('/analytics', { token, method: 'POST', body: JSON.parse(analyticsBody), signal: ctrl.signal })
        .then(setAnalytics)
        .catch((e) => e.name !== 'AbortError' && setAnalyticsError('Could not load analytics.'))
        .finally(() => !ctrl.signal.aborted && setAnalyticsLoading(false))
    }, 350)
    return () => {
      clearTimeout(t)
      ctrl.abort()
    }
  }, [analyticsBody, token])

  // Side B's fires for the map while comparing. B plays on the same timeline,
  // aligned by day number (day 1 of A with day 1 of B).
  const areaB = cmpArea ? pickB.area : area
  const [mapFromB, mapToB] = !caseId || caseId < 5 ? [null, null] : hasDates ? [bFrom, bTo] : meta ? [meta.start, meta.end] : [null, null]
  useEffect(() => {
    if (!areaB || !mapFromB || !mapToB) {
      setDataB(null)
      return
    }
    const ctrl = new AbortController()
    const t = setTimeout(() => {
      api('/detections', { token, method: 'POST', body: { area: areaB, start: mapFromB, end: mapToB }, signal: ctrl.signal })
        .then(setDataB)
        .catch(handleError)
    }, 300)
    return () => {
      clearTimeout(t)
      ctrl.abort()
    }
  }, [areaB, mapFromB, mapToB, token, handleError])

  // Wind, only while the layer is on.
  useEffect(() => {
    setWind(null)
    setWindNote(null)
    if (!layersOn.wind || !area || !hasDates) return
    if (daysBetween(from, to) > MAX_WIND_DAYS) {
      setWindNote(`Wind is available for periods up to ${MAX_WIND_DAYS} days.`)
      return
    }
    const ctrl = new AbortController()
    setWindNote('Loading wind…')
    api('/wind', { token, method: 'POST', body: { area, start: from, end: to }, signal: ctrl.signal })
      .then((w) => {
        setWind(w)
        setWindNote(null)
      })
      .catch((e) => e.name !== 'AbortError' && setWindNote(e.message.replace(/^\d+ /, '').replace(/^\{"detail":"(.*)"\}$/, '$1')))
    return () => ctrl.abort()
  }, [layersOn.wind, area, from, to, hasDates, token])

  // Points as objects once per load; `ts` is sorted ascending (minutes from t0).
  const { points, ts, typeCounts } = useMemo(() => {
    if (!data) return { points: [], ts: [], typeCounts: {} }
    const c = data.cols
    const typeCounts = {}
    const pts = []
    c.t.forEach((t, i) => {
      const ftype = c.ftype?.[i] ?? 4
      typeCounts[ftype] = (typeCounts[ftype] || 0) + 1
      if (hiddenTypes.has(ftype)) return
      pts.push({ position: [c.lon[i], c.lat[i]], t, frp: c.frp[i], conf: c.conf[i], sensor: c.sensor[i], ftype })
    })
    return { points: pts, ts: pts.map((p) => p.t), typeCounts }
  }, [data, hiddenTypes])
  const fireTypes = meta?.fire_types
  const typeColors = useMemo(
    () => (colorByType && fireTypes ? fireTypes.map((t) => [1, 3, 5].map((k) => parseInt(t.color.slice(k, k + 2), 16))) : null),
    [colorByType, fireTypes],
  )

  const { points: pointsB, ts: tsB } = useMemo(() => {
    if (!dataB) return { points: [], ts: [] }
    const c = dataB.cols
    const pts = c.t.map((t, i) => ({ position: [c.lon[i], c.lat[i]], t, frp: c.frp[i], conf: c.conf[i], sensor: c.sensor[i] }))
    return { points: pts, ts: c.t }
  }, [dataB])

  const radiusM = Math.min(12000, Math.max(400, (widthKm / 70) * 1000))
  const hex = useMemo(
    () => ({ radiusM, domains: hexDomains(points, radiusM), elevationScale: widthKm * 0.12 }),
    [points, radiusM, widthKm],
  )

  // Hexagons grow day by day (re-aggregating every frame would be wasteful).
  const hexEnd = upperBound(ts, (Math.floor(now / DAY) + 1) * DAY - 1)
  const cumulative = useMemo(() => points.slice(0, hexEnd), [points, hexEnd])

  const nowIdx = upperBound(ts, now)
  const recentStart = lowerBound(ts, now - POINT_WINDOW)
  const heatStart = lowerBound(ts, now - HEAT_WINDOW)
  const recent = useMemo(() => points.slice(recentStart, nowIdx), [points, recentStart, nowIdx])
  const heatPoints = useMemo(() => points.slice(heatStart, nowIdx), [points, heatStart, nowIdx])

  const hexEndB = upperBound(tsB, (Math.floor(now / DAY) + 1) * DAY - 1)
  const nowIdxB = upperBound(tsB, now)
  const recentStartB = lowerBound(tsB, now - POINT_WINDOW)
  const cumulativeB = useMemo(() => pointsB.slice(0, hexEndB), [pointsB, hexEndB])
  const recentB = useMemo(() => pointsB.slice(recentStartB, nowIdxB), [pointsB, recentStartB, nowIdxB])
  const hexB = useMemo(() => ({ ...hex, domains: hexDomains(pointsB, radiusM) }), [hex, pointsB, radiusM])
  const showB = Boolean(dataB && caseId >= 5)

  // --- Hexagon comparison: click up to two hexagons --------------------------

  const [hexPicks, setHexPicks] = useState([])
  const [hexResult, setHexResult] = useState(null)
  const [hexLoading, setHexLoading] = useState(false)
  const [hexError, setHexError] = useState(null)
  const [hexOpen, setHexOpen] = useState(false) // the comparison dialog
  const [hexRetry, setHexRetry] = useState(0)
  const latRef = useMemo(() => hexLatRef(cumulative), [cumulative])

  // First click picks hexagon 1 (a bar on the map says so); the second click
  // opens the comparison dialog. Clicking a picked hexagon again drops it, and
  // a third pick replaces hexagon 2.
  function pickHex({ center }) {
    const same = hexPicks.findIndex((p) => Math.hypot(p.center[0] - center[0], p.center[1] - center[1]) < 1e-6)
    let next
    if (same >= 0) next = hexPicks.filter((_, i) => i !== same)
    else {
      const pick = { center: [+center[0].toFixed(5), +center[1].toFixed(5)], ring: hexRing(center, radiusM, latRef) }
      next = hexPicks.length < 2 ? [...hexPicks, pick] : [hexPicks[0], pick]
    }
    setHexPicks(next)
    setHexOpen(next.length === 2)
  }

  const removeHex = useCallback((k) => setHexPicks((cur) => cur.filter((_, i) => i !== k)), [])
  const clearHexes = useCallback(() => {
    setHexPicks([])
    setHexOpen(false)
  }, [])
  const closeHexDialog = useCallback(() => setHexOpen(false), [])
  useEffect(() => {
    if (!hexPicks.length) setHexOpen(false)
  }, [hexPicks.length])

  // New fires (area or period) mean a new hex grid: start over.
  useEffect(() => setHexPicks([]), [data])

  const hexBody = useMemo(
    () => (hexPicks.length && mapFrom ? JSON.stringify({ cells: hexPicks.map((p) => p.ring), start: mapFrom, end: mapTo, retry: hexRetry }) : null),
    [hexPicks, mapFrom, mapTo, hexRetry],
  )
  const hexReady = hexResult?.hexagons?.length === hexPicks.length && !hexLoading
  useEffect(() => {
    if (!hexBody) {
      setHexResult(null)
      return
    }
    const ctrl = new AbortController()
    setHexLoading(true)
    setHexError(null)
    const { retry: _, ...body } = JSON.parse(hexBody)
    // Two steps: the fire and burnt-area data is local and instant, so show it
    // first; terrain and land cover (remote reads, a few seconds) fill in after.
    let full = false
    api('/hexcompare', { token, method: 'POST', body: { ...body, quick: true }, signal: ctrl.signal })
      .then((r) => {
        if (!full) {
          setHexResult(r)
          setHexLoading(false)
        }
      })
      .catch(() => {}) // the full request below reports errors
    api('/hexcompare', { token, method: 'POST', body, signal: ctrl.signal })
      .then((r) => {
        full = true
        setHexResult(r)
      })
      .catch((e) => {
        if (e.name === 'AbortError') return
        if (e instanceof UnauthorizedError) return handleError(e)
        let msg = e.message.replace(/^\d+ /, '')
        try { msg = JSON.parse(msg).detail || msg } catch { /* plain text */ }
        setHexError(typeof msg === 'string' ? msg : 'Comparison unavailable')
      })
      .finally(() => !ctrl.signal.aborted && setHexLoading(false))
    return () => ctrl.abort()
  }, [hexBody, token, handleError])

  // --- Drawing on the map (for A or B) ----------------------------------------

  const target = drawing?.slot === 'B' ? pickB : pickA

  function startDraw(slot, kind) {
    setVertices([])
    rectStartRef.current = null
    setRectStart(null)
    setDrawing({ slot, kind })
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
    target.setPolygon(vs.map(([x, y]) => [+x.toFixed(4), +y.toFixed(4)]))
    stopDraw()
  }

  // Rectangle: drag across the map, or click two opposite corners.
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
    target.setPolygon([[w, so], [e, so], [e, n], [w, n]])
    stopDraw()
  }

  function onMapClick([lon, lat]) {
    if (!drawing) return
    if (drawing.kind === 'pin') {
      target.setPin([+lon.toFixed(4), +lat.toFixed(4)])
      stopDraw()
    } else if (drawing.kind === 'rect') {
      if (rectStartRef.current) finishRect([lon, lat])
      else beginRect([lon, lat])
    } else {
      // A click near the first vertex closes the shape.
      const tolDeg = (360 / (256 * 2 ** viewState.zoom)) * 12
      const first = vertices[0]
      if (vertices.length >= 3 && Math.hypot(lon - first[0], lat - first[1]) < tolDeg) finishPolygon()
      else setVertices((v) => [...v, [lon, lat]])
    }
  }

  const pickerProps = {
    meta,
    drawing,
    vertices,
    onDraw: startDraw,
    onFinish: () => finishPolygon(),
    onUndo: () => setVertices((v) => v.slice(0, -1)),
    onCancel: stopDraw,
  }

  // Plain-language names for the statistics header.
  const aArea = caseId === 2 ? 'All areas (Italy)' : pickA.label
  const bArea = cmpArea ? pickB.label : pickA.label
  const aPeriod = hasDates ? periodLabel(from, to) : 'all history'
  const bPeriod = hasDates && bFrom && bTo ? periodLabel(bFrom, bTo) : 'all history'
  const labels = {
    a: `${aArea} · ${aPeriod}`,
    b: comparing ? `${bArea} · ${bPeriod}` : null,
    aArea,
    dataset: DATASETS.find((d) => d.id === dataset).label,
    // Short names for sentences: whatever differs between A and B.
    aShort: cmpArea && cmpPeriod ? `${aArea} (${aPeriod})` : cmpPeriod ? aPeriod : aArea,
    bShort: cmpArea && cmpPeriod ? `${bArea} (${bPeriod})` : cmpPeriod ? bPeriod : bArea,
  }

  function clearDates() {
    setDay(null)
    setStart(null)
    setEnd(null)
    setCmpDay(null)
    setCmpStart(null)
    setCmpEnd(null)
  }

  return (
    <div className="app-shell scroll-page">
      <TopBar>
        <button className="btn ghost only-mobile" onClick={() => setPanelOpen((o) => !o)}>
          {panelOpen ? 'Map' : 'Filters'}
        </button>
      </TopBar>

      <div className={`workspace ${panelCollapsed ? 'panel-collapsed' : ''}`} style={{ '--panel-w': `${panelW}px` }}>
        <aside className={`panel ${panelOpen ? 'open' : ''}`}>
          <Group title="Type of analytics">
            <div className="radio-cards" role="radiogroup" aria-label="Type of analytics">
              {DATASETS.map((d) => (
                <label key={d.id} className={`radio-card ${dataset === d.id ? 'on' : ''}`}>
                  <input type="radio" name="dataset" value={d.id} checked={dataset === d.id} onChange={() => setDataset(d.id)} />
                  <span className="radio-dot" aria-hidden="true" />
                  <span className="toggle-text">
                    <strong>{d.label}</strong>
                  </span>
                </label>
              ))}
            </div>
          </Group>

          <Group title="Area of interest">
            <AreaPicker picker={pickA} slot="A" {...pickerProps} />
            <div className="compare-block">
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={cmpArea}
                  onChange={(e) => {
                    if (!e.target.checked && drawing?.slot === 'B') stopDraw()
                    setCmpArea(e.target.checked)
                  }}
                />
                <span className="switch" aria-hidden="true" />
                <span className="toggle-text">
                  <strong>Compare with another area</strong>
                  <small>Choose area B the same ways; it is outlined in blue</small>
                </span>
              </label>
              {cmpArea && <AreaPicker picker={pickB} slot="B" {...pickerProps} />}
            </div>
          </Group>

          <Group title="Dates">
            <div className="segmented">
              <button className={dateMode === 'range' ? 'on' : ''} onClick={() => setDateMode('range')}>Date range</button>
              <button className={dateMode === 'day' ? 'on' : ''} onClick={() => setDateMode('day')}>Single day</button>
            </div>
            {dateMode === 'day' ? (
              <DateField label="Date" value={day} min={meta?.start} max={meta?.end} onChange={setDay} />
            ) : (
              <>
                <DateField label="From" value={start} min={meta?.start} max={end || meta?.end} onChange={setStart} />
                <DateField label="To" value={end} min={start || meta?.start} max={meta?.end} onChange={setEnd} />
              </>
            )}
            {(day || start || end || cmpDay || cmpStart || cmpEnd) && (
              <button className="btn wide" onClick={clearDates}>Clear dates</button>
            )}
            {!hasDates && (
              <p className="hint">
                {aIsAll && !cmpArea
                  ? `Choose ${dateMode === 'day' ? 'a date' : 'dates'}, or pick an area, to load fires and analytics.`
                  : 'No dates chosen: the map and analytics use all available history.'}
              </p>
            )}
            <div className="compare-block">
              <label className="toggle">
                <input type="checkbox" checked={cmpPeriod} onChange={(e) => setCmpPeriod(e.target.checked)} />
                <span className="switch" aria-hidden="true" />
                <span className="toggle-text">
                  <strong>Compare with other dates</strong>
                  <small>{dateMode === 'day' ? 'Pick another single day' : daysA ? `Pick another range of ${daysA} days` : 'Pick another range of the same length'}</small>
                </span>
              </label>
              {cmpPeriod &&
                (dateMode === 'day' ? (
                  <DateField label="B date" value={cmpDay} min={meta?.start} max={meta?.end} onChange={setCmpDay} />
                ) : (
                  <>
                    <DateField label="B from" value={cmpStart} min={meta?.start} max={cmpEnd || meta?.end} onChange={setCmpStart} />
                    <DateField label="B to" value={cmpEnd} min={cmpStart || meta?.start} max={meta?.end} onChange={setCmpEnd} />
                    {periodError && (
                      <div className="period-error" role="alert">
                        <p>{periodError}</p>
                        <button className="btn" onClick={() => setCmpEnd(addDays(cmpStart, daysA - 1) > meta.end ? meta.end : addDays(cmpStart, daysA - 1))}>
                          Make B {daysA} days from its start
                        </button>
                      </div>
                    )}
                  </>
                ))}
            </div>
          </Group>

          <Group title="Layers & basemap">
            <div className="toggles">
              {LAYER_OPTIONS.map((l) => (
                <label key={l.id} className="toggle">
                  <input
                    type="checkbox"
                    checked={layersOn[l.id]}
                    onChange={(e) => setLayersOn((o) => ({ ...o, [l.id]: e.target.checked }))}
                  />
                  <span className="switch" aria-hidden="true" />
                  <span className="toggle-text">
                    <strong>{l.label}</strong>
                    <small>{l.hint}</small>
                  </span>
                </label>
              ))}
            </div>
            {layersOn.wind && windNote && <p className="hint warn">{windNote}</p>}
            {fireTypes && (
              <div className="ft-filter">
                <label className="toggle">
                  <input type="checkbox" checked={colorByType} onChange={(e) => setColorByType(e.target.checked)} />
                  <span className="switch" aria-hidden="true" />
                  <span className="toggle-text"><strong>Colour fires by type</strong><small>Otherwise coloured by age</small></span>
                </label>
                <span className="field-label">Show fire types</span>
                {fireTypes.map((t) => (
                  <label key={t.key} className="ft-check">
                    <input
                      type="checkbox"
                      checked={!hiddenTypes.has(t.id)}
                      onChange={(e) =>
                        setHiddenTypes((h) => {
                          const n = new Set(h)
                          if (e.target.checked) n.delete(t.id)
                          else n.add(t.id)
                          return n
                        })
                      }
                    />
                    <i style={{ background: t.color }} />
                    <span>{t.label}</span>
                    {data && <small>{(typeCounts[t.id] || 0).toLocaleString()}</small>}
                  </label>
                ))}
              </div>
            )}
            <div className="segmented">
              {Object.entries(BASEMAPS).map(([id, b]) => (
                <button key={id} className={basemap === id ? 'on' : ''} onClick={() => setBasemap(id)}>{b.label}</button>
              ))}
            </div>
          </Group>
        </aside>

        <div
          className="panel-resizer"
          onPointerDown={panelCollapsed ? undefined : startResize}
          onDoubleClick={() => {
            setPanelW(272)
            try {
              localStorage.removeItem(PANEL_W_KEY)
            } catch {
              /* nothing saved to reset */
            }
          }}
          title={panelCollapsed ? '' : 'Drag to resize · double-click to reset'}
        >
          <button
            className="panel-toggle"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => setPanelCollapsed((c) => !c)}
            aria-label={panelCollapsed ? 'Show sidebar' : 'Hide sidebar'}
            title={panelCollapsed ? 'Show sidebar' : 'Hide sidebar'}
          >
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
              <path d={panelCollapsed ? 'M9 5l7 7-7 7' : 'M15 5l-7 7 7 7'} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>

        <div className="main-col">
          <div className="map-area" ref={mapArea}>
            <div className="map-wrap" ref={mapBox}>
              <FireMap
                viewState={viewState}
                onViewStateChange={setViewState}
                basemap={basemap}
                layersOn={layersOn}
                nasaDate={layersOn.nasa ? nasaImageDate(data?.t0, now) : null}
                cumulative={cumulative}
                recent={recent}
                heatPoints={heatPoints}
                now={now}
                t0={data?.t0}
                hex={hex}
                wind={wind}
                windDay={Math.min((wind?.dates.length ?? 1) - 1, Math.floor(now / DAY))}
                windLengthM={(widthKm * 1000) / 11}
                areaRingCoords={ring}
                compareRingCoords={ringB}
                typeColors={typeColors}
                fireTypes={fireTypes}
                sideB={showB ? { cumulative: cumulativeB, recent: recentB, hex: hexB, t0: dataB.t0 } : null}
                draft={{
                  vertices,
                  rectStart,
                  pins: [pickA.marker, cmpArea && pickB.marker].filter(Boolean),
                }}
                drawing={drawing?.kind ?? null}
                hexPicks={hexPicks}
                onHexPick={layersOn.hexagons ? pickHex : null}
                onMapClick={onMapClick}
                onRectStart={beginRect}
                onRectEnd={finishRect}
              />

              <MapLegend
                hexTip={Boolean(data && layersOn.hexagons)}
                showWind={layersOn.wind}
                showCompareArea={Boolean(ringB)}
                showFiresB={showB}
                fireTypes={colorByType && fireTypes ? fireTypes.map((t) => ({ ...t, hidden: hiddenTypes.has(t.id) })) : null}
              />
              <MapControls viewState={viewState} setViewState={setViewState} onFit={flyToArea} fullscreenTarget={mapArea} />

              {drawing && (
                <div className={`map-banner ${drawing.slot === 'B' ? 'for-b' : ''}`}>
                  {cmpArea && <b>Area {drawing.slot}:</b>}
                  {drawing.kind === 'pin'
                    ? 'Click the map to drop the pin'
                    : drawing.kind === 'rect'
                      ? rectStart ? 'Click the opposite corner' : 'Drag a rectangle, or click its first corner'
                      : `Click to add points (${vertices.length})`}
                  {drawing.kind === 'polygon' && vertices.length > 0 && <button onClick={() => setVertices((v) => v.slice(0, -1))}>Undo</button>}
                  <button onClick={stopDraw}>Cancel</button>
                  {drawing.kind === 'polygon' && vertices.length >= 3 && <button onClick={() => finishPolygon()}>Finish</button>}
                </div>
              )}
              {hexPicks.length > 0 && !hexOpen && (
                <HexPickBar
                  picks={hexPicks}
                  places={hexReady ? hexResult.hexagons.map((h) => h.place) : []}
                  onOpen={() => setHexOpen(true)}
                  onClear={clearHexes}
                />
              )}
              {hexPicks.length > 0 && hexOpen && (
                <HexCompareDialog
                  picks={hexPicks}
                  result={hexResult}
                  loading={hexLoading}
                  error={hexError}
                  onRemove={removeHex}
                  onClear={clearHexes}
                  onClose={closeHexDialog}
                  onRetry={() => setHexRetry((n) => n + 1)}
                />
              )}
              {!area && !drawing && (pickA.mode === 'polygon' || pickA.mode === 'radius') && (
                <div className="map-status">
                  {pickA.mode === 'polygon' ? 'Draw your polygon or rectangle to load its fires' : 'Drop a pin to load the fires around it'}
                </div>
              )}
              {loading && <div className="map-status">Loading fires…</div>}
              {error && <div className="map-status error" onClick={() => setError(null)}>{error}</div>}
            </div>

            {data && (
              <Timeline
                t0={data.t0}
                nDays={data.n_days}
                daily={data.daily}
                now={now}
                setNow={setNow}
                playing={playing}
                setPlaying={setPlaying}
                speed={speed}
                setSpeed={setSpeed}
              />
            )}
            {data && (
              <div className="hotspot-download">
                <span>
                  {fmtInt(data.summary.detections)} hotspots in this search
                  {layersOn.nasa && <> · NASA image: {nasaImageDate(data.t0, now)}</>}
                </span>
                <button className="btn" disabled={csvBusy} onClick={downloadHotspots}>
                  {csvBusy ? 'Preparing…' : 'Download hotspots (CSV)'}
                </button>
              </div>
            )}
          </div>

          <AnalyticsDashboard
            caseId={caseId}
            data={caseId && analytics && (caseId < 5 || analytics.b) ? analytics : null}
            labels={labels}
            loading={analyticsLoading}
            error={analyticsError}
            note={analyticsNote}
            fireTypeRules={meta?.fire_type_rules}
            fireTypeCheck={meta?.fire_type_summary?.effis_check}
            driversQuery={driversQuery}
            token={token}
          />
          <p className="page-credits">
            Basemap: imagery © Esri, Maxar · tiles © Esri, HERE, Garmin, © OpenStreetMap contributors · Fire data: NASA FIRMS (MODIS, VIIRS) · Wind: Open-Meteo
          </p>
        </div>
      </div>
    </div>
  )
}
