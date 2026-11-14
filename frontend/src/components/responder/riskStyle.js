// Shared colours and wording for the responder view.

export const LEVELS = ['Low', 'Moderate', 'High', 'Very high', 'Extreme']
// Colour-blind safe: blue for low, then lightness falls from light amber to dark
// red, so the order reads correctly without telling hues apart (no red/green pair).
export const LEVEL_RGB = {
  Low: [69, 117, 180],
  Moderate: [242, 183, 5],
  High: [232, 89, 12],
  'Very high': [190, 30, 30],
  Extreme: [100, 10, 30],
}
export const levelColor = (level) => LEVEL_RGB[level] ?? [148, 163, 184]
export const levelHex = (level) => `rgb(${levelColor(level).join(',')})`
// Darker shades of the same ramp for text on white (light amber is too faint as text).
const LEVEL_TEXT = { Low: '#2c5a94', Moderate: '#8a6500', High: '#b8460a', 'Very high': '#a01818', Extreme: '#640a1e' }
export const levelTextHex = (level) => LEVEL_TEXT[level] ?? '#475569'

export const ACTION_COLORS = {
  'Evacuate now': [190, 30, 30],
  'Prepare to evacuate': [232, 89, 12],
  Monitor: [242, 183, 5],
  'No action': [148, 163, 184],
}

export const RESOURCE_STYLE = {
  crew: { letter: 'C', color: [15, 118, 110, 255], name: 'Ground crews' },
  command: { letter: 'HQ', color: [30, 64, 175, 255], name: 'Command / staging' },
  protect: { letter: 'P', color: [147, 51, 234, 255], name: 'Structure protection' },
  water: { letter: 'W', color: [2, 132, 199, 255], name: 'Water source' },
  air: { letter: 'A', color: [190, 18, 60, 255], name: 'Aerial attack' },
}

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const dayName = (iso) => DAY[new Date(iso + 'T12:00:00Z').getUTCDay()]
export const shortDate = (iso) => {
  const d = new Date(iso + 'T12:00:00Z')
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]}`
}
export const fmtNum = (v, d = 0) => (v ?? 0).toLocaleString('en-GB', { maximumFractionDigits: d })
export const fmtHours = (h) => (h == null ? '–' : h < 1 ? `${Math.round(h * 60)} min` : `${h.toFixed(1)} h`)

// Plain-language reading of a driver's effect (log ratio vs a usual day).
export function driverText(d) {
  const pct = Math.round((Math.exp(d.effect) - 1) * 100)
  const up = d.effect > 0
  const words = {
    heat: up ? 'Hotter than usual' : 'Cooler than usual',
    dry_air: up ? 'Drier air than usual' : 'More humid than usual',
    wind: up ? 'Windier than usual' : 'Calmer than usual',
    rain: up ? 'Less rain than usual' : 'Rain expected',
    drought: up ? 'Dry fuels (long dry spell)' : 'Moist fuels after rain',
  }
  return { text: words[d.key] ?? d.label, pct, up }
}
