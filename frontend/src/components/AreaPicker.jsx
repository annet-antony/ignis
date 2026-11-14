import { useEffect, useMemo, useState } from 'react'
import PlacePicker from './PlacePicker.jsx'

export const ALL_OF_REGION = '__all'
const MODES = [
  { id: 'place', label: 'Place' },
  { id: 'polygon', label: 'Polygon' },
  { id: 'radius', label: 'Radius' },
]
const REGION_GROUPS = [
  { kind: 'country', label: 'Country' },
  { kind: 'region', label: 'Regions' },
]
const CITY_GROUPS = [
  { kind: 'all', label: 'Whole area' },
  { kind: 'city', label: 'Main cities' },
]

// One area-of-interest selection (used for A and, in comparison mode, B).
// The area is derived from the inputs: a drawn polygon or a pin in their modes,
// the chosen region/city in place mode. In polygon or radius mode the area is
// empty until the shape is finished, so nothing loads while the user draws.
export function useAreaPicker(meta, { regionId: initialRegion = 'italy' } = {}) {
  const [mode, setMode] = useState('place')
  const [regionId, setRegionId] = useState(initialRegion)
  const [cityId, setCityId] = useState(ALL_OF_REGION)
  const [cityKm, setCityKm] = useState(15)
  const [polyTool, setPolyTool] = useState('points') // 'points' | 'rect'
  const [polygon, setPolygon] = useState(null) // [[lon, lat], ...]
  const [pin, setPin] = useState(null) // [lon, lat]
  const [radiusKm, setRadiusKm] = useState(25)
  const [pinText, setPinText] = useState({ lat: '', lon: '' })
  const [pinError, setPinError] = useState(null)

  // Keep the lat/lon fields in step with the pin (dropped on the map or typed).
  useEffect(() => {
    if (pin) setPinText({ lat: pin[1].toFixed(4), lon: pin[0].toFixed(4) })
  }, [pin])

  const region = meta?.areas.find((a) => a.id === regionId)
  const cityOptions = useMemo(() => {
    if (!region || !meta) return []
    const all = { id: ALL_OF_REGION, name: region.kind === 'country' ? 'All of Italy' : `All of ${region.name}`, kind: 'all' }
    const cities =
      region.kind === 'country'
        ? meta.areas.flatMap((a) => a.cities.map((c) => ({ ...c, kind: 'city', parent: a.name })))
        : region.cities.map((c) => ({ ...c, kind: 'city' }))
    return [all, ...cities.sort((a, b) => a.name.localeCompare(b.name))]
  }, [region, meta])
  const city = cityOptions.find((c) => c.id === cityId && c.kind === 'city')

  const area = useMemo(() => {
    if (!region) return null
    if (mode === 'polygon') return polygon ? { type: 'polygon', coords: polygon } : null
    if (mode === 'radius') return pin ? { type: 'circle', center: pin, radius_km: radiusKm } : null
    if (city) return { type: 'circle', center: [city.lon, city.lat], radius_km: cityKm }
    return { type: 'bbox', bbox: region.bbox }
  }, [region, mode, polygon, pin, radiusKm, city, cityKm])

  const label =
    mode === 'polygon' && !polygon
      ? 'No area drawn yet'
      : mode === 'radius' && !pin
        ? 'No pin dropped yet'
        : area?.type === 'polygon'
      ? `Drawn area (${polygon.length} points)`
      : mode === 'radius' && pin
        ? `${radiusKm} km around ${pin[1].toFixed(2)}, ${pin[0].toFixed(2)}`
        : city
          ? `${city.name} (${cityKm} km)`
          : region?.name ?? ''

  // Where to show the location-pin icon on the map, if anywhere.
  const marker = area?.type !== 'circle' ? null : mode === 'radius' ? pin : city ? [city.lon, city.lat] : null

  function chooseRegion(id) {
    setRegionId(id)
    setCityId(ALL_OF_REGION)
  }

  function applyPinText(e) {
    e.preventDefault()
    const lat = Number(pinText.lat.replace(',', '.'))
    const lon = Number(pinText.lon.replace(',', '.'))
    if (pinText.lat.trim() === '' || pinText.lon.trim() === '' || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      setPinError('Enter both latitude and longitude as numbers, e.g. 38.12 and 13.36.')
      return
    }
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      setPinError('Latitude must be between -90 and 90, longitude between -180 and 180.')
      return
    }
    setPinError(null)
    setPin([+lon.toFixed(4), +lat.toFixed(4)])
  }

  return {
    mode, setMode, regionId, chooseRegion, cityId, setCityId, cityKm, setCityKm, cityOptions, city,
    polyTool, setPolyTool, polygon, setPolygon, pin, setPin, radiusKm, setRadiusKm,
    pinText, setPinText, pinError, applyPinText, area, label, marker,
  }
}

