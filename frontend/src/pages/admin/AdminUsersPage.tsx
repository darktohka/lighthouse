import { PeopleIcon } from '@primer/octicons-react'
import { useState, type FormEvent } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'

import { admin } from '../../api/endpoints'
import { CreateUserDialog } from '../../components/admin/UserDialogs'
import { UserTable } from '../../components/admin/UserTable'
import { SelectField } from '../../components/FormFields'
import { PageHeader } from '../../components/PageHeader'
import { Pagination } from '../../components/Pagination'
import { Box } from '../../components/primitives/Box'
import { AnchorButton, Button } from '../../components/primitives/Button'
import { Flash } from '../../components/primitives/Flash'
import {
  EmptyState,
  ErrorState,
  LoadingState,
} from '../../components/primitives/StateViews'
import { TextInput } from '../../components/primitives/TextInput'
import { apiUrl, buildQuery } from '../../lib/paths'
import { useAsync } from '../../lib/useAsync'

const PER_PAGE = 25

const FILTERS = [
  'all',
  'admin',
  'unverified',
  'passwordless',
  'two_factor',
  'disabled',
  'active',
] as const
type UserFilter = (typeof FILTERS)[number]

const SORTS = ['created', 'username', 'last_login', 'repositories'] as const
type UserSort = (typeof SORTS)[number]

const FILTER_OPTIONS: ReadonlyArray<{ value: UserFilter; label: string }> = [
  { value: 'all', label: 'All users' },
  { value: 'admin', label: 'Administrators' },
  { value: 'unverified', label: 'Unverified' },
  { value: 'passwordless', label: 'Passwordless' },
  { value: 'two_factor', label: 'Two-factor' },
  { value: 'disabled', label: 'Disabled' },
  { value: 'active', label: 'Active' },
]

const SORT_OPTIONS: ReadonlyArray<{ value: UserSort; label: string }> = [
  { value: 'created', label: 'Newest first' },
  { value: 'username', label: 'Username' },
  { value: 'last_login', label: 'Last sign-in' },
  { value: 'repositories', label: 'Repositories' },
]

function parseFilter(value: string | null): UserFilter {
  return FILTERS.includes(value as UserFilter)
    ? (value as UserFilter)
    : 'all'
}

function parseSort(value: string | null): UserSort {
  return SORTS.includes(value as UserSort) ? (value as UserSort) : 'created'
}

function parsePage(value: string | null): number {
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 1
}

export function AdminUsersPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()

  const q = (searchParams.get('q') ?? '').trim()
  const filter = parseFilter(searchParams.get('filter'))
  const sort = parseSort(searchParams.get('sort'))
  const page = parsePage(searchParams.get('page'))

  const [creating, setCreating] = useState(false)
  const [flash, setFlash] = useState<string | null>(() => {
    const state = location.state as { flash?: unknown } | null
    return state && typeof state.flash === 'string' ? state.flash : null
  })

  const dismissFlash = () => {
    setFlash(null)
    if (location.state) {
      navigate(
        { pathname: location.pathname, search: location.search },
        { replace: true, state: null },
      )
    }
  }

  const state = useAsync(
    (signal) =>
      admin.users.list(
        {
          q: q || undefined,
          filter: filter === 'all' ? undefined : filter,
          sort,
          page,
          per_page: PER_PAGE,
        },
        { signal },
      ),
    `admin-users:${q}:${filter}:${sort}:${page}`,
  )

  const updateParams = (updates: Record<string, string | null>) => {
    const params = new URLSearchParams(searchParams)
    for (const [key, value] of Object.entries(updates)) {
      if (value === null || value === '') params.delete(key)
      else params.set(key, value)
    }
    setSearchParams(params, { replace: true })
  }

  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const value = String(data.get('q') ?? '').trim()
    updateParams({ q: value || null, page: null })
  }

  const changePage = (next: number) => {
    updateParams({ page: next > 1 ? String(next) : null })
  }

  const items = state.data?.items ?? []
  const exportHref = apiUrl(
    `/admin/users/export${buildQuery({
      q: q || undefined,
      filter: filter === 'all' ? undefined : filter,
    })}`,
  )

  return (
    <div className="space-y-4">
      <PageHeader
        title="Users"
        description="Search, inspect and manage the accounts on this instance."
        actions={
          <>
            <AnchorButton
              href={exportHref}
              download="lighthouse-users.csv"
              size="sm"
            >
              Export CSV
            </AnchorButton>
            <Button variant="primary" onClick={() => setCreating(true)}>
              Create user
            </Button>
          </>
        }
      />

      {flash ? (
        <Flash variant="success" onDismiss={dismissFlash}>
          {flash}
        </Flash>
      ) : null}

      <form
        role="search"
        aria-label="Filter users"
        className="grid gap-3 md:grid-cols-[minmax(0,1fr)_11rem_11rem_auto] md:items-end"
        onSubmit={submitSearch}
      >
        <TextInput
          key={q}
          name="q"
          label="Search users"
          defaultValue={q}
          placeholder="Username, name or e-mail"
          type="search"
          autoComplete="off"
        />
        <SelectField
          label="Filter"
          value={filter}
          onChange={(event) =>
            updateParams({
              filter: event.target.value === 'all' ? null : event.target.value,
              page: null,
            })
          }
          options={FILTER_OPTIONS}
        />
        <SelectField
          label="Sort"
          value={sort}
          onChange={(event) =>
            updateParams({
              sort: event.target.value === 'created' ? null : event.target.value,
              page: null,
            })
          }
          options={SORT_OPTIONS}
        />
        <Button type="submit" className="md:mb-0">
          Search
        </Button>
      </form>

      <Box>
        {state.loading && !state.data ? (
          <LoadingState label="Loading users…" />
        ) : null}
        {state.error ? (
          <ErrorState error={state.error} onRetry={state.reload} />
        ) : null}
        {state.data ? (
          items.length === 0 ? (
            <>
              <EmptyState
                title="No users found"
                description="Adjust the search query or filters to find accounts."
                icon={<PeopleIcon size={24} aria-hidden="true" />}
                action={
                  state.data.total > 0 ? (
                    <Button size="sm" onClick={() => changePage(1)}>
                      Back to the first page
                    </Button>
                  ) : undefined
                }
              />
              {state.data.total > 0 ? (
                <div className="px-4">
                  <Pagination
                    page={state.data.page}
                    perPage={state.data.per_page}
                    total={state.data.total}
                    onPageChange={changePage}
                  />
                </div>
              ) : null}
            </>
          ) : (
            <>
              <UserTable users={items} />
              <div className="px-4">
                <Pagination
                  page={state.data.page}
                  perPage={state.data.per_page}
                  total={state.data.total}
                  onPageChange={changePage}
                />
              </div>
            </>
          )
        ) : null}
      </Box>

      {creating ? (
        <CreateUserDialog
          onClose={() => setCreating(false)}
          onCreated={(message) => {
            setCreating(false)
            setFlash(message)
            state.reload()
          }}
        />
      ) : null}
    </div>
  )
}
