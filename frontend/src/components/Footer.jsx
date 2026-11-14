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
    title: 'Project',
    items: [
      { label: 'Source code', href: 'https://github.com/annet-antony/ignis' },
      { label: 'How it works', href: '/how-it-works', internal: true },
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
                    <a href={it.href} {...(it.internal ? {} : { target: '_blank', rel: 'noreferrer' })}>{it.label}</a>
                  ) : (
                    <span>{it.label}</span>
                  )}
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
      <div className="footer-credits">
        <h3>Data sources and credits</h3>
        <p>
          <b>Active fires:</b> NASA FIRMS, MODIS (Terra, Aqua) and VIIRS (Suomi NPP, NOAA-20, NOAA-21).{' '}
          <b>Burned area:</b> NASA MCD64A1 and VNP64A1; EFFIS burnt areas, © European Union 1995–2026.{' '}
          <b>Weather:</b> NASA POWER; Open-Meteo.{' '}
          <b>Satellite imagery:</b> NASA GIBS (Worldview).{' '}
          <b>Land cover:</b> ESA WorldCover 2021 (CC BY 4.0).{' '}
          <b>Population:</b> WorldPop 2020 (CC BY 4.0).{' '}
          <b>Terrain:</b> Copernicus DEM GLO-30 (© DLR e.V., Airbus); AWS Terrain Tiles.{' '}
          <b>Places and roads:</b> © OpenStreetMap contributors (ODbL).{' '}
          <b>Basemaps:</b> © Esri, Maxar, HERE, Garmin.
        </p>
        <p className="footer-note">Guidance only: always follow your Region’s and Comune’s current rules and the instructions of the emergency services.</p>
      </div>
      <div className="footer-bottom">
        <span>© {YEAR} Ignis. All rights reserved.</span>
        <span>Fire data: NASA FIRMS (MODIS &amp; VIIRS)</span>
      </div>
    </footer>
  )
}
