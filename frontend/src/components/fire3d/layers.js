import { HeatmapLayer, HexagonLayer, IconLayer, LineLayer, PathLayer, PolygonLayer, ScatterplotLayer, TextLayer } from 'deck.gl'

// Classic location pin (tip at the bottom centre), used for dropped pins and cities.
const PIN_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="64" viewBox="0 0 48 64">
  <path d="M24 62C24 62 44 37 44 22A20 20 0 0 0 4 22C4 37 24 62 24 62Z" fill="#f97316" stroke="#0a4a45" stroke-width="3"/>
  <circle cx="24" cy="22" r="8" fill="#ffffff"/>
</svg>`
export const PIN_URL = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(PIN_SVG)}`
const PIN_ICON = { url: PIN_URL, width: 48, height: 64, anchorY: 64 }

const DAY = 1440 // minutes

// --- Colors -----------------------------------------------------------------

// Hexagon color by summed fire radiative power: smoulder → white-hot.
export const HEX_COLORS = [
  [92, 33, 18],
  [153, 27, 27],
  [220, 38, 38],
  [249, 115, 22],
  [251, 191, 36],
  [254, 240, 138],
]

// Point color by age (minutes since detection): new fire is yellow-white,
// then it cools through orange and red to grey ash.
export const AGE_STOPS = [
  { age: 0, color: [255, 251, 225], label: 'Now' },
  { age: 6 * 60, color: [253, 224, 71], label: '6 h' },
  { age: DAY, color: [249, 115, 22], label: '1 day' },
  { age: 2 * DAY, color: [185, 28, 28], label: '2 days' },
  { age: 4 * DAY, color: [110, 38, 30], label: '4 days' },
  { age: 7 * DAY, color: [120, 120, 120], label: 'Ash' },
]
// Side B (comparison) in blues, so it never mixes up with A's fire colours.
export const HEX_COLORS_B = [
  [23, 37, 84],
  [30, 64, 175],
  [37, 99, 235],
  [59, 130, 246],
  [147, 197, 253],
  [219, 234, 254],
]
const AGE_STOPS_B = [
  { age: 0, color: [224, 242, 254] },
  { age: 6 * 60, color: [125, 211, 252] },
  { age: DAY, color: [59, 130, 246] },
  { age: 2 * DAY, color: [37, 99, 235] },
  { age: 4 * DAY, color: [30, 58, 138] },
  { age: 7 * DAY, color: [100, 116, 139] },
]

export const POINT_WINDOW = 7 * DAY // how long a detection stays on the map
export const HEAT_WINDOW = 2 * DAY // what counts as "burning now" for the heat layer

function ageColor(age, stops = AGE_STOPS) {
  if (age <= 0) return stops[0].color
  for (let i = 1; i < stops.length; i++) {
    if (age <= stops[i].age) {
      const a = stops[i - 1], b = stops[i]
      const f = (age - a.age) / (b.age - a.age)
      return a.color.map((c, k) => Math.round(c + (b.color[k] - c) * f))
    }
  }
  return stops[stops.length - 1].color
}

const HEAT_COLORS = [
  [255, 237, 160, 0],
  [254, 178, 76],
  [253, 141, 60],
  [240, 59, 32],
  [189, 0, 38],
  [128, 0, 38],
]

// Additive blending: overlapping fires add up and glow brighter.
const ADDITIVE = {
  blend: true,
  blendColorOperation: 'add',
  blendColorSrcFactor: 'src-alpha',
  blendColorDstFactor: 'one',
  blendAlphaOperation: 'add',
  blendAlphaSrcFactor: 'one',
  blendAlphaDstFactor: 'one-minus-src-alpha',
  depthWriteEnabled: false,
}

// --- Hexagon domains --------------------------------------------------------

