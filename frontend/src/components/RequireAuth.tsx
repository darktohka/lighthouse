import { useEffect, type ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'

import { useAuth } from '../lib/auth-context'
import { signInHref, soleProvider, useAuthConfig } from '../lib/auth-config'
import { LoadingState } from './primitives/StateViews'

/** Gates a route behind an authenticated session. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { status } = useAuth()
  const location = useLocation()
  const config = useAuthConfig()
  const from = `${location.pathname}${location.search}`
  const provider = soleProvider(config)

  // With a single provider and no password login, go straight to the provider
  // in a full-page navigation: `/login` would only render a redirect page for
  // a moment. `replace` keeps the back button out of the sign-in loop.
  useEffect(() => {
    if (status === 'anonymous' && provider) {
      window.location.replace(signInHref(config, from))
    }
  }, [status, provider, config, from])

  if (
    status === 'loading' ||
    (status === 'anonymous' && (provider !== null || config === null))
  ) {
    return <LoadingState label="Checking your session…" />
  }

  if (status === 'anonymous') {
    return <Navigate to={signInHref(config)} replace state={{ from }} />
  }

  return <>{children}</>
}
