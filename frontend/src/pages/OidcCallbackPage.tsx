import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'

import { AuthLayout } from '../components/AuthLayout'
import { Flash } from '../components/primitives/Flash'
import { Spinner } from '../components/primitives/StateViews'
import { useAuth } from '../lib/auth-context'
import { authErrorMessage } from '../lib/auth-errors'

/** Only same-origin absolute paths are honoured as post-login targets. */
function safeNext(raw: string | null): string {
  if (raw && raw.startsWith('/') && !raw.startsWith('//') && !raw.includes('\\')) {
    return raw
  }
  return '/dashboard'
}

/**
 * Landing page for the OpenID Connect callback.
 *
 * The backend already set the access-token cookie and redirected here with a
 * single-use ticket; exchanging it yields the refresh token, the same way the
 * password login form does.
 */
export function OidcCallbackPage() {
  const { completeOidc } = useAuth()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const [error, setError] = useState<string | null>(null)
  // StrictMode mounts effects twice in development; the ticket is single-use.
  const started = useRef(false)

  const ticket = searchParams.get('ticket')
  const next = safeNext(searchParams.get('next'))

  useEffect(() => {
    if (started.current) return
    started.current = true

    if (!ticket) return

    completeOidc(ticket).then(
      () => navigate(next, { replace: true }),
      (failure: unknown) => setError(authErrorMessage(failure)),
    )
  }, [completeOidc, navigate, next, ticket])

  // Derived during render so a missing ticket needs no state update in the effect.
  const message =
    error ??
    (ticket === null
      ? 'The sign-in response was incomplete. Please try again.'
      : null)

  return (
    <AuthLayout
      title={message ? 'Sign-in failed' : 'Signing you in'}
      subtitle={message ? undefined : 'Finishing the OpenID Connect sign-in…'}
      footer={
        <p>
          <Link to="/login" className="text-accent hover:underline">
            Back to sign in
          </Link>
        </p>
      }
    >
      {message ? (
        <Flash variant="danger">
          <p>{message}</p>
        </Flash>
      ) : (
        <div className="flex items-center gap-2 text-sm text-muted">
          <Spinner />
          <span>Exchanging the sign-in ticket…</span>
        </div>
      )}
    </AuthLayout>
  )
}
