import { useEffect, useMemo, useState } from 'react'
import DeckGL from '@deck.gl/react'
import { BitmapLayer, PathLayer, PolygonLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers'
import { Map } from 'react-map-gl/maplibre'
import { BASEMAPS } from '../fire3d/FireMap.jsx'
import { areaLayer, draftLayers } from '../fire3d/layers.js'
import { ACTION_COLORS, RESOURCE_STYLE, levelColor } from './riskStyle.js'
import { SCAR_COLORS } from './BurnScar.jsx'

const CELL = 0.05

const fmtH = (h) => (h < 1 ? `${Math.round(h * 60)} min` : `${h.toFixed(1)} h`)

// Colour for a road at time t (hours), null = not reached.
const roadColor = (t, now) => (t == null ? [226, 232, 240, 150] : t <= now + 1 ? [220, 38, 38, 255] : t <= now + 3 ? [249, 115, 22, 255] : [250, 204, 21, 255])

export default function ResponderMapView({
  viewState,
  onViewStateChange,
  basemap,
  layersOn,
  areaRing,
  riskCells,
  riskDay,
  land,
  scars,
  live,
  sim,
  focus,
  draft,
  drawing,
  onMapClick,
  onRectStart,
  onRectEnd,
  onPickIncident,
}) {
  const [hoverCursor, setHoverCursor] = useState(null)
  const [pulse, setPulse] = useState(0)

  // Fresh fires pulse.
  useEffect(() => {
    if (!layersOn.live || !live?.detections?.length) return
    const id = setInterval(() => setPulse((p) => (p + 1) % 40), 70)
    return () => clearInterval(id)
  }, [layersOn.live, live])

  const cellPolys = useMemo(() => {
    if (!riskCells) return []
    return riskCells.lon.map((lon, i) => ({
      polygon: [[lon - CELL / 2, riskCells.lat[i] - CELL / 2], [lon + CELL / 2, riskCells.lat[i] - CELL / 2], [lon + CELL / 2, riskCells.lat[i] + CELL / 2], [lon - CELL / 2, riskCells.lat[i] + CELL / 2]],
      share: riskCells.share[i],
      count: riskCells.count[i],
    }))
  }, [riskCells])
  const maxShare = useMemo(() => Math.max(1e-9, ...(riskCells?.share ?? [0])), [riskCells])

  const nowH = sim?.now_h ?? 0
  const layers = useMemo(() => {
    const out = []
    if (layersOn.landcover && land?.images?.landcover) {
      const [w, s, e, n] = land.bounds
      out.push(new BitmapLayer({ id: 'landcover', image: land.images.landcover, bounds: [w, s, e, n], opacity: 0.75 }))
    }
    if (layersOn.population && land?.images?.population) {
      const [w, s, e, n] = land.bounds
      out.push(new BitmapLayer({ id: 'population', image: land.images.population, bounds: [w, s, e, n], opacity: 0.85 }))
    }
    if (layersOn.risk && riskDay && cellPolys.length) {
      const col = levelColor(riskDay.level)
      out.push(
        new PolygonLayer({
          id: 'risk-cells',
          data: cellPolys,
          getPolygon: (d) => d.polygon,
          stroked: false,
          filled: true,
          getFillColor: (d) => [...col, Math.round(40 + 190 * Math.sqrt(d.share / maxShare))],
          updateTriggers: { getFillColor: [riskDay.date, maxShare] },
          pickable: true,
        }),
      )
    }
    if (layersOn.landcover && land?.assets?.length) {
      out.push(
        new ScatterplotLayer({
          id: 'wui-assets',
          data: land.assets,
          getPosition: (d) => [d.lon, d.lat],
          getRadius: 900,
          radiusMinPixels: 6,
          stroked: true,
          filled: false,
          getLineColor: [255, 60, 200, 230],
          lineWidthMinPixels: 2,
          pickable: true,
        }),
      )
    }
    if (layersOn.scars && scars?.cells?.length) {
      out.push(
        new PolygonLayer({
          id: 'burn-scars',
          data: scars.cells,
          getPolygon: (d) => d.polygon,
          filled: true,
          stroked: true,
          getFillColor: (d) => [...SCAR_COLORS[d.level], d.level === 'Very low' ? 45 : d.level === 'Low' ? 90 : 150],
          getLineColor: (d) => (d.watch ? [37, 99, 235, 255] : [...SCAR_COLORS[d.level], 230]),
          getLineWidth: (d) => (d.watch ? 3 : 1),
          lineWidthUnits: 'pixels',
          pickable: true,
        }),
        new TextLayer({
          id: 'burn-scar-labels',
          data: scars.cells.filter((c) => c.level === 'High'),
          getPosition: (d) => [d.lon, d.lat],
          getText: (d) => (d.watch ? '⚠' : '▲'),
          getSize: 14,
          getColor: [255, 255, 255, 255],
          characterSet: ['⚠', '▲'],
          getTextAnchor: 'middle',
          getAlignmentBaseline: 'center',
        }),
      )
    }
    out.push(areaLayer(areaRing))
    if (layersOn.spread && sim) {
      out.push(new BitmapLayer({ id: 'spread', image: sim.image, bounds: sim.bounds, opacity: 0.85, pickable: false }))
    }
    if (layersOn.roads && sim?.roads?.length) {
      out.push(
        new PathLayer({
          id: 'roads',
          data: sim.roads,
          getPath: (d) => d.path,
          getColor: (d) => d.times.map((t) => roadColor(t, nowH)),
          getWidth: (d) => (['motorway', 'trunk', 'primary'].includes(d.class) ? 4 : 2.5),
          widthUnits: 'pixels',
          capRounded: true,
          jointRounded: true,
          pickable: true,
          updateTriggers: { getColor: [nowH] },
        }),
      )
    }
    if (sim?.settlements?.length) {
      const shown = sim.settlements.filter((s) => s.action !== 'No action')
      out.push(
        new ScatterplotLayer({
          id: 'settlements',
          data: shown,
          getPosition: (d) => [d.lon, d.lat],
          getRadius: (d) => (d.action === 'Monitor' ? 60 : 120 + Math.sqrt(d.people) * 6),
          radiusMinPixels: 4,
          radiusMaxPixels: 40,
          getFillColor: (d) => [...ACTION_COLORS[d.action], d.action === 'Monitor' ? 120 : focus === 'settlements' || focus === 'evacuate' ? 220 : 170],
          getLineColor: [255, 255, 255, 230],
          stroked: true,
          lineWidthMinPixels: 1.5,
          pickable: true,
          updateTriggers: { getFillColor: [focus] },
        }),
        new TextLayer({
          id: 'settlement-labels',
          data: shown.filter((s) => s.action !== 'Monitor').slice(0, 15),
          getPosition: (d) => [d.lon, d.lat],
          getText: (d) => `${d.name}${d.arrival_h != null ? ` · ${fmtH(d.arrival_h)}` : ''}`,
          getSize: 12,
          getColor: [255, 255, 255, 255],
          getPixelOffset: [0, -18],
          fontFamily: 'Libre Baskerville, Georgia, serif',
          fontWeight: 700,
          outlineWidth: 3,
          outlineColor: [10, 40, 37, 255],
          fontSettings: { sdf: true },
          characterSet: 'auto',
        }),
      )
    }
    if (layersOn.live && live?.detections?.length) {
      const fresh = live.detections.filter((d) => d.age_h <= 12)
      out.push(
        new ScatterplotLayer({
          id: 'live-halo',
          data: fresh,
          getPosition: (d) => [d.lon, d.lat],
          getRadius: 300 + pulse * 45,
          radiusMinPixels: 4 + pulse / 3,
          getFillColor: [255, 80, 0, Math.max(0, 140 - pulse * 3.5)],
          updateTriggers: { getRadius: pulse, radiusMinPixels: pulse, getFillColor: pulse },
        }),
        new ScatterplotLayer({
          id: 'live-fires',
          data: live.detections,
          getPosition: (d) => [d.lon, d.lat],
          getRadius: (d) => 250 + Math.sqrt(d.frp) * 60,
          radiusMinPixels: 3.5,
          getFillColor: (d) => (d.age_h <= 6 ? [255, 40, 0, 240] : d.age_h <= 24 ? [255, 140, 0, 220] : [250, 204, 21, 200]),
          getLineColor: [255, 255, 255, 220],
          stroked: true,
          lineWidthMinPixels: 1,
          pickable: true,
        }),
      )
    }
    if (layersOn.live && live?.planned_burns?.length) {
      out.push(
        new ScatterplotLayer({
          id: 'planned-burns',
          data: live.planned_burns,
          getPosition: (d) => [d.field.lon, d.field.lat],
          getRadius: 350,
          radiusMinPixels: 7,
          getFillColor: (d) => (d.status === 'escape' ? [220, 38, 38, 240] : d.status === 'burning' ? [250, 204, 21, 240] : [132, 204, 22, 230]),
          getLineColor: [255, 255, 255, 255],
          stroked: true,
          lineWidthMinPixels: 2,
          pickable: true,
        }),
        new TextLayer({
          id: 'planned-burn-labels',
          data: live.planned_burns,
          getPosition: (d) => [d.field.lon, d.field.lat],
          getText: (d) => (d.status === 'escape' ? 'ESCAPE?' : 'Planned burn'),
          getSize: 11,
          getColor: [255, 255, 255, 255],
          getPixelOffset: [0, -16],
          outlineWidth: 3,
          outlineColor: [20, 40, 20, 255],
          fontSettings: { sdf: true },
          characterSet: 'auto',
        }),
      )
    }
    if (sim?.ignitions?.length) {
      out.push(
        new ScatterplotLayer({
          id: 'ignitions',
          data: sim.ignitions,
          getPosition: (d) => d,
          getRadius: 60,
          radiusMinPixels: 3,
          getFillColor: [255, 255, 255, 255],
          getLineColor: [127, 0, 0, 255],
          stroked: true,
          lineWidthMinPixels: 1.5,
        }),
      )
    }
    if (sim?.resources?.length) {
      out.push(
        new ScatterplotLayer({
          id: 'resources',
          data: sim.resources,
          getPosition: (d) => [d.lon, d.lat],
          getRadius: 220,
          radiusMinPixels: 11,
          radiusMaxPixels: 16,
          getFillColor: (d) => RESOURCE_STYLE[d.kind].color,
          getLineColor: [255, 255, 255, 255],
          stroked: true,
          lineWidthMinPixels: 2,
          pickable: true,
        }),
        new TextLayer({
          id: 'resource-letters',
          data: sim.resources,
          getPosition: (d) => [d.lon, d.lat],
          getText: (d) => RESOURCE_STYLE[d.kind].letter,
          getSize: 11,
          getColor: [255, 255, 255, 255],
          fontWeight: 700,
          getTextAnchor: 'middle',
          getAlignmentBaseline: 'center',
        }),
      )
    }
    out.push(...draftLayers({ ...draft, cursor: drawing === 'polygon' || drawing === 'rect' ? hoverCursor : null }))
    return out.filter(Boolean)
  }, [layersOn, land, scars, riskDay, cellPolys, maxShare, areaRing, sim, nowH, focus, live, pulse, draft, drawing, hoverCursor])

  const tooltip = ({ object, layer }) => {
    if (!object || !layer) return null
    switch (layer.id) {
      case 'risk-cells':
        return { text: `${(object.share * 100).toFixed(1)}% of this area's fires at this time of year\n${object.count} fire cell-days since 2000\nDay risk: ${riskDay.level} (${Math.round(riskDay.score)}/100)` }
      case 'burn-scars':
        return {
          text: `Burn scar · ${object.place}
Landslide risk: ${object.level} (${Math.round(object.score)}/100)
${object.steep_km2} km² burned ground steeper than 23° (${Math.round(object.steep_share * 100)}% of ${object.burned_km2} km²)
Mean slope ${object.mean_slope}° · last fire ${object.last_fire}${object.people_below != null ? `
${object.people_below.toLocaleString()} people living below` : ''}${object.trigger ? `
⚠ Heavy rain ${object.trigger.date}: ${object.trigger.total} mm, ${object.trigger.peak_hour} mm/h` : ''}`,
        }
      case 'wui-assets':
        return { text: `Homes next to vegetation (wildland-urban interface)\n${object.people.toLocaleString()} people · ${object.wui_km2} km² interface` }
      case 'live-fires':
        return { text: `Live fire · ${object.sensor}\n${object.age_h} h ago · FRP ${object.frp} MW\n${object.conf} confidence\nClick to model its spread` }
      case 'settlements':
        return { text: `${object.name} · ${object.people.toLocaleString()} people\n${object.action}${object.arrival_h != null ? `\nFire could arrive in ~${fmtH(object.arrival_h)}` : `\n${object.distance_km} km from the fire`}` }
      case 'roads':
        return { text: `${object.ref ? `${object.ref} · ` : ''}${object.name}\n${object.cut_h != null ? `May be cut after ~${fmtH(object.cut_h)}` : 'Not reached in the modelled time'}` }
      case 'planned-burns':
        return { text: `Planned agricultural burn · ${object.name}\n${object.date} ${String(object.start).padStart(2, '0')}:00 for ${object.hours} h · ${object.crop}\n${object.status_note}` }
      case 'resources':
        return { text: `${object.label}\n${object.why}${object.on_road ? '\nOn a road the fire does not reach first' : ''}` }
      default:
        return null
    }
  }

  return (
    <DeckGL
      viewState={viewState}
      onViewStateChange={({ viewState: vs }) => onViewStateChange(vs)}
      controller={{ doubleClickZoom: !drawing, dragPan: drawing !== 'rect', dragRotate: drawing !== 'rect', touchRotate: true }}
      layers={layers}
      getTooltip={tooltip}
      getCursor={({ isDragging, isHovering }) => (drawing ? 'crosshair' : isDragging ? 'grabbing' : isHovering ? 'pointer' : 'grab')}
      onClick={(info) => {
        if (!drawing && info.layer?.id === 'live-fires' && info.object) {
          onPickIncident?.(info.object)
          return
        }
        if (info.coordinate) onMapClick?.(info.coordinate)
      }}
      onHover={(info) => (drawing === 'polygon' || drawing === 'rect') && setHoverCursor(info.coordinate || null)}
      onDragStart={(info) => drawing === 'rect' && info.coordinate && onRectStart?.(info.coordinate)}
      onDrag={(info) => drawing === 'rect' && info.coordinate && setHoverCursor(info.coordinate)}
      onDragEnd={(info) => drawing === 'rect' && info.coordinate && onRectEnd?.(info.coordinate)}
    >
      <Map mapStyle={BASEMAPS[basemap].style} reuseMaps attributionControl={false} />
    </DeckGL>
  )
}
