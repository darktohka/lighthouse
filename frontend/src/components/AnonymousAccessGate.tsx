import { useEffect, type ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'

import { signInHref, soleProvider, useAuthConfig } from '../lib/auth-config'
import { useAuth } from '../lib/auth-context'
import { LoadingState } from './primitives/StateViews'

/**
 * Routes that stay reachable while anonymous access is disabled. They are the
 * sign-in flow itself: the browser must be able to render the login/register
 * forms, finish an OpenID Connect callback and recover a forgotten password.
 */
const AUTH_PATHS = [
  '/login',
  '/register',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
  '/oidc/callback',
]

function isAuthPath(pathname: string): boolean {
  return AUTH_PATHS.some(
    (path) => pathname === path || pathname.startsWith(`${path}/`),
  )
}

/**
 * Sends anonymous visitors to the sign-in page when the deployment has
 * `ANONYMOUS_ACCESS_ENABLED=false`. With password login disabled and exactly one
 * OpenID Connect provider, the provider is entered directly so the user never
 * sees a sign-in page that has no choices.
 */
export function AnonymousAccessGate({ children }: { children: ReactNode }) {
  const { status } = useAuth()
  const config = useAuthConfig()
  const location = useLocation()
  const from = `${location.pathname}${location.search}`
  const provider = soleProvider(config)
  const allowed = isAuthPath(location.pathname)
  const restricted =
    status === 'anonymous' &&
    config !== null &&
    !config.anonymous_access_enabled

  useEffect(() => {
    if (restricted && !allowed && provider) {
      window.location.replace(signInHref(config, from))
    }
  }, [restricted, allowed, provider, config, from])

  // The sign-in flow itself must render even while the session is resolving.
  if (allowed) return <>{children}</>

  if (status === 'loading' || (status === 'anonymous' && config === null)) {
    return <LoadingState label="Checking your session…" />
  }

  if (restricted) {
    // The effect above performs a full-page navigation to the only provider.
    if (provider) return <LoadingState label="Redirecting to sign in…" />
    return <Navigate to={signInHref(config)} replace state={{ from }} />
  }

  return <>{children}</>
}
