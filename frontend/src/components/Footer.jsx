const YEAR = new Date().getFullYear()

const COLUMNS = [
  {
    title: 'Platform',
    items: [
      { label: 'Fire map' },
      { label: 'Burning calendar' },
      { label: 'Burn advisories' },
      { label: 'Risk reports' },
    ],
  },
  {
    title: 'Data',
    items: [
      { label: 'NASA FIRMS', href: 'https://firms.modaps.eosdis.nasa.gov/' },
      { label: 'MODIS', href: 'https://modis.gsfc.nasa.gov/' },
      { label: 'VIIRS', href: 'https://www.earthdata.nasa.gov/data/instruments/viirs' },
    ],
  },
  {
    title: 'Project',
    items: [
      { label: 'Source code', href: 'https://github.com/annet-antony/astroBoo' },
      { label: 'About Ignis' },
      { label: 'Contact' },
    ],
  },
]

// Items without an href are features or pages that don't exist yet, so they
// render as plain text instead of dead links.
export default function Footer() {
  return (
    <footer className="footer" id="contact">
      <div className="footer-inner">
        <div className="footer-brand">
          <div className="brand">
            <span className="brand-mark">🔥</span>
            <span>Ignis</span>
          </div>
          <p>Twenty-five years of MODIS and VIIRS fire detections in one record, for the people who act on it.</p>
        </div>
        {COLUMNS.map((col) => (
          <nav key={col.title} className="footer-col" aria-label={col.title}>
            <h3>{col.title}</h3>
            <ul>
              {col.items.map((it) => (
                <li key={it.label}>
                  {it.href ? (
                    <a href={it.href} target="_blank" rel="noreferrer">{it.label}</a>
                  ) : (
                    <span>{it.label}</span>
                  )}
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
      <div className="footer-bottom">
        <span>© {YEAR} Ignis. All rights reserved.</span>
        <span>Fire data: NASA FIRMS (MODIS &amp; VIIRS)</span>
      </div>
    </footer>
  )
}
