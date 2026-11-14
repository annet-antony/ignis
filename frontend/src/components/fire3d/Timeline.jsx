import { useEffect, useMemo, useRef } from 'react'

const DAY = 1440
const MAX_BARS = 366

export const SPEEDS = [
  { label: '1 h / s', value: 60 },
  { label: '6 h / s', value: 6 * 60 },
  { label: '1 day / s', value: DAY },
  { label: '3 days / s', value: 3 * DAY },
  { label: '1 week / s', value: 7 * DAY },
  { label: '1 month / s', value: 30 * DAY },
]

const fmtDate = (t0, minutes, withTime) => {
  const d = new Date(Date.parse(t0 + 'Z') + minutes * 60000)
  const date = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  return withTime ? `${date}, ${d.toISOString().slice(11, 16)} UTC` : date
}

// Play-through of the selected period. The bars behind the slider show
// detections per day (or per bin of days for long ranges), so fire days stand
// out and a click on a bar jumps there.
export default function Timeline({ t0, nDays, daily, now, setNow, playing, setPlaying, speed, setSpeed }) {
  const end = nDays * DAY
  const raf = useRef(0)
  const nowRef = useRef(now)
  nowRef.current = now

  // Animation loop: advance `now` by `speed` simulated minutes per real second.
  useEffect(() => {
    if (!playing) return
    let last = performance.now()
    const tick = (ts) => {
      const dt = Math.min(0.25, (ts - last) / 1000) // don't jump after a background tab
      last = ts
      const next = Math.min(end, nowRef.current + speed * dt)
      nowRef.current = next
      setNow(next)
      if (next >= end) setPlaying(false)
      else raf.current = requestAnimationFrame(tick)
    }
    raf.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf.current)
  }, [playing, speed, end, setNow, setPlaying])

  const bins = useMemo(() => {
    const size = Math.max(1, Math.ceil(nDays / MAX_BARS))
    const out = []
    for (let i = 0; i < nDays; i += size) {
      let sum = 0
      for (let j = i; j < Math.min(nDays, i + size); j++) sum += daily[j]
      out.push({ start: i, size, sum })
    }
    const max = Math.max(1, ...out.map((b) => b.sum))
    return { size, max, out }
  }, [daily, nDays])

  const nowDay = Math.min(nDays - 1, Math.floor(now / DAY))
  const todayCount = daily[nowDay] || 0

  function togglePlay() {
    if (!playing && now >= end) setNow(0) // replay from the start
    setPlaying(!playing)
  }

  return (
    <div className="timeline">
      <div className="timeline-row">
        <button className="tl-btn" onClick={() => setNow((n) => Math.max(0, Math.floor(n / DAY - 1e-6) * DAY))} aria-label="Previous day">‹</button>
        <button className="tl-btn play" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'}>
          {playing ? (
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor" /></svg>
          ) : (
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M8 5l11 7-11 7z" fill="currentColor" /></svg>
          )}
        </button>
        <button className="tl-btn" onClick={() => setNow((n) => Math.min(end, (Math.floor(n / DAY) + 1) * DAY))} aria-label="Next day">›</button>
        <div className="tl-label">
          <strong>{fmtDate(t0, Math.min(now, end - 1), true)}</strong>
          <span className={todayCount ? 'fire-day' : ''}>
            {todayCount ? `🔥 ${todayCount} detections this day` : 'No detections this day'}
          </span>
        </div>
        <div className="tl-main">
        <div className="tl-track">
        <svg className="tl-bars" viewBox={`0 0 ${bins.out.length} 100`} preserveAspectRatio="none" aria-hidden="true">
          {bins.out.map((b, i) => {
            if (!b.sum) return null
            const h = Math.max(6, Math.sqrt(b.sum / bins.max) * 100)
            const past = b.start <= nowDay
            return <rect key={i} x={i + 0.1} y={100 - h} width={0.8} height={h} className={past ? 'past' : 'future'} />
          })}
          <rect x={Math.floor(nowDay / bins.size)} y="0" width="1" height="100" className="cursor" />
        </svg>
        <input
          type="range"
          className="tl-range"
          min={0}
          max={end}
          step={60}
          value={Math.round(now)}
          onChange={(e) => {
            setPlaying(false)
            setNow(+e.target.value)
          }}
          aria-label="Time"
        />
      </div>
        <div className="tl-ends">
          <span>{fmtDate(t0, 0)}</span>
          {bins.size > 1 && <span className="muted">each bar = {bins.size} days</span>}
          <span>{fmtDate(t0, end - 1)}</span>
        </div>
        </div>
        <select className="tl-speed" value={speed} onChange={(e) => setSpeed(+e.target.value)} aria-label="Playback speed">
          {SPEEDS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
      </div>
    </div>
  )
}
