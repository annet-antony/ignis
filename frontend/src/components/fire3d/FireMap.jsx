import { useMemo, useState } from 'react'
import DeckGL from '@deck.gl/react'
import { TileLayer } from '@deck.gl/geo-layers'
import { BitmapLayer } from '@deck.gl/layers'
import { Map } from 'react-map-gl/maplibre'
import { compass } from '../../geo.js'
import { AREA_B_COLOR, HEX_COLORS_B, areaLayer, draftLayers, glowLayer, heatLayer, hexPickLayers, hexagonLayer, windLayer } from './layers.js'

// While dropping a pin the cursor is the pin itself; the tip (bottom centre) is the hot spot.
const PIN_CURSOR = `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="36" viewBox="0 0 48 64"><path d="M24 62C24 62 44 37 44 22A20 20 0 0 0 4 22C4 37 24 62 24 62Z" fill="#f97316" stroke="#0a4a45" stroke-width="3"/><circle cx="24" cy="22" r="8" fill="#fff"/></svg>',
)}") 14 35, crosshair`

const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services'
const ESRI_ATTRIBUTION = 'Tiles © Esri — Esri, HERE, Garmin, © OpenStreetMap contributors'

function rasterStyle(layers) {
  return {
    version: 8,
    sources: Object.fromEntries(
      layers.map((l) => [
        l.id,
        { type: 'raster', tiles: [l.url], tileSize: 256, maxzoom: 16, ...(l.attribution && { attribution: l.attribution }) },
      ]),
    ),
    layers: layers.map((l) => ({ id: l.id, type: 'raster', source: l.id, paint: l.paint || {} })),
  }
}

export const BASEMAPS = {
  dark: {
    label: 'Dark',
    style: rasterStyle([
      { id: 'base', url: `${ESRI}/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`, attribution: ESRI_ATTRIBUTION },
      { id: 'labels', url: `${ESRI}/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}` },
    ]),
  },
  satellite: {
    label: 'Satellite',
    style: rasterStyle([
      {
        id: 'imagery',
        url: `${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`,
        attribution: 'Imagery © Esri, Maxar',
        // darkened so the fire colors stay readable
        paint: { 'raster-brightness-max': 0.55, 'raster-saturation': -0.3 },
      },
      { id: 'labels', url: `${ESRI}/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}` },
    ]),
  },
}

const fmtTime = (t0, minutes) => {
  const d = new Date(Date.parse(t0 + 'Z') + minutes * 60000)
  return d.toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
}

const PICK_HINT = '\nClick to profile · pick a second hexagon to compare'

function tooltip({ object, layer }, t0, now, fireTypes) {
  if (!object || !layer) return null
  const b = layer.id.endsWith('-b')
  const tag = b ? 'Area B · ' : ''
  if (b) t0 = layer.props.t0B
  if (layer.id.startsWith('hexagons')) {
    if (layer.id === 'hexagons' && fireTypes && layer.props.colorScaleType === 'ordinal') {
      // elevation = summed FRP, color = main fire type (see hexagonLayer)
      const pts = object.points ?? []
      const n = pts.length || object.count || 0
      const counts = fireTypes.map((t) => pts.filter((p) => (p.source ?? p).ftype === t.id).length)
      const mix = fireTypes.map((t, i) => (counts[i] ? `${t.label} ${Math.round((100 * counts[i]) / Math.max(1, n))}%` : null)).filter(Boolean).join(' · ')
      return { text: `Main type: ${fireTypes[object.colorValue]?.label ?? '–'}\n${n} detections · total FRP ${Math.round(object.elevationValue).toLocaleString()} MW${mix ? `\n${mix}` : ''}${PICK_HINT}` }
    }
    // elevation = detection count, color = summed FRP (see hexagonLayer)
    return { text: `${tag}${object.elevationValue} detections\nTotal FRP ${Math.round(object.colorValue).toLocaleString()} MW${PICK_HINT}` }
  }
  if (layer.id.startsWith('glow-points')) {
    const ageH = Math.round((now - object.t) / 60)
    const age = ageH < 48 ? `${ageH} h ago` : `${Math.round(ageH / 24)} days ago`
    return {
      text: `${tag}${fmtTime(t0, object.t)} (${age})\nFRP ${object.frp} MW · ${object.sensor === 1 ? 'MODIS' : 'VIIRS'}\n${object.conf === 2 ? 'High' : 'Nominal'} confidence${fireTypes?.[object.ftype] ? `\nType: ${fireTypes[object.ftype].label}` : ''}`,
    }
  }
  if (layer.id === 'wind') {
    return { text: `Wind ${Math.round(object.speed)} km/h from ${compass(object.fromDeg)}` }
  }
  return null
}