// HexagonLayer rescales its colors/heights to whatever data it currently has,
// which would make hexagons shrink as new fires appear. We fix the domains to
// the totals over the whole range so heights only ever grow during playback.
// Square bins of equal area are a close, cheap stand-in for the hex grid.
export function hexDomains(points, radiusM) {
  if (!points.length) return { elevation: [0, 1], color: [0, 1] }
  const side = radiusM * Math.sqrt((3 * Math.sqrt(3)) / 2) // square with the hexagon's area
  const lat0 = (points[0].position[1] * Math.PI) / 180
  const mx = 111320 * Math.cos(lat0)
  const bins = new Map()
  let maxCount = 1, maxFrp = 1
  for (const p of points) {
    const key = `${Math.floor((p.position[0] * mx) / side)}:${Math.floor((p.position[1] * 110540) / side)}`
    const b = bins.get(key) || { n: 0, frp: 0 }
    b.n += 1
    b.frp += p.frp
    bins.set(key, b)
    if (b.n > maxCount) maxCount = b.n
    if (b.frp > maxFrp) maxFrp = b.frp
  }
  return { elevation: [0, maxCount], color: [0, maxFrp] }
}

// --- Layers -----------------------------------------------------------------

// The fire type with the most detections in a hexagon (ties go to the lower id,
// so wildfire wins over agricultural, industrial, urban and uncertain).
function mainType(points) {
  const n = [0, 0, 0, 0, 0]
  for (const p of points) n[p.ftype ?? 4] += 1
  let best = 0
  for (let k = 1; k < n.length; k++) if (n[k] > n[best]) best = k
  return best
}

// By default: height = number of detections, colour = summed FRP.
// With typeColors (one [r,g,b] per fire type): height = summed FRP (fire
// intensity), colour = the hexagon's main fire type.
export function hexagonLayer({ points, radiusM, domains, elevationScale, extruded, id = 'hexagons', colors = HEX_COLORS, typeColors = null }) {
  const byType = Boolean(typeColors)
  return new HexagonLayer({
    id,
    data: points,
    getPosition: (d) => d.position,
    radius: radiusM,
    coverage: 0.88,
    extruded,
    elevationScale,
    elevationRange: [0, 1000],
    elevationDomain: byType ? domains.color : domains.elevation,
    getElevationWeight: byType ? (d) => d.frp : () => 1,
    elevationAggregation: 'SUM',
    ...(byType
      ? {
          getColorValue: mainType,
          colorScaleType: 'ordinal',
          colorDomain: typeColors.map((_, i) => i),
          colorRange: typeColors,
        }
      : {
          colorDomain: domains.color,
          colorRange: colors,
          colorScaleType: 'quantize',
          getColorWeight: (d) => d.frp,
          colorAggregation: 'SUM',
        }),
    updateTriggers: { getColorValue: byType, getElevationWeight: byType },
    opacity: byType ? 0.7 : 0.55,
    pickable: true,
    autoHighlight: true,
    highlightColor: [255, 255, 255, 90],
    material: { ambient: 0.6, diffuse: 0.6, shininess: 20 },
    transitions: { elevationScale: 400 },
  })
}

// typeColors: [r,g,b] per fire type id; when given, points are coloured by type
// instead of by age.
export function glowLayer({ points, now, id = 'glow-points', side = 'A', typeColors = null }) {
  const stops = side === 'B' ? AGE_STOPS_B : AGE_STOPS
  return new ScatterplotLayer({
    id,
    data: points,
    getPosition: (d) => d.position,
    radiusUnits: 'pixels',
    getRadius: (d) => Math.min(16, 2.5 + Math.sqrt(d.frp) * 0.7),
    radiusMinPixels: 2,
    getFillColor: (d) => {
      const age = now - d.t
      const fade = age > 4 * DAY ? 0.45 : 1 // ash stays faint
      const alpha = (d.conf === 2 ? 235 : 150) * fade
      if (typeColors) return [...(typeColors[d.ftype] ?? [200, 200, 200]), Math.max(110, alpha)]
      return [...ageColor(age, stops), alpha]
    },
    stroked: false,
    parameters: typeColors ? undefined : ADDITIVE,
    pickable: true,
    updateTriggers: { getFillColor: [now, typeColors] },
  })
}

