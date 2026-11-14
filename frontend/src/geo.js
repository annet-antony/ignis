// Small geometry helpers for areas of interest (lon/lat degrees, km).

const EARTH_RADIUS_KM = 6371

// Ring of [lon, lat] approximating a circle on the globe.
export function circleRing([lon, lat], radiusKm, steps = 72) {
  const d = radiusKm / EARTH_RADIUS_KM
  const lat1 = (lat * Math.PI) / 180
  const lon1 = (lon * Math.PI) / 180
  const ring = []
  for (let i = 0; i <= steps; i++) {
    const brg = (2 * Math.PI * i) / steps
    const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brg))
    const lon2 = lon1 + Math.atan2(Math.sin(brg) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2))
    ring.push([(lon2 * 180) / Math.PI, (lat2 * 180) / Math.PI])
  }
  return ring
}

export function bboxRing([w, s, e, n]) {
  return [[w, s], [e, s], [e, n], [w, n], [w, s]]
}

// Outline ring for any area shape the backend understands.
export function areaRing(area) {
  if (!area) return null
  if (area.type === 'bbox') return bboxRing(area.bbox)
  if (area.type === 'circle') return circleRing(area.center, area.radius_km)
  return [...area.coords, area.coords[0]]
}

export function ringBounds(ring) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity
  for (const [x, y] of ring) {
    if (x < w) w = x
    if (x > e) e = x
    if (y < s) s = y
    if (y > n) n = y
  }
  return [w, s, e, n]
}

export function boundsWidthKm([w, s, e, n]) {
  const midLat = ((s + n) / 2) * (Math.PI / 180)
  return Math.max((e - w) * 111.32 * Math.cos(midLat), (n - s) * 110.57)
}

// Index of the first element in a sorted array that is > x.
export function upperBound(arr, x) {
  let lo = 0, hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (arr[mid] <= x) lo = mid + 1
    else hi = mid
  }
  return lo
}

export const lowerBound = (arr, x) => {
  let lo = 0, hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (arr[mid] < x) lo = mid + 1
    else hi = mid
  }
  return lo
}

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW']
export const compass = (deg) => COMPASS[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16]
