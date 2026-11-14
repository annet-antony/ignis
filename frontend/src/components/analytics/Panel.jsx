// Dashboard tiles: collapsible sections, and panels whose charts can be
// enlarged into a detailed view and downloaded as PNG, SVG or CSV.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { DetailContext, fmt } from './charts.jsx'
import { chartTables, downloadChart } from './exportChart.js'

// What is being analysed, for chart titles in the detail view and exports.
export const ScopeContext = createContext('')

export function Section({ title, children, defaultOpen = true }) {
  return (
    <details className="dash-section" open={defaultOpen}>
      <summary>{title}</summary>
      <div className="dash-body">{children}</div>
    </details>
  )
}

const ICONS = {
  expand: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  download: 'M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5M5 19h14',
  close: 'M6 6l12 12M18 6L6 18',
}
const Icon = ({ name }) => (
  <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d={ICONS[name]} />
  </svg>
)

// Download button with a small PNG / SVG / CSV menu.
function DownloadMenu({ target, title, scope, labelled }) {
  const [open, setOpen] = useState(false)
  const root = useRef(null)
  useEffect(() => {
    if (!open) return
    const off = (e) => !root.current?.contains(e.target) && setOpen(false)
    document.addEventListener('pointerdown', off)
    return () => document.removeEventListener('pointerdown', off)
  }, [open])
  const save = (format) => {
    setOpen(false)
    downloadChart(target.current, title, format, scope)
  }
  return (
    <div className="dl-menu" ref={root}>
      <button type="button" className={labelled ? 'btn dl-btn' : 'icon-btn'} aria-label={`Download ${title}`} aria-expanded={open} title="Download" onClick={() => setOpen((o) => !o)}>
        <Icon name="download" />{labelled && 'Download'}
      </button>
      {open && (
        <div className="dl-pop" role="menu">
          <button role="menuitem" onClick={() => save('png')}>PNG image</button>
          <button role="menuitem" onClick={() => save('svg')}>SVG (vector)</button>
          <button role="menuitem" onClick={() => save('csv')}>CSV data</button>
        </div>
      )}
    </div>
  )
}

