import {
  DeviceDesktopIcon,
  HistoryIcon,
  KeyIcon,
  OrganizationIcon,
  PencilIcon,
  ShieldCheckIcon,
  ShieldLockIcon,
  SignInIcon,
  TrashIcon,
} from '@primer/octicons-react'
import { useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'

import { isApiError } from '../../api/client'
import { admin } from '../../api/endpoints'
import type {
  AdminActivity,
  AdminMembership,
  AdminOidcGrant,
  AdminOwnedNamespace,
  AdminSession,
  LoginEvent,
} from '../../api/schemas'
import { AccountBadges } from '../../components/admin/AdminBits'
import {
  DeleteUserDialog,
  DisableUserDialog,
  EditUserDialog,
  ResetPasswordDialog,
  SetPasswordDialog,
} from '../../components/admin/UserDialogs'
import { ConfirmAction } from '../../components/ConfirmAction'
import { PageHeader } from '../../components/PageHeader'
import { Box, BoxBody, BoxHeader } from '../../components/primitives/Box'
import { Button } from '../../components/primitives/Button'
import { Flash } from '../../components/primitives/Flash'
import { Label } from '../../components/primitives/Label'
import {
  EmptyState,
  ErrorState,
  LoadingState,
} from '../../components/primitives/StateViews'
import {
  Table,
  type TableColumn,
} from '../../components/primitives/Table'
import { StatCard } from '../../components/StatCard'
import { TabNav, TabPanel } from '../../components/Tabs'
import { useAuth } from '../../lib/auth-context'
import { cx } from '../../lib/cx'
import {
  formatBytes,
  formatDateTime,
  formatNumber,
  formatRelativeTime,
} from '../../lib/format'
import { buttonClasses } from '../../lib/ui'
import { useAsync } from '../../lib/useAsync'

const TAB_IDS = [
  'overview',
  'authentication',
  'access',
  'activity',
  'danger',
] as const
type UserTab = (typeof TAB_IDS)[number]

const TABS: ReadonlyArray<{ id: UserTab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'authentication', label: 'Authentication' },
  { id: 'access', label: 'Access' },
  { id: 'activity', label: 'Activity' },
  { id: 'danger', label: 'Danger' },
]

type DialogKind = 'edit' | 'reset' | 'password' | 'disable' | 'delete'

function parseTab(value: string | null): UserTab {
  return TAB_IDS.includes(value as UserTab) ? (value as UserTab) : 'overview'
}

function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1 text-sm">
      <span className="shrink-0 text-muted">{label}</span>
      <span className="min-w-0 break-words text-right">{children}</span>
    </div>
  )
}

function textOrDash(value: string | null | undefined): ReactNode {
  return value && value.length > 0 ? value : <span className="text-muted">—</span>
}

function MenuItem({
  children,
  onClick,
  disabled,
  title,
}: {
  children: ReactNode
  onClick: () => void
  disabled?: boolean
  title?: string
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      title={title}
      onClick={(event) => {
        event.currentTarget.closest('details')?.removeAttribute('open')
        onClick()
      }}
      className="block w-full rounded px-2 py-1.5 text-left text-sm hover:bg-neutral-subtle disabled:cursor-not-allowed disabled:opacity-60"
    >
      {children}
    </button>
  )
}

function ActivityList({ entries }: { entries: readonly AdminActivity[] }) {
  if (entries.length === 0) {
    return (
      <EmptyState
        title="No activity yet"
        description="Administrative changes and account events will appear here."
      />
    )
  }
  return (
    <ul className="divide-y divide-border">
      {entries.map((entry) => (
        <li
          key={entry.id}
          className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-2"
        >
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="text-sm">{entry.summary}</span>
            <Label variant="muted">{entry.kind}</Label>
          </span>
          <time
            className="text-xs text-muted"
            dateTime={entry.created_at}
            title={formatDateTime(entry.created_at)}
          >
            {formatRelativeTime(entry.created_at)}
          </time>
        </li>
      ))}
    </ul>
  )
}

