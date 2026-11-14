// Turns the 7-day risk outlook and what is on the ground into a resource
// schedule. The rules are deliberately simple and shown to the user, so a
// duty officer can see why the plan asks for what it asks for.

const LEVEL_MIN = { Low: 0, Moderate: 1, High: 2, 'Very high': 4, Extreme: 6 }
const READINESS = {
  Low: 'Normal duty',
  Moderate: 'Heightened watch, lookouts staffed',
  High: 'Crews on standby, 15-minute response',
  'Very high': 'Crews pre-positioned, aircraft on alert',
  Extreme: 'Full mobilisation, evacuation plans ready',
}

const km = (a, b) => {
  const r = Math.PI / 180
  const s = Math.sin(((b[1] - a[1]) * r) / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(((b[0] - a[0]) * r) / 2) ** 2
  return 2 * 6371 * Math.asin(Math.sqrt(s))
}

// Six-hour window with the most fire detections (local time, approx. UTC+1).
export function peakWindow(hours) {
  if (!hours?.length) return { start: 12, end: 18 }
  let best = 0
  let start = 12
  for (let h = 0; h < 24; h++) {
    let sum = 0
    for (let k = 0; k < 6; k++) sum += hours[(h + k) % 24]
    if (sum > best) {
      best = sum
      start = h
    }
  }
  const total = hours.reduce((a, b) => a + b, 0) || 1
  return { start, end: (start + 6) % 24, share: best / total }
}

// Where to stage: places where people live next to vegetation, weighted by
// how often fires burn within 5 km of them at this time of year.
export function stagingSites(land, cells, n = 3) {
  if (!land?.assets?.length) return []
  return land.assets
    .map((a) => {
      let near = 0
      if (cells) for (let i = 0; i < cells.lon.length; i++) if (km([a.lon, a.lat], [cells.lon[i], cells.lat[i]]) <= 5) near += cells.share[i]
      return { ...a, fireShare: near, priority: (a.people + a.wui_km2 * 2000) * (0.15 + near * 8) }
    })
    .sort((a, b) => b.priority - a.priority)
    .slice(0, n)
}

export function planDays(days, land, history) {
  if (!days?.length) return []
  const scale = Math.max(1, Math.round(Math.sqrt((land?.burnable_km2 ?? 300) / 600)))
  const vegShare = land ? (land.classes.filter((c) => c.key === 'trees' || c.key === 'shrubs').reduce((s, c) => s + (c.share ?? 0), 0)) : 0.3
  const wuiPeople = land?.population?.in_wui ?? 0
  const peak = peakWindow(history?.hours)
  return days.map((d) => {
    const crews = Math.max(LEVEL_MIN[d.level] * scale, Math.ceil(d.high * (wuiPeople > 2000 ? 1.5 : 1)))
    const windy = d.weather.wind >= 35
    const severe = d.level === 'Very high' || d.level === 'Extreme'
    const aircraft = d.level === 'Low' || d.level === 'Moderate' ? 0 : (severe ? 2 : 1) * (vegShare > 0.25 || windy ? scale : 1)
    const patrols = d.level === 'Low' ? 0 : Math.min(40, Math.ceil(((land?.vegetation_km2 ?? 200) / 250) * (severe ? 2 : 1)))
    return {
      date: d.date,
      level: d.level,
      score: d.score,
      expected: d.expected,
      high: d.high,
      crews,
      engines: crews,
      aircraft,
      patrols,
      readiness: READINESS[d.level],
      shift: crews ? `${String(peak.start).padStart(2, '0')}:00–${String(peak.end).padStart(2, '0')}:00 full strength` : '—',
      alert: severe && wuiPeople > 500 ? `Warn ~${wuiPeople.toLocaleString()} people living next to vegetation` : null,
      windy,
    }
  })
}

// People likely present right now: residents adjusted for time of day and the
// tourist season. A transparent estimate, not a live headcount.
export function presentPopulation(pop, date = new Date()) {
  if (!pop) return null
  const hour = (date.getUTCHours() + 1) % 24
  const month = date.getUTCMonth() + 1
  const day = hour >= 8 && hour < 19
  const urban = pop.urban_share > 0.05
  const hourF = day ? (urban ? 1.08 : 0.94) : 0.99
  const seasonF = pop.coastal ? (month === 7 || month === 8 ? 1.45 : month >= 6 && month <= 9 ? 1.25 : 1) : month === 8 ? 1.08 : 1
  return {
    value: Math.round(pop.resident * hourF * seasonF),
    hourF,
    seasonF,
    note: `${day ? (urban ? 'daytime commuters in' : 'daytime: residents away at work') : 'night-time: most at home'}; ${seasonF > 1 ? `tourist season ×${seasonF}` : 'off-season'}`,
  }
}