// The controls for one area selection. Drawing on the map is owned by the page,
// so it can route clicks to A or B; this component just starts/stops it.
export default function AreaPicker({ picker: p, slot, meta, drawing, vertices, onDraw, onFinish, onUndo, onCancel }) {
  const mine = drawing?.slot === slot
  const ids = slot.toLowerCase()

  return (
    <div className="area-picker">
      <div className="segmented">
        {MODES.map((m) => (
          <button
            key={m.id}
            className={p.mode === m.id ? 'on' : ''}
            onClick={() => {
              if (mine) onCancel()
              p.setMode(m.id)
            }}
          >
            {m.label}
          </button>
        ))}
      </div>

      {p.mode === 'place' && (
        <>
          <div className="field">
            <span>{slot === 'B' ? 'B region' : 'Region'}</span>
            <PlacePicker
              id={`${ids}-region`}
              options={meta?.areas ?? []}
              groups={REGION_GROUPS}
              value={p.regionId}
              onChange={p.chooseRegion}
              disabled={!meta}
              placeholder="Choose a region"
              searchPlaceholder="Search regions…"
            />
          </div>
          <div className="field">
            <span>{slot === 'B' ? 'B city' : 'City'}</span>
            <PlacePicker
              id={`${ids}-city`}
              options={p.cityOptions}
              groups={CITY_GROUPS}
              value={p.cityId}
              onChange={p.setCityId}
              disabled={!meta}
              placeholder="Choose a city"
              searchPlaceholder="Search cities…"
            />
          </div>
          {p.city && (
            <label className="field">
              <span>Around {p.city.name}: <strong>{p.cityKm} km</strong></span>
              <input type="range" min={2} max={100} value={p.cityKm} onChange={(e) => p.setCityKm(+e.target.value)} />
            </label>
          )}
        </>
      )}

      {p.mode === 'polygon' && (
        <div className="tool-box">
          <div className="segmented">
            <button className={p.polyTool === 'points' ? 'on' : ''} onClick={() => { if (mine) onCancel(); p.setPolyTool('points') }}>Points</button>
            <button className={p.polyTool === 'rect' ? 'on' : ''} onClick={() => { if (mine) onCancel(); p.setPolyTool('rect') }}>Rectangle</button>
          </div>
          <p className="hint">{p.polyTool === 'rect' ? 'Drag across the map, or click two opposite corners.' : 'Click points on the map to outline an area.'}</p>
          <div className="two-col">
            <button className={`btn ${mine ? 'active' : ''}`} onClick={() => onDraw(slot, p.polyTool === 'rect' ? 'rect' : 'polygon')}>
              {mine ? 'Restart' : p.polygon ? 'Draw new' : 'Draw'}
            </button>
            {p.polyTool === 'points' ? (
              <button className="btn" onClick={onFinish} disabled={!mine || vertices.length < 3}>
                Finish{mine && vertices.length ? ` (${vertices.length})` : ''}
              </button>
            ) : (
              <button className="btn" onClick={() => { if (mine) onCancel(); p.setPolygon(null) }} disabled={!p.polygon && !mine}>Clear</button>
            )}
            {p.polyTool === 'points' && (
              <>
                <button className="btn" onClick={onUndo} disabled={!mine || !vertices.length}>Undo point</button>
                <button className="btn" onClick={() => { if (mine) onCancel(); p.setPolygon(null) }} disabled={!p.polygon && !(mine && vertices.length)}>Clear</button>
              </>
            )}
          </div>
          {p.polygon && !mine && <p className="hint">Polygon with {p.polygon.length} points selected. Clear goes back to the chosen place.</p>}
        </div>
      )}

      {p.mode === 'radius' && (
        <div className="tool-box">
          <button className={`btn wide ${mine ? 'active' : ''}`} onClick={() => onDraw(slot, 'pin')}>
            {mine ? 'Click the map…' : p.pin ? 'Move pin' : 'Drop a pin on the map'}
          </button>
          <label className="field">
            <span>Radius: <strong>{p.radiusKm} km</strong></span>
            <input type="range" min={1} max={200} value={p.radiusKm} onChange={(e) => p.setRadiusKm(+e.target.value)} />
          </label>
          <form className="pin-coords" onSubmit={p.applyPinText}>
            <div className="two-col">
              <label className="field">
                <span>Latitude</span>
                <input inputMode="decimal" placeholder="38.12" value={p.pinText.lat} onChange={(e) => p.setPinText((t) => ({ ...t, lat: e.target.value }))} />
              </label>
              <label className="field">
                <span>Longitude</span>
                <input inputMode="decimal" placeholder="13.36" value={p.pinText.lon} onChange={(e) => p.setPinText((t) => ({ ...t, lon: e.target.value }))} />
              </label>
            </div>
            <button className="btn wide" type="submit">{p.pin ? 'Move pin here' : 'Place pin here'}</button>
            {p.pinError && <p className="hint warn">{p.pinError}</p>}
            <p className="hint">Drop the pin on the map, or type its position and press Enter.</p>
          </form>
        </div>
      )}
    </div>
  )
}
