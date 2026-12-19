import { LightBulbIcon } from '@primer/octicons-react'
import { Link, NavLink } from 'react-router-dom'

import { useAuth } from '../lib/auth-context'
import { signInHref, soleProvider, useAuthConfig } from '../lib/auth-config'
import { cx } from '../lib/cx'
import { AvatarMenu } from './AvatarMenu'
import { AnchorButton, LinkButton } from './primitives/Button'
import { Spinner } from './primitives/StateViews'
import { SearchBox } from './SearchBox'
import { ThemeToggle } from './ThemeToggle'

function navLinkClass({ isActive }: { isActive: boolean }): string {
  return cx(
    'rounded-md px-2 py-1 text-sm font-medium hover:bg-neutral-subtle',
    isActive ? 'bg-neutral-subtle text-foreground' : 'text-muted',
  )
}

export function Header() {
  const { status, user } = useAuth()
  const config = useAuthConfig()
  const showRegister = config?.registration_enabled ?? true

  // With anonymous access disabled the Explore page and search need a session;
  // showing them on the sign-in page would only bounce the visitor back.
  const showExplore = user !== null || config?.anonymous_access_enabled !== false

  // With a single provider and no password login there is no choice to make:
  // link straight to the provider instead of routing through `/login`, which
  // would only show a "Redirecting…" page for a moment.
  const sole = soleProvider(config)
  const signIn = signInHref(config)

  return (
    <header className="sticky top-0 z-20 border-b border-border bg-canvas-default">
      <div className="mx-auto flex w-full max-w-7xl items-center gap-3 px-4 py-3">
        <Link
          to="/"
          className="flex shrink-0 items-center gap-2 text-base font-semibold"
          aria-label="Lighthouse home"
        >
          <LightBulbIcon size={22} aria-hidden="true" className="text-accent" />
          <span className="hidden sm:inline">Lighthouse</span>
        </Link>

        <nav aria-label="Main" className="flex items-center gap-1">
          {showExplore ? (
            <NavLink to="/" end className={navLinkClass}>
              Explore
            </NavLink>
          ) : null}
          {user ? (
            <>
              <NavLink to="/tags" className={navLinkClass}>
                Tags
              </NavLink>
              <NavLink to="/dashboard" className={navLinkClass}>
                Dashboard
              </NavLink>
              <NavLink to="/analytics" className={navLinkClass}>
                Analytics
              </NavLink>
              {user.is_admin ? (
                <NavLink to="/admin" className={navLinkClass}>
                  Admin
                </NavLink>
              ) : null}
            </>
          ) : null}
        </nav>

        <div className="ml-auto flex flex-1 items-center justify-end gap-3">
          {showExplore ? (
            <div className="hidden w-full max-w-xs sm:block">
              <SearchBox />
            </div>
          ) : null}
          <ThemeToggle />
          {status === 'loading' ? (
            <Spinner className="text-muted" />
          ) : user ? (
            <AvatarMenu />
          ) : (
            <div className="flex items-center gap-2">
              {sole ? (
                <AnchorButton
                  href={signIn}
                  size="sm"
                  aria-label={`Sign in with ${sole.display_name}`}
                >
                  Sign in
                </AnchorButton>
              ) : (
                <LinkButton to={signIn} size="sm">
                  Sign in
                </LinkButton>
              )}
              {showRegister ? (
                <LinkButton to="/register" size="sm" variant="primary">
                  Sign up
                </LinkButton>
              ) : null}
            </div>
          )}
        </div>
      </div>

      {showExplore ? (
        <div className="border-t border-border px-4 py-2 sm:hidden">
          <SearchBox />
        </div>
      ) : null}
    </header>
  )
}
