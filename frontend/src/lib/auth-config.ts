/**
 * Shared `/api/auth/config` lookup.
 *
 * The sign-in page, the header and the registration page all need to know
 * whether password login and self-service registration are enabled. One
 * module-level promise is shared so a page view costs at most one request.
 */
import { useEffect, useState } from 'react'

import type { AuthConfig } from '../api/schemas'
import { auth } from '../api/endpoints'

/** Assumed when the config request fails: the API stays the authority. */
const FALLBACK: AuthConfig = {
  local_login_enabled: true,
  registration_enabled: true,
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