export function heatLayer({ points, now }) {
  return new HeatmapLayer({
    id: 'heat',
    data: points,
    getPosition: (d) => d.position,
    // Fresh, strong fires weigh most; heat fades out over HEAT_WINDOW.
    getWeight: (d) => Math.sqrt(d.frp + 1) * Math.max(0, 1 - (now - d.t) / HEAT_WINDOW),
    radiusPixels: 45,
    intensity: 1.3,
    threshold: 0.04,
    colorRange: HEAT_COLORS,
    aggregation: 'SUM',
    updateTriggers: { getWeight: now },
  })
}

// Arrows pointing where the wind blows *to*, sized by speed.
export function windLayer({ wind, dayIndex, lengthM }) {
  if (!wind) return null
  const segments = []
  const maxSpeed = Math.max(10, ...wind.speed.flat().filter((v) => v != null))
  wind.points.forEach(([lon, lat], i) => {
    const speed = wind.speed[i][dayIndex]
    const from = wind.direction[i][dayIndex]
    if (speed == null || from == null) return
    const to = ((from + 180) * Math.PI) / 180
    const len = lengthM * (0.35 + 0.65 * (speed / maxSpeed))
    const mPerLon = 111320 * Math.cos((lat * Math.PI) / 180)
    const tip = [lon + (Math.sin(to) * len) / mPerLon, lat + (Math.cos(to) * len) / 110540]
    const tail = [lon - (Math.sin(to) * len) / mPerLon / 2, lat - (Math.cos(to) * len) / 110540 / 2]
    const head = (side) => {
      const a = to + Math.PI + side * 0.5
      const h = len * 0.35
      return [tip[0] + (Math.sin(a) * h) / mPerLon, tip[1] + (Math.cos(a) * h) / 110540]
    }
    const info = { speed, fromDeg: from }
    segments.push({ a: tail, b: tip, ...info }, { a: tip, b: head(1), ...info }, { a: tip, b: head(-1), ...info })
  })
  return new LineLayer({
    id: 'wind',
    data: segments,
    getSourcePosition: (d) => d.a,
    getTargetPosition: (d) => d.b,
    getColor: [125, 211, 252, 230],
    getWidth: 2.5,
    widthUnits: 'pixels',
    pickable: true,
  })
}

export const AREA_A_COLOR = [125, 211, 200]
export const AREA_B_COLOR = [96, 165, 250]

export function areaLayer(ring, { id = 'area', color = AREA_A_COLOR } = {}) {
  if (!ring) return null
  return new PolygonLayer({
    id,
    data: [{ ring }],
    getPolygon: (d) => d.ring,
    stroked: true,
    filled: true,
    getFillColor: [...color, 18],
    getLineColor: [...color, 220],
    getLineWidth: 2,
    lineWidthUnits: 'pixels',
    pickable: false,
  })
}