export function AdminUserPage() {
  const params = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const { user: currentUser } = useAuth()

  const rawId = params.id ?? ''
  const parsedId = Number(rawId)
  const validId = /^[1-9]\d*$/.test(rawId) && Number.isSafeInteger(parsedId)
  const id = validId ? parsedId : 0

  const [dialog, setDialog] = useState<DialogKind | null>(null)
  const [flash, setFlash] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const state = useAsync(
    (signal) => admin.users.get(id, { signal }),
    `admin-user:${id}`,
    validId,
  )

  const tab = parseTab(searchParams.get('tab'))

  const selectTab = (next: string) => {
    if (!TAB_IDS.includes(next as UserTab)) return
    const nextParams = new URLSearchParams(searchParams)
    if (next === 'overview') nextParams.delete('tab')
    else nextParams.set('tab', next)
    setSearchParams(nextParams, { replace: true })
  }

  if (!validId) {
    return (
      <div className="space-y-4">
        <PageHeader
          title="User"
          breadcrumbs={
            <Link to="/admin/users" className="text-accent hover:underline">
              Users
            </Link>
          }
        />
        <EmptyState
          title="Invalid user ID"
          description="The address does not contain a valid numeric user identifier."
          action={
            <Link to="/admin/users" className="text-sm text-accent hover:underline">
              Back to users
            </Link>
          }
        />
      </div>
    )
  }

  const detail =
    state.data && state.data.user.id === id ? state.data : null

  if (state.error) {
    return (
      <div className="space-y-4">
        <PageHeader
          title="User"
          breadcrumbs={
            <Link to="/admin/users" className="text-accent hover:underline">
              Users
            </Link>
          }
        />
        <ErrorState error={state.error} onRetry={state.reload} />
      </div>
    )
  }

  if (!detail) {
    return (
      <div className="space-y-4">
        <PageHeader
          title="User"
          breadcrumbs={
            <Link to="/admin/users" className="text-accent hover:underline">
              Users
            </Link>
          }
        />
        <LoadingState label="Loading user…" />
      </div>
    )
  }

  const account = detail.user
  const security = detail.security
  const isSelf = currentUser?.id === account.id
  const name = [account.first_name, account.last_name].filter(Boolean).join(' ')
  const canUnlink = detail.oidc_identities.length > 1 || account.has_password
  const ownedNamespaces = detail.namespaces_owned.length
  const ownedRepositories = detail.namespaces_owned.reduce(
    (total, namespace) => total + namespace.repository_count,
    0,
  )
  const activeSessionCount = security.active_sessions

  const errorText = (error: unknown, fallback: string) =>
    isApiError(error) ? error.message : fallback

  const closeDialog = () => setDialog(null)

  const finishDialog = (message: string) => {
    setDialog(null)
    setFlash(message)
    state.reload()
  }

  const finishDelete = (message: string) => {
    setDialog(null)
    navigate('/admin/users', { replace: true, state: { flash: message } })
  }

  const runInline = (
    key: string,
    task: () => Promise<void>,
    success: string,
  ) => {
    setActionError(null)
    setBusy(key)
    void task().then(
      () => {
        setBusy(null)
        setFlash(success)
        state.reload()
      },
      (error: unknown) => {
        setBusy(null)
        setActionError(errorText(error, 'The action could not be completed.'))
      },
    )
  }

  const enableAccount = () => {
    runInline(
      'enable',
      () => admin.users.enable(account.id),
      `Enabled @${account.username}.`,
    )
  }

  const verifyEmail = () => {
    runInline(
      'verify-email',
      () => admin.users.verifyEmail(account.id),
      `Marked ${account.email} as verified.`,
    )
  }

  const resendVerification = () => {
    setActionError(null)
    setBusy('resend-verification')
    void admin.users.resendVerification(account.id).then(
      (result) => {
        setBusy(null)
        setFlash(
          result.sent && result.email_delivery_enabled
            ? `Sent a verification e-mail to ${account.email}.`
            : 'Generated a verification link, but e-mail delivery is disabled on this instance.',
        )
        state.reload()
      },
      (error: unknown) => {
        setBusy(null)
        setActionError(
          errorText(error, 'The verification e-mail could not be sent.'),
        )
      },
    )
  }

  const resetTwoFactor = () => {
    runInline(
      'reset-2fa',
      () => admin.users.resetTwoFactor(account.id),
      `Reset two-factor authentication for @${account.username}.`,
    )
  }

  const revokeAllSessions = () => {
    setActionError(null)
    setBusy('sessions-all')
    void admin.users.revokeSessions(account.id).then(
      (result) => {
        setBusy(null)
        setFlash(
          result.revoked > 0
            ? `Revoked ${formatNumber(result.revoked)} session${result.revoked === 1 ? '' : 's'}.`
            : 'No active sessions to revoke.',
        )
        state.reload()
      },
      (error: unknown) => {
        setBusy(null)
        setActionError(errorText(error, 'The sessions could not be revoked.'))
      },
    )
  }

  const unlinkIdentity = (identityId: number, provider: string) => {
    runInline(
      `identity:${identityId}`,
      () => admin.users.unlinkIdentity(account.id, identityId),
      `Unlinked the ${provider} identity.`,
    )
  }

  const revokeAppPassword = (appPasswordId: number) => {
    runInline(
      `app-password:${appPasswordId}`,
      () => admin.users.revokeAppPassword(account.id, appPasswordId),
      'Revoked the app password.',
    )
  }

  const deleteServiceAccount = (accountId: number) => {
    runInline(
      `service-account:${accountId}`,
      () => admin.users.deleteServiceAccount(account.id, accountId),
      'Deleted the service account.',
    )
  }

  const revokeSession = (sessionId: string) => {
    runInline(
      `session:${sessionId}`,
      () => admin.users.revokeSession(account.id, sessionId),
      'Revoked the session.',
    )
  }

  const sessionColumns: TableColumn<AdminSession>[] = [
    {
      key: 'client',
      header: 'Client',
      render: (session) => (
        <div className="max-w-xs">
          <p
            className="truncate text-sm"
            title={session.user_agent ?? undefined}
          >
            {session.user_agent ?? 'Unknown client'}
          </p>
          <p className="font-mono text-xs text-muted">
            {session.ip ?? 'Unknown IP'}
          </p>
        </div>
      ),
    },
    {
      key: 'created',
      header: 'Created',
      render: (session) => (
        <span className="whitespace-nowrap">
          {formatDateTime(session.created_at)}
        </span>
      ),
    },
    {
      key: 'last_seen',
      header: 'Last seen',
      render: (session) => (
        <span
          className="whitespace-nowrap"
          title={formatDateTime(session.last_seen_at)}
        >
          {formatRelativeTime(session.last_seen_at)}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (session) => (
        <Label variant={session.active ? 'success' : 'muted'}>
          {session.active ? 'Active' : session.revoked ? 'Revoked' : 'Expired'}
        </Label>
      ),
    },
    {
      key: 'actions',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      render: (session) =>
        session.active ? (
          <ConfirmAction
            label="Revoke"
            confirmLabel="Revoke session"
            resourceName={session.user_agent ?? session.ip ?? 'this session'}
            pending={busy === `session:${session.id}`}
            onConfirm={() => revokeSession(session.id)}
          />
        ) : null,
    },
  ]

  const loginEventColumns: TableColumn<LoginEvent>[] = [
    {
      key: 'time',
      header: 'Time',
      render: (event) => (
        <span
          className="whitespace-nowrap"
          title={formatDateTime(event.created_at)}
        >
          {formatRelativeTime(event.created_at)}
        </span>
      ),
    },
    {
      key: 'method',
      header: 'Method',
      render: (event) => <Label variant="muted">{event.kind}</Label>,
    },
    {
      key: 'result',
      header: 'Result',
      render: (event) => (
        <Label variant={event.success ? 'success' : 'danger'}>
          {event.success ? 'Success' : 'Failed'}
        </Label>
      ),
    },
    {
      key: 'ip',
      header: 'IP address',
      render: (event) => (
        <span className="font-mono text-xs">{event.ip ?? '—'}</span>
      ),
    },
    {
      key: 'client',
      header: 'Client',
      render: (event) => (
        <span
          className="block max-w-xs truncate text-xs text-muted"
          title={event.user_agent ?? undefined}
        >
          {event.user_agent ?? '—'}
        </span>
      ),
    },
  ]

  const namespaceColumns: TableColumn<AdminOwnedNamespace>[] = [
    {
      key: 'name',
      header: 'Namespace',
      render: (namespace) => (
        <Link
          to="/admin/namespaces"
          className="font-medium text-accent hover:underline"
        >
          {namespace.name}
        </Link>
      ),
    },
    {
      key: 'kind',
      header: 'Kind',
      render: (namespace) => (
        <Label variant="muted">{namespace.kind}</Label>
      ),
    },
    {
      key: 'visibility',
      header: 'Visibility',
      render: (namespace) => (
        <Label variant={namespace.is_public ? 'success' : 'muted'}>
          {namespace.is_public ? 'Public' : 'Private'}
        </Label>
      ),
    },
    {
      key: 'repositories',
      header: 'Repositories',
      align: 'right',
      render: (namespace) => formatNumber(namespace.repository_count),
    },
    {
      key: 'members',
      header: 'Members',
      align: 'right',
      render: (namespace) => formatNumber(namespace.member_count),
    },
    {
      key: 'created',
      header: 'Created',
      render: (namespace) => (
        <span className="whitespace-nowrap">
          {formatDateTime(namespace.created_at)}
        </span>
      ),
    },
  ]

  const membershipColumns: TableColumn<AdminMembership>[] = [
    {
      key: 'name',
      header: 'Namespace',
      render: (membership) => (
        <span className="font-medium">{membership.name}</span>
      ),
    },
    {
      key: 'role',
      header: 'Role',
      render: (membership) => (
        <Label variant={membership.role === 'admin' ? 'accent' : 'muted'}>
          {membership.role}
        </Label>
      ),
    },
    {
      key: 'created',
      header: 'Joined',
      render: (membership) => (
        <span className="whitespace-nowrap">
          {formatDateTime(membership.created_at)}
        </span>
      ),
    },
  ]

  const grantColumns: TableColumn<AdminOidcGrant>[] = [
    {
      key: 'provider',
      header: 'Provider',
      render: (grant) => <span className="font-mono text-xs">{grant.provider}</span>,
    },
    {
      key: 'group',
      header: 'Group',
      render: (grant) => (
        <span className="break-all font-mono text-xs">{grant.group_name}</span>
      ),
    },
    {
      key: 'target',
      header: 'Target',
      render: (grant) => {
        if (grant.repository_name) {
          return (
            <span className="break-all font-mono text-xs">
              {grant.namespace_name
                ? `${grant.namespace_name}/${grant.repository_name}`
                : grant.repository_name}
            </span>
          )
        }
        if (grant.namespace_name) {
          return (
            <span className="font-mono text-xs">{grant.namespace_name}</span>
          )
        }
        return <span className="text-muted">All namespaces</span>
      },
    },
    {
      key: 'access',
      header: 'Access',
      render: (grant) => (
        <Label variant={grant.access === 'pull' ? 'muted' : 'accent'}>
          {grant.access}
        </Label>
      ),
    },
    {
      key: 'created',
      header: 'Granted',
      render: (grant) => (
        <span className="whitespace-nowrap">
          {formatDateTime(grant.created_at)}
        </span>
      ),
    },
  ]

  return (
    <div className="space-y-4">
      <PageHeader
        title={`@${account.username}`}
        breadcrumbs={
          <>
            <Link to="/admin/users" className="text-accent hover:underline">
              Users
            </Link>
            {' / '}
            @{account.username}
          </>
        }
        description={
          <span className="flex flex-wrap items-center gap-2">
            <span className="break-all">{account.email}</span>
            <AccountBadges
              isAdmin={account.is_admin}
              disabled={account.disabled}
              verified={account.email_verified}
              hasPassword={account.has_password}
              twoFactor={security.two_factor_enabled}
            />
          </span>
        }
        actions={
          <>
            <Button
              size="sm"
              leadingIcon={<PencilIcon size={14} aria-hidden="true" />}
              onClick={() => setDialog('edit')}
            >
              Edit
            </Button>
            <Button
              size="sm"
              leadingIcon={<KeyIcon size={14} aria-hidden="true" />}
              onClick={() => setDialog('reset')}
            >
              Reset password
            </Button>
            {account.disabled ? (
              <Button
                size="sm"
                variant="success"
                onClick={enableAccount}
                disabled={busy === 'enable'}
                leadingIcon={<ShieldCheckIcon size={14} aria-hidden="true" />}
              >
                {busy === 'enable' ? 'Enabling…' : 'Enable'}
              </Button>
            ) : isSelf ? (
              <span title="You cannot disable the account you are signed in with.">
                <Button size="sm" variant="danger" disabled>
                  Disable
                </Button>
              </span>
            ) : (
              <Button
                size="sm"
                variant="danger"
                onClick={() => setDialog('disable')}
              >
                Disable
              </Button>
            )}
            <details
              className="relative"
              onBlur={(event) => {
                const next = event.relatedTarget
                if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
                  event.currentTarget.removeAttribute('open')
                }
              }}
            >
              <summary
                className={cx(
                  buttonClasses('default', 'sm'),
                  'list-none [&::-webkit-details-marker]:hidden',
                )}
              >
                More actions
              </summary>
              <div className="absolute left-0 z-20 mt-1 w-60 rounded-md border border-border bg-canvas-overlay p-1 shadow-medium sm:left-auto sm:right-0">
                <MenuItem onClick={() => setDialog('password')}>
                  Set or remove password
                </MenuItem>
                <MenuItem
                  onClick={verifyEmail}
                  disabled={account.email_verified || busy !== null}
                  title={
                    account.email_verified
                      ? 'The e-mail address is already verified.'
                      : undefined
                  }
                >
                  Verify e-mail
                </MenuItem>
                <MenuItem
                  onClick={resendVerification}
                  disabled={account.email_verified || busy !== null}
                  title={
                    account.email_verified
                      ? 'The e-mail address is already verified.'
                      : undefined
                  }
                >
                  Resend verification
                </MenuItem>
              </div>
            </details>
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        <span>ID {account.id}</span>
        <span>Created {formatDateTime(account.created_at)}</span>
        <span>Updated {formatDateTime(account.updated_at)}</span>
        {account.must_change_password ? (
          <Label variant="attention">Password change required</Label>
        ) : null}
      </div>

      {flash ? (
        <Flash variant="success" onDismiss={() => setFlash(null)}>
          {flash}
        </Flash>
      ) : null}
      {actionError ? (
        <Flash variant="danger" onDismiss={() => setActionError(null)}>
          {actionError}
        </Flash>
      ) : null}

      <TabNav
        label="User sections"
        tabs={TABS}
        active={tab}
        onChange={selectTab}
      />

      <TabPanel id="overview" active={tab}>
        <div className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-2">
            <Box>
              <BoxHeader>
                <h2 className="text-sm font-semibold">Profile</h2>
              </BoxHeader>
              <BoxBody>
                <InfoRow label="Username">@{account.username}</InfoRow>
                <InfoRow label="Name">{textOrDash(name)}</InfoRow>
                <InfoRow label="E-mail">
                  <span className="break-all">{account.email}</span>
                </InfoRow>
                <InfoRow label="Bio">{textOrDash(account.bio)}</InfoRow>
                <InfoRow label="Company">{textOrDash(account.company)}</InfoRow>
                <InfoRow label="Location">{textOrDash(account.location)}</InfoRow>
                <InfoRow label="Website">
                  {account.website ? (
                    <a
                      href={account.website}
                      className="text-accent hover:underline"
                      target="_blank"
                      rel="noreferrer"
                    >
                      {account.website}
                    </a>
                  ) : (
                    textOrDash(null)
                  )}
                </InfoRow>
                <InfoRow label="Avatar URL">
                  {account.avatar_url ? (
                    <a
                      href={account.avatar_url}
                      className="break-all text-accent hover:underline"
                      target="_blank"
                      rel="noreferrer"
                    >
                      {account.avatar_url}
                    </a>
                  ) : (
                    textOrDash(null)
                  )}
                </InfoRow>
                <InfoRow label="Theme">
                  {account.theme === 'dark' ? 'Dark' : 'Light'}
                </InfoRow>
              </BoxBody>
            </Box>

            <Box>
              <BoxHeader>
                <h2 className="flex items-center gap-2 text-sm font-semibold">
                  <ShieldCheckIcon size={16} aria-hidden="true" />
                  Security
                </h2>
              </BoxHeader>
              <BoxBody>
                <InfoRow label="Two-factor">
                  {security.two_factor_enabled ? 'Enabled' : 'Not enabled'}
                </InfoRow>
                <InfoRow label="Backup codes">
                  {formatNumber(security.backup_codes_remaining)}
                </InfoRow>
                <InfoRow label="Active sessions">
                  {formatNumber(security.active_sessions)}
                </InfoRow>
                <InfoRow label="Registry refresh tokens">
                  {formatNumber(security.active_registry_refresh_tokens)}
                </InfoRow>
                <InfoRow label="Password">
                  {account.has_password
                    ? account.must_change_password
                      ? 'Set · change required'
                      : 'Set'
                    : 'SSO only'}
                </InfoRow>
                <InfoRow label="E-mail status">
                  {account.email_verified ? 'Verified' : 'Unverified'}
                </InfoRow>
              </BoxBody>
            </Box>
          </div>

          <section aria-labelledby="user-content-stats">
            <h2
              id="user-content-stats"
              className="mb-2 text-sm font-semibold"
            >
              Content
            </h2>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-5">
              <StatCard
                label="Repositories"
                value={formatNumber(detail.stats.repository_count)}
              />
              <StatCard
                label="Tags"
                value={formatNumber(detail.stats.tag_count)}
              />
              <StatCard
                label="Blob storage"
                value={formatBytes(detail.stats.blob_bytes)}
              />
              <StatCard
                label="Pulls"
                value={formatNumber(detail.stats.pull_count)}
              />
              <StatCard
                label="Pull events"
                value={formatNumber(detail.stats.pull_events)}
              />
            </div>
          </section>

          <Box>
            <BoxHeader>
              <h2 className="text-sm font-semibold">Recent activity</h2>
              <button
                type="button"
                onClick={() => selectTab('activity')}
                className="text-xs text-accent hover:underline"
              >
                View all
              </button>
            </BoxHeader>
            <ActivityList entries={detail.recent_activity.slice(0, 5)} />
          </Box>
        </div>
      </TabPanel>

      <TabPanel id="authentication" active={tab}>
        <div className="space-y-4">
          <Box>
            <BoxHeader>
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <ShieldCheckIcon size={16} aria-hidden="true" />
                Two-factor authentication
              </h2>
              <Label variant={security.two_factor_enabled ? 'success' : 'muted'}>
                {security.two_factor_enabled ? 'Enabled' : 'Not enabled'}
              </Label>
            </BoxHeader>
            <BoxBody className="flex flex-wrap items-center justify-between gap-3">
              <p className="max-w-xl text-sm text-muted">
                Resetting removes the authenticator secret and all backup codes.
                The user must enroll again from their security settings.
              </p>
              {security.two_factor_enabled ? (
                <ConfirmAction
                  label="Reset 2FA"
                  confirmLabel="Reset two-factor"
                  resourceName={`two-factor for @${account.username}`}
                  pending={busy === 'reset-2fa'}
                  onConfirm={resetTwoFactor}
                />
              ) : (
                <span className="text-xs text-muted">
                  Not enabled for this account.
                </span>
              )}
            </BoxBody>
          </Box>

          <Box>
            <BoxHeader>
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <SignInIcon size={16} aria-hidden="true" />
                OpenID Connect identities
              </h2>
              <span className="text-xs text-muted">
                {formatNumber(detail.oidc_identities.length)}
              </span>
            </BoxHeader>
            {detail.oidc_identities.length === 0 ? (
              <EmptyState
                title="No linked identities"
                description="This account signs in with a local password only."
              />
            ) : (
              <ul className="divide-y divide-border">
                {detail.oidc_identities.map((identity) => (
                  <li
                    key={identity.id}
                    className="flex flex-wrap items-start justify-between gap-3 px-4 py-3"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-sm font-medium">{identity.provider}</p>
                      <p className="break-all font-mono text-xs text-muted">
                        {identity.subject}
                      </p>
                      <p className="text-xs text-muted">
                        {identity.email ?? 'No e-mail claim'} · last sign-in{' '}
                        {identity.last_login_at
                          ? formatRelativeTime(identity.last_login_at)
                          : 'never'}
                      </p>
                    </div>
                    {canUnlink ? (
                      <ConfirmAction
                        label="Unlink"
                        confirmLabel="Unlink identity"
                        resourceName={`${identity.provider} identity for @${account.username}`}
                        pending={busy === `identity:${identity.id}`}
                        onConfirm={() =>
                          unlinkIdentity(identity.id, identity.provider)
                        }
                      />
                    ) : (
                      <Button
                        size="sm"
                        variant="danger"
                        disabled
                        title="This is the only sign-in method. Set a password before unlinking it."
                      >
                        Unlink
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Box>

          <Box>
            <BoxHeader>
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <KeyIcon size={16} aria-hidden="true" />
                App passwords
              </h2>
              <span className="text-xs text-muted">
                {formatNumber(detail.app_passwords.length)}
              </span>
            </BoxHeader>
            {detail.app_passwords.length === 0 ? (
              <EmptyState
                title="No app passwords"
                description="App passwords created by this user will appear here."
              />
            ) : (
              <ul className="divide-y divide-border">
                {detail.app_passwords.map((appPassword) => (
                  <li
                    key={appPassword.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-2"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium">{appPassword.name}</p>
                      <p className="break-all font-mono text-xs text-muted">
                        {appPassword.token_prefix}…{appPassword.token_suffix}
                      </p>
                      <p className="text-xs text-muted">
                        Created {formatDateTime(appPassword.created_at)} · last
                        used{' '}
                        {appPassword.last_used_at
                          ? formatRelativeTime(appPassword.last_used_at)
                          : 'never'}
                      </p>
                    </div>
                    <ConfirmAction
                      label="Revoke"
                      confirmLabel="Revoke app password"
                      resourceName={appPassword.name}
                      pending={busy === `app-password:${appPassword.id}`}
                      onConfirm={() => revokeAppPassword(appPassword.id)}
                    />
                  </li>
                ))}
              </ul>
            )}
          </Box>

          <Box>
            <BoxHeader>
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <KeyIcon size={16} aria-hidden="true" />
                Service accounts
              </h2>
              <span className="text-xs text-muted">
                {formatNumber(detail.service_accounts.length)}
              </span>
            </BoxHeader>
            {detail.service_accounts.length === 0 ? (
              <EmptyState
                title="No service accounts"
                description="Service accounts owned by this user will appear here."
              />
            ) : (
              <ul className="divide-y divide-border">
                {detail.service_accounts.map((serviceAccount) => (
                  <li
                    key={serviceAccount.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-2"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-sm font-medium">
                        {serviceAccount.name}
                      </p>
                      <p className="break-all font-mono text-xs text-muted">
                        {serviceAccount.username}
                      </p>
                      <p className="text-xs text-muted">
                        {formatNumber(serviceAccount.grant_count)} grant
                        {serviceAccount.grant_count === 1 ? '' : 's'} ·{' '}
                        {formatNumber(serviceAccount.ip_range_count)} IP range
                        {serviceAccount.ip_range_count === 1 ? '' : 's'} · last
                        used{' '}
                        {serviceAccount.last_used_at
                          ? formatRelativeTime(serviceAccount.last_used_at)
                          : 'never'}
                      </p>
                    </div>
                    <ConfirmAction
                      label="Delete"
                      confirmLabel="Delete service account"
                      resourceName={serviceAccount.name}
                      pending={busy === `service-account:${serviceAccount.id}`}
                      onConfirm={() =>
                        deleteServiceAccount(serviceAccount.id)
                      }
                    />
                  </li>
                ))}
              </ul>
            )}
          </Box>

          <Box>
            <BoxHeader>
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <DeviceDesktopIcon size={16} aria-hidden="true" />
                Sessions
              </h2>
              <ConfirmAction
                label="Revoke all"
                confirmLabel="Revoke all sessions"
                resourceName={`all sessions for @${account.username}`}
                pending={busy === 'sessions-all'}
                disabled={activeSessionCount === 0}
                onConfirm={revokeAllSessions}
              />
            </BoxHeader>
            {detail.sessions.length === 0 ? (
              <EmptyState
                title="No sessions"
                description="Web sessions for this account will appear here."
              />
            ) : (
              <Table
                columns={sessionColumns}
                rows={detail.sessions}
                rowKey={(session) => session.id}
                caption={`Sessions for @${account.username}`}
              />
            )}
          </Box>

          <Box>
            <BoxHeader>
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <HistoryIcon size={16} aria-hidden="true" />
                Recent login events
              </h2>
            </BoxHeader>
            {detail.recent_login_events.length === 0 ? (
              <EmptyState
                title="No login events"
                description="Successful and failed sign-in attempts will appear here."
              />
            ) : (
              <Table
                columns={loginEventColumns}
                rows={detail.recent_login_events}
                rowKey={(event) => event.id}
                caption={`Recent login events for @${account.username}`}
              />
            )}
          </Box>
        </div>
      </TabPanel>

      <TabPanel id="access" active={tab}>
        <div className="space-y-4">
          <Box>
            <BoxHeader>
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <OrganizationIcon size={16} aria-hidden="true" />
                Owned namespaces
              </h2>
              <Link
                to="/admin/namespaces"
                className="text-xs text-accent hover:underline"
              >
                Manage namespaces
              </Link>
            </BoxHeader>
            {detail.namespaces_owned.length === 0 ? (
              <EmptyState
                title="No owned namespaces"
                description="Namespaces created by this user will appear here."
              />
            ) : (
              <Table
                columns={namespaceColumns}
                rows={detail.namespaces_owned}
                rowKey={(namespace) => namespace.id}
                caption={`Namespaces owned by @${account.username}`}
              />
            )}
          </Box>

          <Box>
            <BoxHeader>
              <h2 className="text-sm font-semibold">Memberships</h2>
            </BoxHeader>
            {detail.namespace_memberships.length === 0 ? (
              <EmptyState
                title="No memberships"
                description="Namespaces this user belongs to will appear here."
              />
            ) : (
              <Table
                columns={membershipColumns}
                rows={detail.namespace_memberships}
                rowKey={(membership) => membership.id}
                caption={`Namespace memberships for @${account.username}`}
              />
            )}
          </Box>

          <Box>
            <BoxHeader>
              <h2 className="text-sm font-semibold">OpenID Connect grants</h2>
            </BoxHeader>
            {detail.oidc_grants.length === 0 ? (
              <EmptyState
                title="No OIDC grants"
                description="Access mapped from identity-provider groups will appear here."
              />
            ) : (
              <Table
                columns={grantColumns}
                rows={detail.oidc_grants}
                rowKey={(grant) => grant.id}
                caption={`OpenID Connect grants for @${account.username}`}
              />
            )}
          </Box>
        </div>
      </TabPanel>

      <TabPanel id="activity" active={tab}>
        <Box>
          <BoxHeader>
            <h2 className="text-sm font-semibold">Activity</h2>
          </BoxHeader>
          <ActivityList entries={detail.recent_activity} />
        </Box>
      </TabPanel>

      <TabPanel id="danger" active={tab}>
        <div className="space-y-4">
          <Box>
            <BoxHeader>
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <ShieldLockIcon size={16} aria-hidden="true" />
                Account status
              </h2>
              <Label variant={account.disabled ? 'danger' : 'success'}>
                {account.disabled ? 'Disabled' : 'Active'}
              </Label>
            </BoxHeader>
            <BoxBody className="space-y-3">
              {account.disabled ? (
                <>
                  <div className="space-y-1 text-sm">
                    {account.disabled_at ? (
                      <p className="text-muted">
                        Disabled {formatDateTime(account.disabled_at)}.
                      </p>
                    ) : null}
                    {account.disabled_reason ? (
                      <p>Reason: {account.disabled_reason}</p>
                    ) : null}
                    {account.disabled_by_user_id ? (
                      <p className="text-xs text-muted">
                        Disabled by user ID {account.disabled_by_user_id}.
                      </p>
                    ) : null}
                  </div>
                  <Button
                    variant="success"
                    onClick={enableAccount}
                    disabled={busy === 'enable'}
                    leadingIcon={
                      <ShieldCheckIcon size={14} aria-hidden="true" />
                    }
                  >
                    {busy === 'enable' ? 'Enabling…' : 'Enable account'}
                  </Button>
                </>
              ) : (
                <>
                  <p className="text-sm text-muted">
                    Disabling revokes every active session and registry refresh
                    token. The user cannot sign in until the account is enabled
                    again.
                  </p>
                  {isSelf ? (
                    <span title="You cannot disable the account you are signed in with.">
                      <Button variant="danger" disabled>
                        Disable account
                      </Button>
                    </span>
                  ) : (
                    <Button
                      variant="danger"
                      onClick={() => setDialog('disable')}
                    >
                      Disable account
                    </Button>
                  )}
                </>
              )}
            </BoxBody>
          </Box>

          <Box>
            <BoxHeader>
              <h2 className="flex items-center gap-2 text-sm font-semibold text-danger">
                <TrashIcon size={16} aria-hidden="true" />
                Delete account
              </h2>
            </BoxHeader>
            <BoxBody className="space-y-3">
              <p className="text-sm">
                Deleting @{account.username} permanently removes the account and
                all content it owns: {formatNumber(ownedNamespaces)} namespace
                {ownedNamespaces === 1 ? '' : 's'} and{' '}
                {formatNumber(ownedRepositories)} repositor
                {ownedRepositories === 1 ? 'y' : 'ies'}. Blobs that were only
                referenced by that content become unreachable and are reclaimed
                by the next garbage-collection pass.
              </p>
              {isSelf ? (
                <p className="text-xs text-muted">
                  You cannot delete the account you are currently signed in
                  with. Sign in as another administrator to delete it.
                </p>
              ) : null}
              <span
                title={
                  isSelf
                    ? 'You cannot delete the account you are signed in with.'
                    : undefined
                }
              >
                <Button
                  variant="danger"
                  disabled={isSelf}
                  onClick={() => setDialog('delete')}
                >
                  Delete account
                </Button>
              </span>
            </BoxBody>
          </Box>
        </div>
      </TabPanel>

      {dialog === 'edit' ? (
        <EditUserDialog
          user={account}
          isSelf={isSelf}
          onClose={closeDialog}
          onSaved={finishDialog}
        />
      ) : null}
      {dialog === 'reset' ? (
        <ResetPasswordDialog
          user={account}
          onClose={closeDialog}
          onDone={finishDialog}
        />
      ) : null}
      {dialog === 'password' ? (
        <SetPasswordDialog
          user={account}
          oidcIdentityCount={detail.oidc_identities.length}
          onClose={closeDialog}
          onDone={finishDialog}
        />
      ) : null}
      {dialog === 'disable' ? (
        <DisableUserDialog
          user={account}
          onClose={closeDialog}
          onDisabled={finishDialog}
        />
      ) : null}
      {dialog === 'delete' ? (
        <DeleteUserDialog
          user={account}
          ownedNamespaces={ownedNamespaces}
          ownedRepositories={ownedRepositories}
          selfDeletionBlocked={isSelf}
          onClose={closeDialog}
          onDeleted={finishDelete}
        />
      ) : null}
    </div>
  )
}
