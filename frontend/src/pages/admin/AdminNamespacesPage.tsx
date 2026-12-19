import { GearIcon, OrganizationIcon } from '@primer/octicons-react'
import { useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'

import { admin } from '../../api/endpoints'
import type { AdminNamespaceListItem } from '../../api/schemas'
import { NamespaceAdminDialog } from '../../components/admin/NamespaceAdminDialog'
import { SelectField } from '../../components/FormFields'
import { PageHeader } from '../../components/PageHeader'
import { Pagination } from '../../components/Pagination'
import { Box, BoxHeader } from '../../components/primitives/Box'
import { Button } from '../../components/primitives/Button'
import { CounterLabel } from '../../components/primitives/CounterLabel'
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
import { TextInput } from '../../components/primitives/TextInput'
import { VisibilityLabel } from '../../components/VisibilityLabel'
import { formatDateTime, formatNumber } from '../../lib/format'
import { useAsync } from '../../lib/useAsync'

const PER_PAGE = 25

type NamespaceKindFilter = '' | 'user' | 'workspace'

function pageFromParam(value: string | null): number {
  const page = Number.parseInt(value ?? '', 10)
  return Number.isFinite(page) && page > 0 ? page : 1
}

function normalizeKind(value: string | null): NamespaceKindFilter {
  return value === 'user' || value === 'workspace' ? value : ''
}

function formatCount(count: number, singular: string, plural: string): string {
  return `${formatNumber(count)} ${count === 1 ? singular : plural}`
}

export function AdminNamespacesPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const q = (searchParams.get('q') ?? '').trim()
  const kind = normalizeKind(searchParams.get('kind'))
  const page = pageFromParam(searchParams.get('page'))
  const [formEpoch, setFormEpoch] = useState(0)
  const [manageId, setManageId] = useState<number | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const state = useAsync(
    (signal) =>
      admin.namespaces.list(
        {
          q: q.length > 0 ? q : undefined,
          kind: kind.length > 0 ? kind : undefined,
          page,
          per_page: PER_PAGE,
        },
        { signal },
      ),
    `admin-namespaces:${q}:${kind}:${page}`,
  )

  // The overview carries registry-wide totals; a failure only hides the
  // summary line, it never blocks the namespace list.
  const countsState = useAsync(
    (signal) =>
      admin
        .overview({ signal })
        .then((overview) => overview.counts, () => null),
    'admin-overview-counts',
  )
  const counts = countsState.data

  // Mutations change registry-wide totals as well as the visible page.
  const reloadAll = () => {
    state.reload()
    countsState.reload()
  }

  const setParam = (key: string, value: string) => {
    const params = new URLSearchParams(searchParams)
    if (value.length > 0) params.set(key, value)
    else params.delete(key)
    params.delete('page')
    setSearchParams(params, { replace: true })
  }

  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    setParam('q', String(data.get('q') ?? '').trim())
  }

  const clearFilters = () => {
    setFormEpoch((value) => value + 1)
    const params = new URLSearchParams(searchParams)
    params.delete('q')
    params.delete('kind')
    params.delete('page')
    setSearchParams(params, { replace: true })
  }

  const goToPage = (next: number) => {
    const params = new URLSearchParams(searchParams)
    if (next > 1) params.set('page', String(next))
    else params.delete('page')
    setSearchParams(params, { replace: true })
  }

  const items = state.data?.items ?? []
  const hasFilters = q.length > 0 || kind.length > 0

  const columns: TableColumn<AdminNamespaceListItem>[] = [
    {
      key: 'name',
      header: 'Name',
      render: (namespace) => (
        <span className="font-mono font-medium">{namespace.name}</span>
      ),
    },
    {
      key: 'kind',
      header: 'Kind',
      render: (namespace) => (
        <Label variant={namespace.kind === 'workspace' ? 'accent' : 'muted'}>
          {namespace.kind === 'workspace' ? 'Workspace' : 'Personal'}
        </Label>
      ),
    },
    {
      key: 'owner',
      header: 'Owner',
      render: (namespace) =>
        namespace.owner ? (
          <span>@{namespace.owner.username}</span>
        ) : (
          <span className="text-muted">—</span>
        ),
    },
    {
      key: 'visibility',
      header: 'Visibility',
      render: (namespace) => (
        <VisibilityLabel isPublic={namespace.is_public} />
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
    {
      key: 'manage',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      render: (namespace) => (
        <Button
          size="sm"
          aria-label={`Manage ${namespace.name}`}
          onClick={() => setManageId(namespace.id)}
          leadingIcon={<GearIcon size={14} aria-hidden="true" />}
        >
          Manage
        </Button>
      ),
    },
  ]

  return (
    <div className="space-y-4">
      <PageHeader
        title="Namespaces"
        description={
          counts
            ? `${formatCount(counts.namespaces, 'namespace', 'namespaces')} · ${formatCount(counts.user_namespaces, 'personal namespace', 'personal namespaces')} · ${formatCount(counts.workspaces, 'workspace', 'workspaces')}`
            : 'Personal namespaces and workspaces across the registry.'
        }
      />

      {notice ? (
        <Flash variant="success" onDismiss={() => setNotice(null)}>
          {notice}
        </Flash>
      ) : null}

      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={submitSearch}
        role="search"
      >
        <div className="w-full sm:w-64">
          <TextInput
            key={`${q}:${formEpoch}`}
            label="Search"
            name="q"
            type="search"
            defaultValue={q}
            placeholder="Name or owner"
          />
        </div>
        <div className="w-full sm:w-40">
          <SelectField
            label="Kind"
            value={kind}
            onChange={(event) => setParam('kind', event.target.value)}
            options={[
              { value: '', label: 'All kinds' },
              { value: 'user', label: 'Personal' },
              { value: 'workspace', label: 'Workspace' },
            ]}
          />
        </div>
        <Button type="submit" size="sm">
          Search
        </Button>
        {hasFilters ? (
          <Button size="sm" onClick={clearFilters}>
            Clear filters
          </Button>
        ) : null}
      </form>

      <Box aria-busy={state.loading}>
        <BoxHeader>
          <span className="flex items-center gap-2 text-sm font-medium">
            <OrganizationIcon size={16} aria-hidden="true" />
            All namespaces
            {state.data ? (
              <CounterLabel>{formatNumber(state.data.total)}</CounterLabel>
            ) : null}
          </span>
        </BoxHeader>

        {state.loading && !state.data ? (
          <LoadingState label="Loading namespaces…" />
        ) : null}
        {state.error ? (
          <ErrorState
            error={state.error}
            onRetry={state.reload}
            className="m-3"
          />
        ) : null}

        {state.data ? (
          items.length === 0 ? (
            <EmptyState
              title={hasFilters ? 'No namespaces match' : 'No namespaces yet'}
              description={
                hasFilters
                  ? 'Try a different search or clear the filters.'
                  : 'Namespaces appear when users and workspaces are created.'
              }
              icon={<OrganizationIcon size={24} aria-hidden="true" />}
            />
          ) : (
            <>
              <Table
                columns={columns}
                rows={items}
                rowKey={(namespace) => namespace.id}
                caption="Namespaces in the registry"
              />
              <div className="px-4">
                <Pagination
                  page={state.data.page}
                  perPage={state.data.per_page}
                  total={state.data.total}
                  onPageChange={goToPage}
                />
              </div>
            </>
          )
        ) : null}
      </Box>

      {manageId !== null ? (
        <NamespaceAdminDialog
          key={manageId}
          id={manageId}
          onClose={() => setManageId(null)}
          onChanged={reloadAll}
          onDeleted={(message) => {
            setManageId(null)
            setNotice(message)
            reloadAll()
          }}
        />
      ) : null}
    </div>
  )
}
