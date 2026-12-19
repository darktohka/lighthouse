import { KeyIcon, SearchIcon } from '@primer/octicons-react'
import { useId, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'

import { isApiError } from '../../api/client'
import { admin } from '../../api/endpoints'
import type {
  AdminCredentialAppPassword,
  AdminCredentialServiceAccount,
  Page,
} from '../../api/schemas'
import { ConfirmAction } from '../../components/ConfirmAction'
import { PageHeader } from '../../components/PageHeader'
import { Pagination } from '../../components/Pagination'
import { Box, BoxHeader } from '../../components/primitives/Box'
import { Button } from '../../components/primitives/Button'
import { CounterLabel } from '../../components/primitives/CounterLabel'
import { Flash } from '../../components/primitives/Flash'
import {
  EmptyState,
  ErrorState,
  LoadingState,
} from '../../components/primitives/StateViews'
import {
  Table,
  type TableColumn,
} from '../../components/primitives/Table'
import { TabNav, TabPanel, type TabItem } from '../../components/Tabs'
import {
  formatDateTime,
  formatNumber,
  formatRelativeTime,
} from '../../lib/format'
import { compactInputClasses } from '../../lib/ui'
import { useAsync } from '../../lib/useAsync'

const PER_PAGE = 25

type CredentialKind = 'app-passwords' | 'service-accounts'

type CredentialData =
  | { kind: 'app-passwords'; page: Page<AdminCredentialAppPassword> }
  | { kind: 'service-accounts'; page: Page<AdminCredentialServiceAccount> }

const TABS: readonly TabItem[] = [
  { id: 'app-passwords', label: 'App passwords' },
  { id: 'service-accounts', label: 'Service accounts' },
]

function pageFromParam(value: string | null): number {
  const page = Number.parseInt(value ?? '', 10)
  return Number.isFinite(page) && page > 0 ? page : 1
}

function normalizeKind(value: string | null): CredentialKind {
  return value === 'service-accounts' ? 'service-accounts' : 'app-passwords'
}

function actionMessage(error: unknown, fallback: string): string {
  return isApiError(error) ? error.message : fallback
}

export function AdminCredentialsPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const kind = normalizeKind(searchParams.get('kind'))
  const q = (searchParams.get('q') ?? '').trim()
  const page = pageFromParam(searchParams.get('page'))
  const [formEpoch, setFormEpoch] = useState(0)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const searchId = useId()

  const state = useAsync<CredentialData>(
    (signal) => {
      const params = {
        q: q.length > 0 ? q : undefined,
        page,
        per_page: PER_PAGE,
      }
      if (kind === 'app-passwords') {
        return admin.credentials
          .appPasswords(params, { signal })
          .then((response) => ({
            kind: 'app-passwords' as const,
            page: response,
          }))
      }
      return admin.credentials
        .serviceAccounts(params, { signal })
        .then((response) => ({
          kind: 'service-accounts' as const,
          page: response,
        }))
    },
    `admin-credentials:${kind}:${q}:${page}`,
  )

  const selectKind = (next: string) => {
    if (next !== 'app-passwords' && next !== 'service-accounts') return
    if (next === kind) return
    setNotice(null)
    setActionError(null)
    const params = new URLSearchParams(searchParams)
    params.set('kind', next)
    params.delete('page')
    setSearchParams(params, { replace: true })
  }

  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const params = new URLSearchParams(searchParams)
    const value = String(data.get('q') ?? '').trim()
    if (value.length > 0) params.set('q', value)
    else params.delete('q')
    params.delete('page')
    setSearchParams(params, { replace: true })
  }

  const clearSearch = () => {
    setFormEpoch((value) => value + 1)
    const params = new URLSearchParams(searchParams)
    params.delete('q')
    params.delete('page')
    setSearchParams(params, { replace: true })
  }

  const goToPage = (next: number) => {
    const params = new URLSearchParams(searchParams)
    if (next > 1) params.set('page', String(next))
    else params.delete('page')
    setSearchParams(params, { replace: true })
  }

  const runAction = (
    id: number,
    request: () => Promise<void>,
    message: string,
    fallback: string,
  ) => {
    setActionError(null)
    setNotice(null)
    setBusyId(id)
    void request().then(
      () => {
        setBusyId(null)
        setNotice(message)
        state.reload()
      },
      (error: unknown) => {
        setBusyId(null)
        setActionError(actionMessage(error, fallback))
      },
    )
  }

  const revokeAppPassword = (entry: AdminCredentialAppPassword) => {
    runAction(
      entry.id,
      () => admin.credentials.revokeAppPassword(entry.id),
      `Revoked app password “${entry.name}” for @${entry.username}.`,
      'The app password could not be revoked.',
    )
  }

  const deleteServiceAccount = (entry: AdminCredentialServiceAccount) => {
    runAction(
      entry.id,
      () => admin.credentials.deleteServiceAccount(entry.id),
      `Deleted service account “${entry.name}” (${entry.username}).`,
      'The service account could not be deleted.',
    )
  }

  const passwordColumns: TableColumn<AdminCredentialAppPassword>[] = [
    {
      key: 'owner',
      header: 'Owner',
      render: (entry) => <span>@{entry.username}</span>,
    },
    {
      key: 'name',
      header: 'Name',
      render: (entry) => <span className="font-medium">{entry.name}</span>,
    },
    {
      key: 'token',
      header: 'Token',
      render: (entry) => (
        <span
          className="font-mono text-xs"
          title={
            entry.token_prefix.length > 0 || entry.token_suffix.length > 0
              ? `${entry.token_prefix}…${entry.token_suffix}`
              : undefined
          }
        >
          {entry.token_prefix.length > 0 || entry.token_suffix.length > 0
            ? `${entry.token_prefix}…${entry.token_suffix}`
            : '—'}
        </span>
      ),
    },
    {
      key: 'created',
      header: 'Created',
      render: (entry) => (
        <span className="whitespace-nowrap">
          {formatDateTime(entry.created_at)}
        </span>
      ),
    },
    {
      key: 'last-used',
      header: 'Last used',
      render: (entry) =>
        entry.last_used_at ? (
          <span title={formatDateTime(entry.last_used_at)}>
            {formatRelativeTime(entry.last_used_at)}
          </span>
        ) : (
          <span className="text-muted">Never</span>
        ),
    },
    {
      key: 'actions',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      render: (entry) => (
        <ConfirmAction
          label="Revoke"
          confirmLabel="Revoke app password"
          resourceName={`${entry.name} for @${entry.username}`}
          pending={busyId === entry.id}
          disabled={busyId !== null}
          onConfirm={() => revokeAppPassword(entry)}
        />
      ),
    },
  ]

  const serviceAccountColumns: TableColumn<AdminCredentialServiceAccount>[] = [
    {
      key: 'owner',
      header: 'Owner',
      render: (entry) => <span>@{entry.owner_username}</span>,
    },
    {
      key: 'name',
      header: 'Name',
      render: (entry) => (
        <div className="min-w-0">
          <span className="font-medium">{entry.name}</span>
          {entry.description ? (
            <p className="max-w-64 truncate text-xs text-muted" title={entry.description}>
              {entry.description}
            </p>
          ) : null}
        </div>
      ),
    },
    {
      key: 'username',
      header: 'Login username',
      render: (entry) => <span className="font-mono">{entry.username}</span>,
    },
    {
      key: 'grants',
      header: 'Grants',
      align: 'right',
      render: (entry) => formatNumber(entry.grant_count),
    },
    {
      key: 'ip-ranges',
      header: 'IP ranges',
      align: 'right',
      render: (entry) => formatNumber(entry.ip_range_count),
    },
    {
      key: 'last-used',
      header: 'Last used',
      render: (entry) =>
        entry.last_used_at ? (
          <span title={formatDateTime(entry.last_used_at)}>
            {formatRelativeTime(entry.last_used_at)}
          </span>
        ) : (
          <span className="text-muted">Never</span>
        ),
    },
    {
      key: 'actions',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      render: (entry) => (
        <ConfirmAction
          label="Delete"
          confirmLabel="Delete service account"
          resourceName={`${entry.name} (${entry.username})`}
          pending={busyId === entry.id}
          disabled={busyId !== null}
          onConfirm={() => deleteServiceAccount(entry)}
        />
      ),
    },
  ]

  const data = state.data?.kind === kind ? state.data : null
  const activeLabel =
    kind === 'app-passwords' ? 'App passwords' : 'Service accounts'

  return (
    <div className="space-y-4">
      <PageHeader
        title="Credentials"
        description="App passwords and service accounts issued across the registry."
      />

      <TabNav
        label="Credential types"
        tabs={TABS}
        active={kind}
        onChange={selectKind}
      />

      <TabPanel id={kind} active={kind}>
        <div className="space-y-4">
          {notice ? (
            <Flash variant="success" onDismiss={() => setNotice(null)}>
              {notice}
            </Flash>
          ) : null}
          {actionError ? (
            <Flash variant="danger" onDismiss={() => setActionError(null)}>
              {actionError}
            </Flash>
          ) : null}

          <Box aria-busy={state.loading}>
            <BoxHeader>
              <span className="flex items-center gap-2 text-sm font-medium">
                <KeyIcon size={16} aria-hidden="true" />
                {activeLabel}
                {data ? (
                  <CounterLabel>{formatNumber(data.page.total)}</CounterLabel>
                ) : null}
              </span>
              <form
                role="search"
                onSubmit={submitSearch}
                className="flex flex-wrap items-center gap-2"
              >
                <div className="relative w-52 sm:w-64">
                  <label htmlFor={searchId} className="sr-only">
                    Search {kind === 'app-passwords' ? 'app passwords' : 'service accounts'}
                  </label>
                  <SearchIcon
                    size={14}
                    aria-hidden="true"
                    className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted"
                  />
                  <input
                    id={searchId}
                    key={`${q}:${formEpoch}`}
                    name="q"
                    type="search"
                    defaultValue={q}
                    placeholder="Search by owner or name…"
                    className={compactInputClasses('h-7 pl-7')}
                  />
                </div>
                {q.length > 0 ? (
                  <Button size="sm" onClick={clearSearch}>
                    Clear
                  </Button>
                ) : null}
              </form>
            </BoxHeader>
            <p className="border-b border-border px-4 py-2 text-xs text-muted">
              {kind === 'app-passwords'
                ? 'Revoking an app password immediately invalidates its registry tokens as well.'
                : 'Deleting a service account immediately invalidates its tokens and access.'}
            </p>

            {state.loading && !data ? (
              <LoadingState
                label={`Loading ${activeLabel.toLowerCase()}…`}
              />
            ) : null}
            {state.error ? (
              <ErrorState
                error={state.error}
                onRetry={state.reload}
                className="m-3"
              />
            ) : null}

            {data ? (
              data.page.items.length === 0 ? (
                <EmptyState
                  title={
                    q.length > 0
                      ? `No matches for “${q}”`
                      : kind === 'app-passwords'
                        ? 'No app passwords'
                        : 'No service accounts'
                  }
                  description={
                    q.length > 0
                      ? 'Try a different search or clear it.'
                      : kind === 'app-passwords'
                        ? 'App passwords created by users will appear here.'
                        : 'Service accounts created by users will appear here.'
                  }
                  icon={<KeyIcon size={24} aria-hidden="true" />}
                  action={
                    q.length > 0 ? (
                      <Button size="sm" onClick={clearSearch}>
                        Clear search
                      </Button>
                    ) : undefined
                  }
                />
              ) : data.kind === 'app-passwords' ? (
                <Table
                  columns={passwordColumns}
                  rows={data.page.items}
                  rowKey={(entry) => entry.id}
                  caption="App passwords across the registry"
                />
              ) : (
                <Table
                  columns={serviceAccountColumns}
                  rows={data.page.items}
                  rowKey={(entry) => entry.id}
                  caption="Service accounts across the registry"
                />
              )
            ) : null}

            {data && data.page.items.length > 0 ? (
              <div className="px-4">
                <Pagination
                  page={data.page.page}
                  perPage={data.page.per_page}
                  total={data.page.total}
                  onPageChange={goToPage}
                />
              </div>
            ) : null}
          </Box>
        </div>
      </TabPanel>
    </div>
  )
}
