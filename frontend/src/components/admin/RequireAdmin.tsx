import { Navigate, useLocation } from 'react-router-dom'
import type { ReactNode } from 'react'

import { useAuth } from '../../lib/auth-context'
import { signInHref, useAuthConfig } from '../../lib/auth-config'
import { EmptyState, LoadingState } from '../primitives/StateViews'
import { ShieldLockIcon } from '@primer/octicons-react'

/**
 * Gates a route behind the global administrator flag.
 *
 * Use inside `RequireAuth`; an anonymous caller falls back to the normal
 * sign-in flow, while a signed-in non-administrator gets an explicit refusal
 * instead of a silently empty page.
 */
export function RequireAdmin({ children }: { children: ReactNode }) {
  const { status, user } = useAuth()
  const location = useLocation()
  const config = useAuthConfig()
  const from = `${location.pathname}${location.search}`

  if (status === 'loading' || config === null) {
    return <LoadingState label="Checking administrator access…" />
  }

  if (status === 'anonymous') {
    return <Navigate to={signInHref(config)} replace state={{ from }} />
  }

  if (!user?.is_admin) {
    return (
      <EmptyState
        icon={<ShieldLockIcon size={24} aria-hidden="true" />}
        title="Administrator access required"
        description="Your account does not have permission to open the administration panel."
        action={
          <a href="/" className="text-sm text-accent hover:underline">
            Back to Lighthouse
          </a>
        }
      />
    )
  }

  return <>{children}</>
}
