import { useEffect, useMemo, useRef, useState } from 'react'
import DeckGL from '@deck.gl/react'
import { BitmapLayer, IconLayer, PathLayer, PolygonLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers'
import { TerrainLayer, TileLayer } from '@deck.gl/geo-layers'
import { PathStyleExtension, _TerrainExtension as TerrainExtension } from '@deck.gl/extensions'
import { Map } from 'react-map-gl/maplibre'
import { BASEMAPS } from '../fire3d/FireMap.jsx'
import { PIN_URL, draftLayers } from '../fire3d/layers.js'
import { circleRing } from '../../geo.js'

const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services'
const IMAGERY = `${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`

// Bright, full-detail satellite with roads and place names: Esri imagery goes
// down to ~30 cm pixels (zoom 19) over most of Italy.
const SHARP_STYLE = {
  version: 8,
  sources: {
    imagery: { type: 'raster', tiles: [IMAGERY], tileSize: 256, maxzoom: 19, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' },
    roads: { type: 'raster', tiles: [`${ESRI}/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}`], tileSize: 256, maxzoom: 19 },
    labels: { type: 'raster', tiles: [`${ESRI}/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`], tileSize: 256, maxzoom: 19 },
  },
  layers: [
    { id: 'imagery', type: 'raster', source: 'imagery' },
    { id: 'roads', type: 'raster', source: 'roads', paint: { 'raster-opacity': 0.75 } },
    { id: 'labels', type: 'raster', source: 'labels' },
  ],
}
const BLANK_STYLE = { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#0b1f1d' } }] }

export const FARM_VIEWS = {
  sharp: { label: 'Satellite' },
  terrain: { label: '3D terrain' },
  dark: { label: 'Dark' },
}

// NASA's true-colour picture of the day (VIIRS on NOAA-20, ~250 m): clouds and
// smoke. Today's image is filled in pass by pass and shows black where it is
// not processed yet, so we show the latest complete day: yesterday (UTC).
export function todayFromSpaceDate() {
  const now = new Date()
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1))
  return d.toISOString().slice(0, 10)
}

// A pin with no outline: an approximate square of the field's area around it.
function squareAround({ lon, lat }, ha) {
  const halfM = Math.sqrt(Math.max(0.05, ha || 1) * 10000) / 2
  const dx = halfM / (111320 * Math.cos((lat * Math.PI) / 180))
  const dy = halfM / 110540
  return [[lon - dx, lat - dy], [lon + dx, lat - dy], [lon + dx, lat + dy], [lon - dx, lat + dy]]
}

const POI_COLORS ={ hospital: [220, 38, 38], school: [234, 88, 12], town: [255, 255, 255], motorway: [250, 204, 21] }
const N_PARTICLES = 90
const BOX_KM = 2.5

export default function FarmMapView({ viewState, onViewStateChange, view, layersOn, field, fieldAreaHa, safety, smokeHour, escape, liveFires, planned, weatherNow, draft, drawing, onMapClick }) {
  const [cursor, setCursor] = useState(null)
  const terrain = view === 'terrain'

  // Wind streaks drifting downwind around the field.
  const [tick, setTick] = useState(0)
  const particles = useRef(null)
  if (!particles.current) particles.current = Array.from({ length: N_PARTICLES }, () => ({ x: (Math.random() * 2 - 1) * BOX_KM, y: (Math.random() * 2 - 1) * BOX_KM }))
  const windOn = layersOn.wind && weatherNow && field && !drawing
  useEffect(() => {
    if (!windOn) return
    const toward = (((weatherNow.dir + 180) % 360) * Math.PI) / 180
    const step = Math.max(0.01, weatherNow.wind / 900) // km per frame, scaled for a readable speed
    let raf
    let last = 0
    const loop = (t) => {
      if (t - last > 45) {
        last = t
        for (const p of particles.current) {
          p.x += Math.sin(toward) * step
          p.y += Math.cos(toward) * step
          if (Math.abs(p.x) > BOX_KM || Math.abs(p.y) > BOX_KM) {
            // re-enter on the upwind side
            p.x = -Math.sin(toward) * BOX_KM + (Math.random() * 2 - 1) * BOX_KM * Math.abs(Math.cos(toward))
            p.y = -Math.cos(toward) * BOX_KM + (Math.random() * 2 - 1) * BOX_KM * Math.abs(Math.sin(toward))
          }
        }
        setTick((k) => (k + 1) % 1e6)
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [windOn, weatherNow])

  const rings = useMemo(() => {
    if (!field) return []
    let r0 = 0.015
    if (field.polygon) r0 = Math.max(...field.polygon.map(([x, y]) => Math.hypot((x - field.lon) * 111.32 * Math.cos((field.lat * Math.PI) / 180), (y - field.lat) * 110.57)))
    return [
      { ring: circleRing([field.lon, field.lat], r0 + 0.1), label: '100 m' },
      { ring: circleRing([field.lon, field.lat], r0 + 0.2), label: '200 m' },
    ]
  }, [field])

  const layers = useMemo(() => {
    const drape = terrain ? { extensions: [new TerrainExtension()] } : {}
    const lid = (name) => (terrain ? `${name}-3d` : name) // a layer's extensions must not change in place
    const out = []
    if (terrain) {
      out.push(
        new TerrainLayer({
          id: 'terrain',
          minZoom: 0,
          maxZoom: 15,
          elevationDecoder: { rScaler: 256, gScaler: 1, bScaler: 1 / 256, offset: -32768 },
          elevationData: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
          texture: IMAGERY,
          operation: 'terrain+draw',
          color: [255, 255, 255],
        }),
      )
    }
    if (layersOn.today) {
      const date = todayFromSpaceDate()
      out.push(
        new TileLayer({
          id: lid(`today-${date}`),
          data: `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_NOAA20_CorrectedReflectance_TrueColor/default/${date}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg`,
          minZoom: 1,
          maxZoom: 9,
          tileSize: 256,
          opacity: 0.8,
          renderSubLayers: (props) => {
            const { west, south, east, north } = props.tile.bbox
            return new BitmapLayer(props, { data: null, image: props.data, bounds: [west, south, east, north] })
          },
          ...drape,
        }),
      )
    }
    if (layersOn.landcover && safety) {
      out.push(new BitmapLayer({ id: lid('farm-landcover'), image: safety.image, bounds: safety.bounds, opacity: 0.6, ...drape }))
    }
    if (layersOn.escape && escape) {
      out.push(new BitmapLayer({ id: lid('farm-escape'), image: escape.image, bounds: escape.bounds, opacity: 0.85, ...drape }))
    }
    if (layersOn.smoke && smokeHour) {
      out.push(
        new PolygonLayer({
          id: lid('smoke-cone'),
          data: [{ polygon: smokeHour.cone }],
          getPolygon: (d) => d.polygon,
          getFillColor: smokeHour.trapped ? [120, 113, 108, 120] : [168, 162, 158, 90],
          getLineColor: [231, 229, 228, 220],
          getLineWidth: 2,
          lineWidthUnits: 'pixels',
          stroked: true,
          ...drape,
        }),
        new ScatterplotLayer({
          id: lid('smoke-hits'),
          data: smokeHour.hits,
          getPosition: (d) => [d.lon, d.lat],
          getRadius: 6,
          radiusUnits: 'pixels',
          getFillColor: (d) => [...(POI_COLORS[d.kind] ?? [255, 255, 255]), 240],
          getLineColor: [20, 20, 20, 255],
          stroked: true,
          lineWidthMinPixels: 1.5,
          pickable: true,
          ...drape,
        }),
        new TextLayer({
          id: lid('smoke-hit-labels'),
          data: smokeHour.hits.slice(0, 6),
          getPosition: (d) => [d.lon, d.lat],
          getText: (d) => d.name,
          getSize: 12,
          getColor: [255, 255, 255, 255],
          getPixelOffset: [0, -14],
          outlineWidth: 3,
          outlineColor: [20, 20, 20, 255],
          fontSettings: { sdf: true },
          characterSet: 'auto',
        }),
      )
    }
    if (windOn) {
      const toward = (((weatherNow.dir + 180) % 360) * Math.PI) / 180
      const kx = 111.32 * Math.cos((field.lat * Math.PI) / 180)
      const len = 0.06 + Math.min(0.25, weatherNow.wind / 120) // streak length, km
      out.push(
        new PathLayer({
          id: lid('wind-streaks'),
          data: particles.current,
          getPath: (p) => [
            [field.lon + (p.x - Math.sin(toward) * len) / kx, field.lat + (p.y - Math.cos(toward) * len) / 110.57],
            [field.lon + p.x / kx, field.lat + p.y / 110.57],
          ],
          getColor: [255, 255, 255, 170],
          getWidth: 1.6,
          widthUnits: 'pixels',
          capRounded: true,
          updateTriggers: { getPath: tick },
          ...drape,
        }),
      )
    }
    if (field) {
      out.push(
        new PathLayer({
          id: lid('safety-rings'),
          data: rings,
          getPath: (d) => d.ring,
          getColor: (d) => (d.label === '100 m' ? [249, 115, 22, 200] : [253, 186, 116, 150]),
          getWidth: 1.5,
          widthUnits: 'pixels',
          getDashArray: [5, 4],
          dashJustified: true,
          ...drape,
          extensions: [new PathStyleExtension({ dash: true }), ...(drape.extensions ?? [])],
        }),
        new TextLayer({
          id: lid('ring-labels'),
          data: rings,
          getPosition: (d) => d.ring[0], // northernmost point of the ring
          getText: (d) => d.label,
          getSize: 10,
          fontFamily: 'Libre Baskerville, Georgia, serif',
          getColor: [253, 186, 116, 255],
          getPixelOffset: [0, -8],
          outlineWidth: 2,
          outlineColor: [20, 20, 20, 255],
          fontSettings: { sdf: true },
        }),
      )
      // The field itself: a bold border (dark halo + bright line) that stands
      // apart from the dashed safety rings, with its name and size.
      const boundary = field.polygon || squareAround(field, fieldAreaHa)
      const approx = !field.polygon
      out.push(
        new PolygonLayer({
          id: lid('field'),
          data: [{ polygon: boundary }],
          getPolygon: (d) => d.polygon,
          getFillColor: [250, 204, 21, approx ? 25 : 45],
          stroked: false,
          ...drape,
        }),
        new PathLayer({
          id: lid('field-halo'),
          data: [{ path: [...boundary, boundary[0]] }],
          getPath: (d) => d.path,
          getColor: [10, 20, 15, 200],
          getWidth: 8,
          widthUnits: 'pixels',
          jointRounded: true,
          capRounded: true,
          ...drape,
        }),
        new PathLayer({
          id: lid('field-border'),
          data: [{ path: [...boundary, boundary[0]] }],
          getPath: (d) => d.path,
          getColor: approx ? [254, 240, 138, 230] : [250, 204, 21, 255],
          getWidth: approx ? 2.5 : 4,
          widthUnits: 'pixels',
          jointRounded: true,
          capRounded: true,
          ...(approx ? { getDashArray: [8, 5], dashJustified: true } : {}),
          ...drape,
          extensions: [...(approx ? [new PathStyleExtension({ dash: true })] : []), ...(drape.extensions ?? [])],
        }),
        new TextLayer({
          id: lid('field-label'),
          data: [{ position: [field.lon, Math.max(...boundary.map((p) => p[1]))] }],
          getPosition: (d) => d.position,
          getText: () => `${field.name || 'My field'}${fieldAreaHa ? ` · ${fieldAreaHa} ha` : ''}${approx ? ' (approx.)' : ''}`,
          getSize: 13,
          getColor: [255, 255, 255, 255],
          getPixelOffset: [0, -14],
          fontFamily: 'Libre Baskerville, Georgia, serif',
          fontWeight: 700,
          outlineWidth: 4,
          outlineColor: [10, 20, 15, 255],
          fontSettings: { sdf: true },
          characterSet: 'auto',
        }),
      )
      out.push(
        new IconLayer({
          id: lid('field-pin'),
          data: [field],
          getPosition: (d) => [d.lon, d.lat],
          getIcon: () => ({ url: PIN_URL, width: 48, height: 64, anchorY: 64 }),
          getSize: 34,
          ...drape,
        }),
      )
    }
    if (layersOn.neighbours && planned?.length) {
      out.push(
        new ScatterplotLayer({
          id: lid('planned-burns'),
          data: planned,
          getPosition: (d) => [d.field.lon, d.field.lat],
          getRadius: 7,
          radiusUnits: 'pixels',
          getFillColor: (d) => (d.status === 'escape' ? [220, 38, 38, 240] : [132, 204, 22, 230]),
          getLineColor: [255, 255, 255, 255],
          stroked: true,
          lineWidthMinPixels: 2,
          pickable: true,
          ...drape,
        }),
      )
    }
    if (layersOn.fires && liveFires?.length) {
      out.push(
        new ScatterplotLayer({
          id: lid('farm-live-fires'),
          data: liveFires,
          getPosition: (d) => [d.lon, d.lat],
          getRadius: (d) => 250 + Math.sqrt(d.frp) * 60,
          radiusMinPixels: 4,
          getFillColor: (d) => (d.age_h <= 6 ? [255, 40, 0, 240] : d.age_h <= 24 ? [255, 140, 0, 220] : [250, 204, 21, 200]),
          getLineColor: [255, 255, 255, 220],
          stroked: true,
          lineWidthMinPixels: 1,
          pickable: true,
          ...drape,
        }),
      )
    }
    out.push(...draftLayers({ ...draft, cursor: drawing === 'polygon' ? cursor : null }))
    return out
  }, [terrain, layersOn, safety, escape, smokeHour, windOn, weatherNow, tick, field, fieldAreaHa, rings, planned, liveFires, draft, drawing, cursor])

  const tooltip = ({ object, layer }) => {
    if (!object || !layer) return null
    if (layer.id.startsWith('smoke-hits')) return { text: `${object.name} (${object.kind}) · ${object.km} km\nSmoke would drift over it at this hour` }
    if (layer.id.startsWith('planned-burns')) return { text: `Planned burn · ${object.date} ${String(object.start).padStart(2, '0')}:00 for ${object.hours} h\n${object.crop}${object.mine ? ' · yours' : ''}\n${object.status_note}` }
    if (layer.id.startsWith('farm-live-fires')) return { text: `Live fire · ${object.sensor}\n${object.age_h} h ago · FRP ${object.frp} MW` }
    return null
  }

  // Same object between animation frames, so the wind streaks never restart a fly-to.
  const vs = useMemo(() => ({ ...viewState, maxZoom: 20 }), [viewState])
  const mapStyle = view === 'dark' ? BASEMAPS.dark.style : view === 'terrain' ? BLANK_STYLE : SHARP_STYLE
  return (
    <DeckGL
      viewState={vs}
      onViewStateChange={({ viewState: vs }) => onViewStateChange(vs)}
      controller={{ doubleClickZoom: !drawing, touchRotate: true }}
      layers={layers}
      getTooltip={tooltip}
      getCursor={({ isDragging }) => (drawing ? 'crosshair' : isDragging ? 'grabbing' : 'grab')}
      onClick={(info) => info.coordinate && onMapClick?.(info.coordinate)}
      onHover={(info) => drawing === 'polygon' && setCursor(info.coordinate || null)}
    >
      <Map mapStyle={mapStyle} reuseMaps={false} attributionControl={false} maxZoom={20} />
    </DeckGL>
  )
}
