import { lazy, Suspense, useEffect } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { ROLE_PATHS, useAuth } from './auth.jsx'
import Login from './pages/Login.jsx'
import HowItWorks from './pages/HowItWorks.jsx'

// The 3D map pulls in deck.gl + MapLibre (~1.5 MB), so load it only when needed.
const ScientistMap = lazy(() => import('./pages/ScientistMap.jsx'))
const ResponderMap = lazy(() => import('./pages/ResponderMap.jsx'))
const FarmerMap = lazy(() => import('./pages/FarmerMap.jsx'))

const responder = (
  <Suspense fallback={<div className="page-loading">Loading map…</div>}>
    <ResponderMap />
  </Suspense>
)

function RequireRole({ role, children }) {
  const { session } = useAuth()
  if (!session) return <Navigate to="/login" replace />
  if (session.role !== role) return <Navigate to={ROLE_PATHS[session.role]} replace />
  return children
}

// Each page opens at the top (the map), not at the scroll position of the page
// before it: the role cards sit low on the landing page.
if (typeof history !== 'undefined' && 'scrollRestoration' in history) history.scrollRestoration = 'manual'

function ScrollToTop() {
  const { pathname } = useLocation()
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [pathname])
  return null
}

export default function App() {
  const { session } = useAuth()
  const home = session ? ROLE_PATHS[session.role] : '/login'
  return (
    <>
    <ScrollToTop />
    <Routes>
      <Route path="/login" element={session ? <Navigate to={home} replace /> : <Login />} />
      <Route path="/how-it-works" element={<HowItWorks />} />
      <Route
        path="/scientist"
        element={
          <RequireRole role="scientist">
            <Suspense fallback={<div className="page-loading">Loading map…</div>}>
              <ScientistMap />
            </Suspense>
          </RequireRole>
        }
      />
      <Route
        path="/farmer"
        element={
          <RequireRole role="farmer">
            <Suspense fallback={<div className="page-loading">Loading map…</div>}>
              <FarmerMap />
            </Suspense>
          </RequireRole>
        }
      />
      <Route path="/land-manager" element={<RequireRole role="land_manager">{responder}</RequireRole>} />
      <Route path="/fire-responder" element={<RequireRole role="fire_responder">{responder}</RequireRole>} />
      <Route path="*" element={<Navigate to={home} replace />} />
    </Routes>
    </>
  )
}