// NASA GIBS daily true colour: MODIS Terra (2000 on) before NOAA-20 VIIRS (2018 on).
function nasaLayer(date) {
  const product = date >= '2018-01-05' ? 'VIIRS_NOAA20_CorrectedReflectance_TrueColor' : 'MODIS_Terra_CorrectedReflectance_TrueColor'
  return new TileLayer({
    id: `nasa-${date}`,
    data: `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${product}/default/${date}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg`,
    minZoom: 1,
    maxZoom: 9,
    tileSize: 256,
    opacity: 0.85,
    renderSubLayers: (props) => {
      const { west, south, east, north } = props.tile.bbox
      return new BitmapLayer(props, { data: null, image: props.data, bounds: [west, south, east, north] })
    },
  })
}

export default function FireMap({
  viewState,
  onViewStateChange,
  basemap,
  layersOn,
  nasaDate,
  cumulative,
  recent,
  heatPoints,
  now,
  t0,
  hex,
  wind,
  windDay,
  windLengthM,
  areaRingCoords,
  compareRingCoords,
  sideB,
  typeColors,
  fireTypes,
  draft,
  drawing,
  hexPicks = [],
  onHexPick,
  onMapClick,
  onMapHover,
  onRectStart,
  onRectEnd,
}) {
  const [hoverCursor, setHoverCursor] = useState(null)

  const layers = useMemo(
    () =>
      [
        nasaDate && nasaLayer(nasaDate),
        layersOn.hexagons && hexagonLayer({ points: cumulative, radiusM: hex.radiusM, domains: hex.domains, elevationScale: hex.elevationScale, extruded: viewState.pitch > 5, typeColors }),
        layersOn.hexagons && sideB && hexagonLayer({ points: sideB.cumulative, radiusM: sideB.hex.radiusM, domains: sideB.hex.domains, elevationScale: sideB.hex.elevationScale, extruded: viewState.pitch > 5, id: 'hexagons-b', colors: HEX_COLORS_B }),
        layersOn.heat && heatLayer({ points: heatPoints, now }),
        layersOn.points && glowLayer({ points: recent, now, typeColors }),
        layersOn.points && sideB && glowLayer({ points: sideB.recent, now, id: 'glow-points-b', side: 'B' }).clone({ t0B: sideB.t0 }),
        layersOn.wind && windLayer({ wind, dayIndex: windDay, lengthM: windLengthM }),
        areaLayer(areaRingCoords),
        compareRingCoords && areaLayer(compareRingCoords, { id: 'area-b', color: AREA_B_COLOR }),
        ...hexPickLayers(hexPicks, viewState.pitch > 5),
        ...draftLayers({ ...draft, cursor: drawing === 'polygon' || drawing === 'rect' ? hoverCursor : null }),
      ].filter(Boolean),
    [layersOn, nasaDate, cumulative, recent, heatPoints, now, hex, wind, typeColors, windDay, windLengthM, areaRingCoords, compareRingCoords, sideB, draft, drawing, hoverCursor, hexPicks, viewState.pitch > 5],
  )

  return (
    <DeckGL
      viewState={viewState}
      onViewStateChange={({ viewState: vs }) => onViewStateChange(vs)}
      // While drawing a rectangle, dragging draws instead of panning.
      controller={{ doubleClickZoom: !drawing, dragPan: drawing !== 'rect', dragRotate: drawing !== 'rect', touchRotate: true }}
      layers={layers}
      getTooltip={(info) => tooltip(info, t0, now, fireTypes)}
      getCursor={({ isDragging, isHovering }) => (drawing === 'pin' ? PIN_CURSOR : drawing ? 'crosshair' : isDragging ? 'grabbing' : isHovering && onHexPick ? 'pointer' : 'grab')}
      onClick={(info) => {
        // Outside drawing, a click on a hexagon picks it for the comparison panel.
        if (!drawing && info.object && info.layer?.id.startsWith('hexagons') && onHexPick) {
          onHexPick({ center: info.object.position, side: info.layer.id.endsWith('-b') ? 'B' : 'A' })
          return
        }
        info.coordinate && onMapClick?.(info.coordinate)
      }}
      onHover={(info) => {
        if (drawing === 'polygon' || drawing === 'rect') setHoverCursor(info.coordinate || null)
        onMapHover?.(info)
      }}
      onDragStart={(info) => drawing === 'rect' && info.coordinate && onRectStart?.(info.coordinate)}
      onDrag={(info) => drawing === 'rect' && info.coordinate && setHoverCursor(info.coordinate)}
      onDragEnd={(info) => drawing === 'rect' && info.coordinate && onRectEnd?.(info.coordinate)}
    >
      {/* Map credits are shown under the statistics instead of over the map. */}
      <Map mapStyle={BASEMAPS[basemap].style} reuseMaps attributionControl={false} />
    </DeckGL>
  )
}
