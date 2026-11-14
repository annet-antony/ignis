import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { ROLE_PATHS, useAuth } from './auth.jsx'
import Login from './pages/Login.jsx'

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

export default function App() {
  const { session } = useAuth()
  const home = session ? ROLE_PATHS[session.role] : '/login'
  return (
    <Routes>
      <Route path="/login" element={session ? <Navigate to={home} replace /> : <Login />} />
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
  )
}
