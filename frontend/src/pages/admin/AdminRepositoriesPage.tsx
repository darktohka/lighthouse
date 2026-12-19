import { GearIcon, RepoIcon } from '@primer/octicons-react'
import { useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'

import { admin } from '../../api/endpoints'
import type { AdminRepositoryListItem } from '../../api/schemas'
import { RepositoryAdminDialog } from '../../components/admin/RepositoryAdminDialog'
import { SelectField } from '../../components/FormFields'
import { PageHeader } from '../../components/PageHeader'
import { Pagination } from '../../components/Pagination'
import { Box, BoxHeader } from '../../components/primitives/Box'
import { AnchorButton, Button } from '../../components/primitives/Button'
import { CounterLabel } from '../../components/primitives/CounterLabel'
import { Flash } from '../../components/primitives/Flash'
import {
  EmptyState,
  ErrorState,
  LoadingState,
} from '../../components/primitives/StateViews'
import {
  Table,
  TableSortHeader,
  type TableColumn,
} from '../../components/primitives/Table'
import { TextInput } from '../../components/primitives/TextInput'
import { VisibilityLabel } from '../../components/VisibilityLabel'
import {
  formatBytes,
  formatDateTime,
  formatNumber,
  formatRelativeTime,
} from '../../lib/format'
import { apiUrl, buildQuery } from '../../lib/paths'
import { useAsync } from '../../lib/useAsync'

const PER_PAGE = 25

type RepositorySort = 'updated' | 'name' | 'size'
type VisibilityFilter = '' | 'public' | 'private'
type HiddenFilter = '' | 'hidden' | 'visible'

function pageFromParam(value: string | null): number {
  const page = Number.parseInt(value ?? '', 10)
  return Number.isFinite(page) && page > 0 ? page : 1
}

function normalizeSort(value: string | null): RepositorySort {
  return value === 'name' || value === 'size' ? value : 'updated'
}

function normalizeVisibility(value: string | null): VisibilityFilter {
  return value === 'public' || value === 'private' ? value : ''
}

function normalizeHidden(value: string | null): HiddenFilter {
  return value === 'hidden' || value === 'visible' ? value : ''
}

function formatCount(count: number, singular: string, plural: string): string {
  return `${formatNumber(count)} ${count === 1 ? singular : plural}`
}

export function AdminRepositoriesPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const q = (searchParams.get('q') ?? '').trim()
  const namespaceFilter = (searchParams.get('namespace') ?? '').trim()
  const visibility = normalizeVisibility(searchParams.get('visibility'))
  const hiddenFilter = normalizeHidden(searchParams.get('hidden'))
  const sort = normalizeSort(searchParams.get('sort'))
  const page = pageFromParam(searchParams.get('page'))
  const [formEpoch, setFormEpoch] = useState(0)
  const [manageId, setManageId] = useState<number | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const hidden =
    hiddenFilter === 'hidden'
      ? true
      : hiddenFilter === 'visible'
        ? false
        : undefined

  const state = useAsync(
    (signal) =>
      admin.repositories.list(
        {
          q: q.length > 0 ? q : undefined,
          namespace: namespaceFilter.length > 0 ? namespaceFilter : undefined,
          visibility: visibility.length > 0 ? visibility : undefined,
          hidden,
          sort,
          page,
          per_page: PER_PAGE,
        },
        { signal },
      ),
    `admin-repositories:${q}:${namespaceFilter}:${visibility}:${hiddenFilter}:${sort}:${page}`,
  )

  // Registry-wide totals for the header. Failure only hides the summary.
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

  const submitFilters = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const params = new URLSearchParams(searchParams)
    const nextQ = String(data.get('q') ?? '').trim()
    const nextNamespace = String(data.get('namespace') ?? '').trim()
    if (nextQ.length > 0) params.set('q', nextQ)
    else params.delete('q')
    if (nextNamespace.length > 0) params.set('namespace', nextNamespace)
    else params.delete('namespace')
    params.delete('page')
    setSearchParams(params, { replace: true })
  }

  const clearFilters = () => {
    setFormEpoch((value) => value + 1)
    const params = new URLSearchParams(searchParams)
    for (const key of ['q', 'namespace', 'visibility', 'hidden', 'sort', 'page']) {
      params.delete(key)
    }
    setSearchParams(params, { replace: true })
  }

  const changeSort = (next: RepositorySort) => {
    setParam('sort', next === 'updated' ? '' : next)
  }

  const goToPage = (next: number) => {
    const params = new URLSearchParams(searchParams)
    if (next > 1) params.set('page', String(next))
    else params.delete('page')
    setSearchParams(params, { replace: true })
  }

  const items = state.data?.items ?? []
  const hasFilters =
    q.length > 0 ||
    namespaceFilter.length > 0 ||
    visibility.length > 0 ||
    hiddenFilter.length > 0 ||
    sort !== 'updated'

  const columns: TableColumn<AdminRepositoryListItem>[] = [
    {
      key: 'path',
      header: (
        <TableSortHeader
          label="Repository"
          active={sort === 'name'}
          direction={sort === 'name' ? 'asc' : 'desc'}
          onSort={() => changeSort('name')}
        />
      ),
      sortDirection: sort === 'name' ? 'asc' : undefined,
      render: (repository) => (
        <span className="break-all font-mono font-medium">
          {repository.path}
        </span>
      ),
    },
    {
      key: 'namespace',
      header: 'Namespace',
      render: (repository) => (
        <Link
          to={`/admin/namespaces?q=${encodeURIComponent(repository.namespace)}`}
          className="hover:text-accent hover:underline"
        >
          {repository.namespace}
        </Link>
      ),
    },
    {
      key: 'visibility',
      header: 'Visibility',
      render: (repository) => (
        <VisibilityLabel
          isPublic={repository.is_public}
          isHidden={repository.is_hidden}
        />
      ),
    },
    {
      key: 'tags',
      header: 'Tags',
      align: 'right',
      render: (repository) => formatNumber(repository.tag_count),
    },
    {
      key: 'size',
      header: (
        <TableSortHeader
          label="Size"
          active={sort === 'size'}
          direction="desc"
          onSort={() => changeSort('size')}
        />
      ),
      align: 'right',
      sortDirection: sort === 'size' ? 'desc' : undefined,
      render: (repository) => formatBytes(repository.size),
    },
    {
      key: 'updated',
      header: (
        <TableSortHeader
          label="Updated"
          active={sort === 'updated'}
          direction="desc"
          onSort={() => changeSort('updated')}
        />
      ),
      align: 'right',
      sortDirection: sort === 'updated' ? 'desc' : undefined,
      render: (repository) => (
        <span
          className="whitespace-nowrap"
          title={formatDateTime(repository.updated_at)}
        >
          {formatRelativeTime(repository.updated_at)}
        </span>
      ),
    },
    {
      key: 'manage',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      render: (repository) => (
        <Button
          size="sm"
          aria-label={`Manage ${repository.path}`}
          onClick={() => setManageId(repository.id)}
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
        title="Repositories"
        actions={
          <AnchorButton
            href={apiUrl(
              `/admin/repositories/export${buildQuery({
                q: q.length > 0 ? q : undefined,
                namespace:
                  namespaceFilter.length > 0 ? namespaceFilter : undefined,
                visibility: visibility.length > 0 ? visibility : undefined,
                hidden,
              })}`,
            )}
            download="lighthouse-repositories.csv"
            size="sm"
          >
            Export CSV
          </AnchorButton>
        }
        description={
          counts
            ? `${formatCount(counts.repositories, 'repository', 'repositories')} · ${formatCount(counts.public_repositories, 'public repository', 'public repositories')} · ${formatCount(counts.hidden_repositories, 'hidden repository', 'hidden repositories')}`
            : 'Every repository in the registry.'
        }
      />

      {notice ? (
        <Flash variant="success" onDismiss={() => setNotice(null)}>
          {notice}
        </Flash>
      ) : null}

      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={submitFilters}
        role="search"
      >
        <div className="w-full sm:w-56">
          <TextInput
            key={`${q}:${formEpoch}`}
            label="Search"
            name="q"
            type="search"
            defaultValue={q}
            placeholder="Name or path"
          />
        </div>
        <div className="w-full sm:w-40">
          <TextInput
            key={`${namespaceFilter}:${formEpoch}`}
            label="Namespace"
            name="namespace"
            defaultValue={namespaceFilter}
            placeholder="Any namespace"
          />
        </div>
        <div className="w-full sm:w-36">
          <SelectField
            label="Visibility"
            value={visibility}
            onChange={(event) => setParam('visibility', event.target.value)}
            options={[
              { value: '', label: 'Any' },
              { value: 'public', label: 'Public' },
              { value: 'private', label: 'Private' },
            ]}
          />
        </div>
        <div className="w-full sm:w-32">
          <SelectField
            label="Hidden"
            value={hiddenFilter}
            onChange={(event) => setParam('hidden', event.target.value)}
            options={[
              { value: '', label: 'Any' },
              { value: 'hidden', label: 'Hidden' },
              { value: 'visible', label: 'Visible' },
            ]}
          />
        </div>
        <div className="w-full sm:w-36">
          <SelectField
            label="Sort"
            value={sort}
            onChange={(event) =>
              setParam(
                'sort',
                event.target.value === 'updated' ? '' : event.target.value,
              )
            }
            options={[
              { value: 'updated', label: 'Last updated' },
              { value: 'name', label: 'Name' },
              { value: 'size', label: 'Size' },
            ]}
          />
        </div>
        <Button type="submit" size="sm">
          Apply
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
            <RepoIcon size={16} aria-hidden="true" />
            All repositories
            {state.data ? (
              <CounterLabel>{formatNumber(state.data.total)}</CounterLabel>
            ) : null}
          </span>
        </BoxHeader>

        {state.loading && !state.data ? (
          <LoadingState label="Loading repositories…" />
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
              title={hasFilters ? 'No repositories match' : 'No repositories'}
              description={
                hasFilters
                  ? 'Try different filters or clear them.'
                  : 'Repositories appear after the first successful push.'
              }
              icon={<RepoIcon size={24} aria-hidden="true" />}
            />
          ) : (
            <>
              <Table
                columns={columns}
                rows={items}
                rowKey={(repository) => repository.id}
                caption="Repositories in the registry"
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
        <RepositoryAdminDialog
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
