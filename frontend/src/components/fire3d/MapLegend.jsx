import { useRef, useState } from 'react'
import { AGE_STOPS, HEX_COLORS, HEX_COLORS_B } from './layers.js'

const rgb = (c) => `rgb(${c.join(',')})`

// Small legend floating over the map (top right by default). Drag it by its
// header to move it out of the way, or minimise it to a single chip.
export default function MapLegend({ showWind, showCompareArea, showFiresB, fireTypes, hexTip }) {
  // Open by default; on phones it starts minimised so it doesn't cover the map.
  const [open, setOpen] = useState(() => !window.matchMedia('(max-width: 768px)').matches)
  const [pos, setPos] = useState({ right: 12, top: 12 })
  const box = useRef(null)

  function startDrag(e) {
    if (e.target.closest('button')) return
    const parent = box.current.parentElement.getBoundingClientRect()
    const start = { x: e.clientX, y: e.clientY, ...pos }
    const { width, height } = box.current.getBoundingClientRect()
    const move = (ev) => {
      const right = Math.min(parent.width - width - 4, Math.max(4, start.right - (ev.clientX - start.x)))
      const top = Math.min(parent.height - height - 4, Math.max(4, start.top + (ev.clientY - start.y)))
      setPos({ right, top })
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  return (
    <div className={`map-legend ${open ? 'open' : ''}`} ref={box} style={{ right: pos.right, top: pos.top }}>
      <div className="legend-head" onPointerDown={startDrag} title="Drag to move">
        <span>Legend</span>
        <button onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={open ? 'Minimise legend' : 'Show legend'}>
          {open ? '–' : '+'}
        </button>
      </div>
      {open && (
        <div className="legend-body">
          {fireTypes ? (
            <div className="lg-row">
              <span className="lg-title">Fire type</span>
              {fireTypes.map((t) => (
                <span key={t.key} className={`lg-inline ${t.hidden ? 'lg-off' : ''}`}><i className="lg-dot" style={{ background: t.color }} />{t.label}</span>
              ))}
            </div>
          ) : (
          <div className="lg-row">
            <span className="lg-title">Fire age</span>
            <div className="legend-bar">{AGE_STOPS.map((s) => <span key={s.label} style={{ background: rgb(s.color) }} />)}</div>
            <div className="legend-labels"><span>New</span><span>1 day</span><span>Ash</span></div>
          </div>
          )}
          {fireTypes ? (
            <div className="lg-row">
              <span className="lg-title">Hexagons</span>
              <span className="lg-note">Colour = main fire type (above)</span>
              <span className="lg-note">Height = fire intensity, total FRP (3D view)</span>
            </div>
          ) : (
            <div className="lg-row">
              <span className="lg-title">Hexagons · total FRP</span>
              <div className="legend-bar">{HEX_COLORS.map((c) => <span key={c.join()} style={{ background: rgb(c) }} />)}</div>
              <div className="legend-labels"><span>Low</span><span>High</span></div>
              <span className="lg-note">Height = detections (3D view)</span>
            </div>
          )}
          {hexTip && (
            <div className="lg-row lg-tip">
              <span className="lg-title">Compare hexagons</span>
              <span>Click a hexagon to see its profile, then click a second one to compare them side by side.</span>
            </div>
          )}
          {showFiresB && (
            <div className="lg-row">
              <span className="lg-title">Comparison (B) fires</span>
              <div className="legend-bar">{HEX_COLORS_B.map((c) => <span key={c.join()} style={{ background: rgb(c) }} />)}</div>
              <span className="lg-note">Aligned by day number with A</span>
            </div>
          )}
          {showWind && (
            <div className="lg-row inline"><span className="lg-swatch wind" />Wind, pointing downwind</div>
          )}
          <div className="lg-row inline"><span className="lg-swatch area-a" />{showCompareArea ? 'Area A' : 'Selected area'}</div>
          {showCompareArea && <div className="lg-row inline"><span className="lg-swatch area-b" />Area B</div>}
        </div>
      )}
    </div>
  )
}
