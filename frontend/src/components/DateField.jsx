import { useEffect, useMemo, useRef, useState } from 'react'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']

const pad = (n) => String(n).padStart(2, '0')
const iso = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`
const parse = (s) => {
  const [y, m, d] = s.split('-').map(Number)
  return { y, m: m - 1, d }
}
const daysIn = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
const label = (s) => {
  const { y, m, d } = parse(s)
  return `${d} ${MONTHS[m].slice(0, 3)} ${y}`
}

// A date button that opens a calendar. Month and year have their own
// dropdowns so jumping to e.g. July 2007 takes two clicks; days outside
// [min, max] are disabled. `value` may be empty (nothing chosen yet).
export default function DateField({ label: fieldLabel, value, onChange, min, max, placeholder = 'Select a date' }) {
  const [open, setOpen] = useState(false)
  // With no date chosen, the calendar opens on the latest month with data.
  const startView = () => parse(value || max || min || new Date().toISOString().slice(0, 10))
  const [view, setView] = useState(startView)
  const root = useRef(null)

  useEffect(() => {
    if (!open) return
    setView(startView())
    const onDown = (e) => !root.current?.contains(e.target) && setOpen(false)
    const onKey = (e) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const minY = min ? parse(min).y : 2000
  const maxY = max ? parse(max).y : new Date().getUTCFullYear()
  const years = useMemo(() => Array.from({ length: maxY - minY + 1 }, (_, i) => maxY - i), [minY, maxY])

  const cells = useMemo(() => {
    const first = (new Date(Date.UTC(view.y, view.m, 1)).getUTCDay() + 6) % 7 // Monday first
    const out = Array.from({ length: first }, () => null)
    for (let d = 1; d <= daysIn(view.y, view.m); d++) out.push(iso(view.y, view.m, d))
    return out
  }, [view])

  function shiftMonth(delta) {
    setView((v) => {
      const t = v.m + delta
      return { ...v, y: v.y + Math.floor(t / 12), m: ((t % 12) + 12) % 12 }
    })
  }

  const canPrev = !min || iso(view.y, view.m, 1) > min
  const canNext = !max || iso(view.y, view.m, daysIn(view.y, view.m)) < max

  return (
    <div className="field date-field" ref={root}>
      <span>{fieldLabel}</span>
      <button type="button" className="picker-button" onClick={() => setOpen((o) => !o)} aria-haspopup="dialog" aria-expanded={open}>
        <span className={value ? '' : 'placeholder'}>{value ? label(value) : placeholder}</span>
        <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
          <rect x="3.5" y="5" width="17" height="15" rx="2" fill="none" stroke="currentColor" strokeWidth="1.8" />
          <path d="M3.5 10h17M8 3v4M16 3v4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      </button>

      {open && (
        <div className="calendar" role="dialog" aria-label={`${fieldLabel} date`}>
          <div className="cal-head">
            <button type="button" className="cal-nav" onClick={() => shiftMonth(-1)} disabled={!canPrev} aria-label="Previous month">‹</button>
            <select value={view.m} onChange={(e) => setView((v) => ({ ...v, m: +e.target.value }))} aria-label="Month">
              {MONTHS.map((name, i) => <option key={name} value={i}>{name.slice(0, 3)}</option>)}
            </select>
            <select value={view.y} onChange={(e) => setView((v) => ({ ...v, y: +e.target.value }))} aria-label="Year">
              {years.map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
            <button type="button" className="cal-nav" onClick={() => shiftMonth(1)} disabled={!canNext} aria-label="Next month">›</button>
          </div>
          <div className="cal-grid">
            {WEEKDAYS.map((w) => <span key={w} className="cal-wd">{w}</span>)}
            {cells.map((day, i) =>
              day ? (
                <button
                  type="button"
                  key={day}
                  className={`cal-day ${day === value ? 'selected' : ''}`}
                  disabled={(min && day < min) || (max && day > max)}
                  onClick={() => {
                    onChange(day)
                    setOpen(false)
                  }}
                >
                  {parse(day).d}
                </button>
              ) : (
                <span key={`blank-${i}`} />
              ),
            )}
          </div>
        </div>
      )}
    </div>
  )
}