// Per-series summary of the charts' numbers (total, mean, highest, lowest).
function SummaryTable({ tables }) {
  const rows = []
  for (const t of tables) {
    if (t.columns.length > 4 || !t.rows.length) continue
    t.columns.slice(1).forEach((col, k) => {
      const vals = t.rows.map((r) => r[k + 1]).filter((v) => typeof v === 'number')
      if (!vals.length) return
      const total = vals.reduce((acc, v) => acc + v, 0)
      const hi = Math.max(...vals)
      const lo = Math.min(...vals)
      rows.push({
        name: [t.label, t.columns.length > 2 || !t.label ? col : null].filter(Boolean).join(' · '),
        n: vals.length,
        total,
        mean: total / vals.length,
        max: hi,
        maxAt: t.rows.find((r) => r[k + 1] === hi)[0],
        min: lo,
        minAt: t.rows.find((r) => r[k + 1] === lo)[0],
      })
    })
  }
  if (!rows.length) return null
  return (
    <table className="dist-table summary-table">
      <thead><tr><th>Series</th><th>Points</th><th>Total</th><th>Mean</th><th>Highest</th><th>Lowest</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.name}>
            <th scope="row">{r.name}</th>
            <td>{fmt(r.n)}</td>
            <td>{fmt(r.total, 1)}</td>
            <td>{fmt(r.mean, 2)}</td>
            <td>{fmt(r.max, 2)} <small>({r.maxAt})</small></td>
            <td>{fmt(r.min, 2)} <small>({r.minAt})</small></td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

const MAX_TABLE_ROWS = 400

// Full-screen tile: the chart drawn larger and denser, its summary and data.
function ChartModal({ title, note, scope, children, onClose }) {
  const body = useRef(null)
  const closeBtn = useRef(null)
  const [tables, setTables] = useState([])
  useLayoutEffect(() => setTables(chartTables(body.current)), [])
  useEffect(() => {
    const key = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', key)
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeBtn.current?.focus()
    return () => {
      window.removeEventListener('keydown', key)
      document.body.style.overflow = overflow
    }
  }, [onClose])
  const nRows = tables.reduce((acc, t) => acc + t.rows.length, 0)
  return createPortal(
    // Stop clicks here reaching the tile behind (React events bubble through portals).
    <div className="chart-modal-backdrop" onClick={(e) => { e.stopPropagation(); onClose() }} onKeyDown={(e) => e.stopPropagation()}>
      <div className="chart-modal" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <header className="chart-modal-head">
          <div className="chart-modal-title">
            <h3>{title}</h3>
            {scope && <p>{scope}</p>}
          </div>
          <DownloadMenu target={body} title={title} scope={scope} labelled />
          <button type="button" className="icon-btn" ref={closeBtn} aria-label="Close" title="Close (Esc)" onClick={onClose}><Icon name="close" /></button>
        </header>
        <div className="chart-modal-body" ref={body}>
          <DetailContext.Provider value={true}>{children}</DetailContext.Provider>
        </div>
        {note && <p className="hint">{note}</p>}
        <SummaryTable tables={tables} />
        {nRows > 0 && (
          <details className="data-details">
            <summary>Data table ({fmt(nRows)} rows)</summary>
            <div className="data-scroll">
              {tables.map((t, i) => (
                <table key={i} className="dist-table">
                  {t.label && <caption>{t.label}</caption>}
                  <thead><tr>{t.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
                  <tbody>
                    {t.rows.slice(0, MAX_TABLE_ROWS).map((r, j) => (
                      <tr key={j}>{r.map((v, k) => (k ? <td key={k}>{typeof v === 'number' ? fmt(v, 3) : v}</td> : <th key={k} scope="row">{v}</th>))}</tr>
                    ))}
                  </tbody>
                </table>
              ))}
              {tables.some((t) => t.rows.length > MAX_TABLE_ROWS) && <p className="hint">Showing the first {MAX_TABLE_ROWS} rows; the CSV download has them all.</p>}
            </div>
          </details>
        )}
      </div>
    </div>,
    document.body,
  )
}

// A dashboard tile. Tiles holding a chart open a detailed view when clicked
// and can be downloaded as PNG, SVG or CSV.
export function Panel({ title, wide, children, note }) {
  const scope = useContext(ScopeContext)
  const body = useRef(null)
  const [isChart, setIsChart] = useState(false)
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  useLayoutEffect(() => {
    setIsChart(Boolean(body.current?.querySelector('[data-table]')))
  })
  const enlarge = () => {
    if (window.getSelection()?.toString()) return // let people select text
    setOpen(true)
  }
  return (
    <div
      className={`stats-card ${wide ? 'wide' : ''} ${isChart ? 'zoomable' : ''}`}
      onClick={isChart ? enlarge : undefined}
      onKeyDown={isChart ? (e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          setOpen(true)
        }
      } : undefined}
      tabIndex={isChart ? 0 : undefined}
      title={isChart ? 'Click for a detailed view' : undefined}
    >
      <div className="card-head">
        <h3>{title}</h3>
        {isChart && (
          <div className="card-tools" onClick={(e) => e.stopPropagation()}>
            <DownloadMenu target={body} title={title} scope={scope} />
            <button type="button" className="icon-btn" aria-label={`Enlarge ${title}`} title="Enlarge" onClick={() => setOpen(true)}><Icon name="expand" /></button>
          </div>
        )}
      </div>
      <div ref={body}>{children}</div>
      {note && <p className="hint">{note}</p>}
      {open && <ChartModal title={title} note={note} scope={scope} onClose={close}>{children}</ChartModal>}
    </div>
  )
}