// What the user is drawing: the polygon so far, a rectangle being dragged,
// or the pin for a radius search.
export function draftLayers({ vertices, cursor, pins = [], rectStart }) {
  const out = []
  if (rectStart && cursor) {
    const [x1, y1] = rectStart
    const [x2, y2] = cursor
    out.push(
      new PolygonLayer({
        id: 'draft-rect',
        data: [{ ring: [[x1, y1], [x2, y1], [x2, y2], [x1, y2], [x1, y1]] }],
        getPolygon: (d) => d.ring,
        stroked: true,
        filled: true,
        getFillColor: [249, 115, 22, 40],
        getLineColor: [249, 115, 22, 230],
        getLineWidth: 2,
        lineWidthUnits: 'pixels',
      }),
    )
  }
  if (vertices?.length) {
    const path = cursor ? [...vertices, cursor] : vertices
    out.push(
      new PathLayer({
        id: 'draft-path',
        data: [{ path }],
        getPath: (d) => d.path,
        getColor: [249, 115, 22, 230],
        getWidth: 2,
        widthUnits: 'pixels',
      }),
      new ScatterplotLayer({
        id: 'draft-vertices',
        data: vertices.map((p, i) => ({ p, first: i === 0 })),
        getPosition: (d) => d.p,
        radiusUnits: 'pixels',
        getRadius: (d) => (d.first ? 7 : 5),
        getFillColor: (d) => (d.first ? [255, 255, 255] : [249, 115, 22]),
        getLineColor: [249, 115, 22],
        stroked: true,
        lineWidthUnits: 'pixels',
        getLineWidth: 2,
      }),
    )
  }
  if (pins.length) {
    out.push(
      new IconLayer({
        id: 'pin',
        data: pins,
        getPosition: (d) => d,
        getIcon: () => PIN_ICON,
        getSize: 38,
        sizeUnits: 'pixels',
        billboard: true,
      }),
    )
  }
  return out
}


// --- Hexagon comparison ------------------------------------------------------

export const HEX_PICK_COLORS = [[34, 211, 238], [232, 121, 249]] // hexagon 1 cyan, hexagon 2 magenta

// Lat/lon centre of the points' bounding box: deck.gl sizes the hex grid there.
export function hexLatRef(points) {
  if (!points.length) return 42
  let lo = Infinity, hi = -Infinity
  for (const p of points) {
    const y = p.position[1]
    if (y < lo) lo = y
    if (y > hi) hi = y
  }
  return (lo + hi) / 2
}

// The six corners of a deck.gl hexagon (pointy top, binned in Web Mercator).
export function hexRing([lon, lat], radiusM, latRef) {
  const rLon = radiusM / (111319.5 * Math.cos((latRef * Math.PI) / 180))
  const rLat = rLon * Math.cos((lat * Math.PI) / 180)
  return [0, 1, 2, 3, 4, 5].map((k) => {
    const a = (k * Math.PI) / 3
    return [+(lon + rLon * Math.sin(a)).toFixed(5), +(lat + rLat * Math.cos(a)).toFixed(5)]
  })
}

export function hexPickLayers(picks, extruded) {
  if (!picks.length) return []
  const data = picks.map((p, i) => ({ ...p, n: i + 1, color: HEX_PICK_COLORS[i] }))
  const layers = [
    new PolygonLayer({
      id: 'hex-picks',
      data,
      getPolygon: (d) => d.ring,
      stroked: true,
      filled: true,
      getFillColor: (d) => [...d.color, 45],
      getLineColor: (d) => [...d.color, 255],
      getLineWidth: 3,
      lineWidthUnits: 'pixels',
      pickable: false,
      parameters: { depthTest: !extruded ? true : false },
    }),
    new TextLayer({
      id: 'hex-pick-labels',
      data,
      getPosition: (d) => d.ring[0], // the top corner
      getText: (d) => String(d.n),
      getSize: 15,
      getColor: [10, 20, 20, 255],
      fontWeight: 800,
      background: true,
      getBackgroundColor: (d) => [...d.color, 255],
      backgroundPadding: [6, 2],
      getPixelOffset: [0, -12],
      parameters: { depthTest: false },
    }),
  ]
  if (picks.length === 2) {
    layers.unshift(
      new LineLayer({
        id: 'hex-pick-link',
        data: [{ from: picks[0].center, to: picks[1].center }],
        getSourcePosition: (d) => d.from,
        getTargetPosition: (d) => d.to,
        getColor: [255, 255, 255, 200],
        getWidth: 2,
        widthUnits: 'pixels',
        parameters: { depthTest: false },
      }),
    )
  }
  return layers
}
