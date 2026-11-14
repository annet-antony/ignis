// Export a dashboard panel's charts as PNG, SVG or CSV.
// Charts (see charts.jsx) are SVG with their data on the wrapper:
// data-table = {columns, rows}, data-legend = [{name, color}], data-label = "A"/"B".

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const csvCell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))

export const fileName = (title) => title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'chart'

export function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// All chart tables in a container: [{label, columns, rows}].
export function chartTables(container) {
  return [...container.querySelectorAll('[data-table]')].map((el) => ({
    label: el.dataset.label || null,
    ...JSON.parse(el.dataset.table),
  }))
}

export function tablesToCsv(tables) {
  return tables
    .map((t) => {
      const lines = [t.columns, ...t.rows].map((r) => r.map(csvCell).join(','))
      return (t.label ? `# ${t.label}\n` : '') + lines.join('\n')
    })
    .join('\n\n')
}

// Copy an SVG with every computed style written inline, so it renders the
// same outside the page (CSS classes and var() colours would be lost).
const STYLE_PROPS = ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-dasharray', 'opacity', 'font-size', 'font-family', 'font-style', 'font-weight']
function inlineSvg(svg) {
  const clone = svg.cloneNode(true)
  const src = [svg, ...svg.querySelectorAll('*')]
  const dst = [clone, ...clone.querySelectorAll('*')]
  src.forEach((el, i) => {
    const cs = getComputedStyle(el)
    dst[i].setAttribute('style', STYLE_PROPS.map((p) => `${p}:${cs.getPropertyValue(p)}`).join(';'))
  })
  clone.querySelectorAll('title').forEach((t) => t.remove())
  return clone
}

// One standalone SVG: title, then each chart with its label and legend.
export function buildSvg(container, title, subtitle) {
  const W = 960
  const M = 24
  const font = "font-family:'Libre Baskerville',Georgia,serif"
  const parts = [`<text x="${M}" y="34" style="${font};font-size:20px;font-weight:700;fill:#0f766e">${esc(title)}</text>`]
  let y = 44
  if (subtitle) {
    parts.push(`<text x="${M}" y="${y + 16}" style="${font};font-size:13px;fill:#475569">${esc(subtitle)}</text>`)
    y += 24
  }
  y += 12
  for (const el of container.querySelectorAll('[data-table]')) {
    const svg = el.querySelector('svg')
    if (!svg) continue
    if (el.dataset.label) {
      parts.push(`<text x="${M}" y="${y + 14}" style="${font};font-size:14px;font-weight:700;fill:${el.dataset.label === 'B' ? '#3b82f6' : '#f97316'}">${esc(el.dataset.label)}</text>`)
      y += 22
    }
    if (el.dataset.legend) {
      let x = M
      for (const s of JSON.parse(el.dataset.legend)) {
        parts.push(`<rect x="${x}" y="${y + 3}" width="12" height="12" rx="2" fill="${s.color}"/><text x="${x + 17}" y="${y + 13}" style="${font};font-size:12px;fill:#475569">${esc(s.name)}</text>`)
        x += 30 + s.name.length * 7.5
      }
      y += 22
    }
    const vb = svg.viewBox.baseVal
    const w = Math.min(W - 2 * M, vb.width * 2.6)
    const h = (vb.height * w) / vb.width
    const clone = inlineSvg(svg)
    clone.removeAttribute('style')
    clone.setAttribute('x', M)
    clone.setAttribute('y', y)
    clone.setAttribute('width', w)
    clone.setAttribute('height', h)
    clone.setAttribute('overflow', 'visible')
    parts.push(new XMLSerializer().serializeToString(clone))
    y += h + 20
  }
  const H = Math.ceil(y + 8)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#ffffff"/>${parts.join('')}</svg>`
}

export function downloadChart(container, title, format, subtitle) {
  const name = fileName(title)
  if (format === 'csv') {
    saveBlob(new Blob([tablesToCsv(chartTables(container))], { type: 'text/csv;charset=utf-8' }), `${name}.csv`)
    return
  }
  const svg = buildSvg(container, title, subtitle)
  if (format === 'svg') {
    saveBlob(new Blob([svg], { type: 'image/svg+xml' }), `${name}.svg`)
    return
  }
  // PNG at 2× for sharp text.
  const img = new Image()
  img.onload = () => {
    const canvas = document.createElement('canvas')
    canvas.width = img.width * 2
    canvas.height = img.height * 2
    const ctx = canvas.getContext('2d')
    ctx.scale(2, 2)
    ctx.drawImage(img, 0, 0)
    canvas.toBlob((b) => b && saveBlob(b, `${name}.png`), 'image/png')
  }
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}
