import { useEffect, useState } from 'react'

const Icon = ({ d, size = 14 }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d}
  </svg>
)

// Typical map buttons, stacked on the map: zoom, compass, 2D/3D, fit to area,
// my location and fullscreen.
export default function MapControls({ viewState, setViewState, onFit, fullscreenTarget }) {
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [locating, setLocating] = useState(false)
  const is3d = viewState.pitch > 5

  useEffect(() => {
    const onChange = () => setIsFullscreen(document.fullscreenElement === fullscreenTarget.current)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [fullscreenTarget])

  const ease = (patch) => setViewState((v) => ({ ...v, ...patch(v), transitionDuration: 300, transitionInterpolator: undefined }))

  function locate() {
    if (!navigator.geolocation) return
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setLocating(false)
        ease(() => ({ longitude: coords.longitude, latitude: coords.latitude, zoom: 10, transitionDuration: 900 }))
      },
      () => setLocating(false),
      { timeout: 10000 },
    )
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen()
    else fullscreenTarget.current?.requestFullscreen?.()
  }

  return (
    <div className="map-controls">
      <div className="ctrl-group">
        <button onClick={() => ease((v) => ({ zoom: Math.min(16, v.zoom + 1) }))} aria-label="Zoom in" title="Zoom in">
          <Icon d={<path d="M12 5v14M5 12h14" />} />
        </button>
        <button onClick={() => ease((v) => ({ zoom: Math.max(1, v.zoom - 1) }))} aria-label="Zoom out" title="Zoom out">
          <Icon d={<path d="M5 12h14" />} />
        </button>
      </div>

      <div className="ctrl-group">
        <button onClick={() => ease(() => ({ bearing: 0 }))} aria-label="Reset north" title="Reset north">
          <span className="compass" style={{ transform: `rotate(${-viewState.bearing}deg)` }}>
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
              <path d="M12 3l3.5 9h-7z" fill="#ef4444" />
              <path d="M12 21l-3.5-9h7z" fill="currentColor" opacity="0.55" />
            </svg>
          </span>
        </button>
        <button
          onClick={() => ease(() => (is3d ? { pitch: 0, bearing: 0 } : { pitch: 50, bearing: -15 }))}
          aria-label={is3d ? 'Switch to 2D' : 'Switch to 3D'}
          title={is3d ? 'Switch to 2D' : 'Switch to 3D'}
          className="text-btn"
        >
          {is3d ? '2D' : '3D'}
        </button>
      </div>

      <div className="ctrl-group">
        <button onClick={onFit} aria-label="Fit to selected area" title="Fit to selected area">
          <Icon d={<><rect x="4.5" y="4.5" width="15" height="15" rx="1.5" strokeDasharray="3 2.6" /><circle cx="12" cy="12" r="1.6" fill="currentColor" /></>} />
        </button>
        <button onClick={locate} aria-label="Go to my location" title="Go to my location" className={locating ? 'busy' : ''}>
          <Icon d={<><circle cx="12" cy="12" r="4" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /></>} />
        </button>
        <button onClick={toggleFullscreen} aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'} title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}>
          {isFullscreen ? (
            <Icon d={<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />} />
          ) : (
            <Icon d={<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />} />
          )}
        </button>
      </div>
    </div>
  )
}
