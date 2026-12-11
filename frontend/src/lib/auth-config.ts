/**
 * Shared `/api/auth/config` lookup.
 *
 * The sign-in page, the header and the registration page all need to know
 * whether password login and self-service registration are enabled. One
 * module-level promise is shared so a page view costs at most one request.
 */
import { useEffect, useState } from 'react'

import type { AuthConfig, AuthProvider } from '../api/schemas'
import { auth } from '../api/endpoints'

/** Assumed when the config request fails: the API stays the authority. */
const FALLBACK: AuthConfig = {
  local_login_enabled: true,
  registration_enabled: true,
  anonymous_access_enabled: true,
  two_factor_enabled: true,
  providers: [],
}

let cached: Promise<AuthConfig> | null = null

export function loadAuthConfig(): Promise<AuthConfig> {
  if (!cached) {
    cached = auth.config().catch(() => {
      cached = null
      return FALLBACK
    })
  }
  return cached
}

/** The deployment's sign-in configuration, or `null` while loading. */
export function useAuthConfig(): AuthConfig | null {
  const [config, setConfig] = useState<AuthConfig | null>(null)

  useEffect(() => {
    let active = true
    loadAuthConfig().then((value) => {
      if (active) setConfig(value)
    })
    return () => {
      active = false
    }
  }, [])

  return config
}

/**
 * The only OpenID Connect provider, when password login is off and there is no
 * choice to present. Sign-in controls should then link straight to the
 * provider instead of routing through `/login`.
 */
export function soleProvider(config: AuthConfig | null): AuthProvider | null {
  return config !== null &&
    !config.local_login_enabled &&
    config.providers.length === 1
    ? config.providers[0]
    : null
}

/** Where a sign-in control points, preserving `returnTo` for the OIDC flow. */
export function signInHref(config: AuthConfig | null, returnTo?: string): string {
  const provider = soleProvider(config)
  if (!provider) return '/login'
  return returnTo
    ? `${provider.login_url}?return_to=${encodeURIComponent(returnTo)}`
    : provider.login_url
}
