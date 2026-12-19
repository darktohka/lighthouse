import { useEffect, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'

import { admin } from '../../api/endpoints'
import type { Page } from '../../api/schemas'
import {
  AuditActionsTable,
  LoginEventsTable,
  RegistryEventsTable,
} from '../../components/admin/AuditTables'
import { SelectField } from '../../components/FormFields'
import { PageHeader } from '../../components/PageHeader'
import { Pagination } from '../../components/Pagination'
import { TabNav, TabPanel } from '../../components/Tabs'
import { Box } from '../../components/primitives/Box'
import {
  ErrorState,
  LoadingState,
} from '../../components/primitives/StateViews'
import { TextInput } from '../../components/primitives/TextInput'
import { useAsync, type AsyncResult } from '../../lib/useAsync'

const PER_PAGE = 25
const FILTER_DELAY_MS = 300

type AuditTab = 'actions' | 'logins' | 'registry'

const TABS: ReadonlyArray<{ id: AuditTab; label: string }> = [
  { id: 'actions', label: 'Administrative actions' },
  { id: 'logins', label: 'Sign-ins' },
  { id: 'registry', label: 'Registry events' },
]

type SuccessFilter = 'any' | 'success' | 'failure'

const SUCCESS_OPTIONS = [
  { value: 'any', label: 'Any result' },
  { value: 'success', label: 'Successful' },
  { value: 'failure', label: 'Failed' },
] as const

function parsePage(raw: string | null): number {
  const value = Number(raw ?? '1')
  return Number.isInteger(value) && value > 0 ? value : 1
}

function useDebouncedValue<T>(value: T, delayMs = FILTER_DELAY_MS): T {
  const [debounced, setDebounced] = useState(value)

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs)
    return () => window.clearTimeout(timer)
  }, [value, delayMs])

  return debounced
}

type AuditResultsProps<T> = {
  state: AsyncResult<Page<T>>
  loadingLabel: string
  children: (data: Page<T>) => ReactNode
}

/** Shared loading, error and result handling for one audit tab. */
function AuditResults<T>({
  state,
  loadingLabel,
  children,
}: AuditResultsProps<T>) {
  return (
    <Box aria-busy={state.loading || undefined}>
      {state.loading ? <LoadingState label={loadingLabel} /> : null}
      {!state.loading && state.error ? (
        <div className="p-4">
          <ErrorState error={state.error} onRetry={state.reload} />
        </div>
      ) : null}
      {!state.loading && state.data ? children(state.data) : null}
    </Box>
  )
}

export function AdminAuditPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedTab = searchParams.get('tab')
  const tab: AuditTab =
    requestedTab === 'logins' || requestedTab === 'registry'
      ? requestedTab
      : 'actions'
  const qRaw = searchParams.get('q') ?? ''
  const q = qRaw.trim()
  const page = parsePage(searchParams.get('page'))

  const [successFilter, setSuccessFilter] = useState<SuccessFilter>('any')
  const [kindInput, setKindInput] = useState('')
  const [actionInput, setActionInput] = useState('')
  const debouncedQ = useDebouncedValue(q)
  const kind = useDebouncedValue(kindInput.trim())
  const action = useDebouncedValue(actionInput.trim())

  // The search box is controlled directly by the URL (`q`), and keystrokes
  // replace the current history entry. The API waits for the debounced value.
  const changeQuery = (value: string) => {
    setSearchParams(
      (previous) => {
        const params = new URLSearchParams(previous)
        if (value.length > 0) params.set('q', value)
        else params.delete('q')
        params.delete('page')
        return params
      },
      { replace: true },
    )
  }

  const resetPage = () => {
    if (!searchParams.has('page')) return
    const params = new URLSearchParams(searchParams)
    params.delete('page')
    setSearchParams(params, { replace: true })
  }

  const changePage = (next: number) => {
    if (next === page) return
    const params = new URLSearchParams(searchParams)
    if (next <= 1) params.delete('page')
    else params.set('page', String(next))
    setSearchParams(params)
  }

  const changeTab = (next: AuditTab) => {
    if (next === tab) return
    const params = new URLSearchParams(searchParams)
    params.set('tab', next)
    params.delete('page')
    setSearchParams(params, { replace: true })
  }

  const changeSuccess = (value: string) => {
    setSuccessFilter(
      value === 'success' || value === 'failure' ? value : 'any',
    )
    resetPage()
  }

  const actionsState = useAsync(
    (signal) =>
      admin.audit.actions(
        { q: debouncedQ || undefined, page, per_page: PER_PAGE },
        { signal },
      ),
    `admin-audit:actions:${debouncedQ}:${page}`,
    tab === 'actions',
  )

  const loginsState = useAsync(
    (signal) =>
      admin.audit.loginEvents(
        {
          q: debouncedQ || undefined,
          success:
            successFilter === 'any' ? undefined : successFilter === 'success',
          kind: kind || undefined,
          page,
          per_page: PER_PAGE,
        },
        { signal },
      ),
    `admin-audit:logins:${debouncedQ}:${successFilter}:${kind}:${page}`,
    tab === 'logins',
  )

  const registryState = useAsync(
    (signal) =>
      admin.audit.registryEvents(
        {
          q: debouncedQ || undefined,
          action: action || undefined,
          page,
          per_page: PER_PAGE,
        },
        { signal },
      ),
    `admin-audit:registry:${debouncedQ}:${action}:${page}`,
    tab === 'registry',
  )

  return (
    <div className="space-y-4">
      <PageHeader
        title="Audit"
        description="Administrative actions, sign-in attempts and registry traffic recorded on this instance."
      />

      <TabNav
        label="Audit views"
        tabs={TABS}
        active={tab}
        onChange={(id) => {
          if (id === 'actions' || id === 'logins' || id === 'registry') {
            changeTab(id)
          }
        }}
      />

      <TabPanel id="actions" active={tab}>
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-full sm:w-80">
              <TextInput
                label="Search"
                type="search"
                value={qRaw}
                placeholder="Actor, action, target or summary"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => changeQuery(event.target.value)}
              />
            </div>
          </div>

          <AuditResults
            state={actionsState}
            loadingLabel="Loading administrative actions…"
          >
            {(data) => (
              <>
                <AuditActionsTable entries={data.items} />
                <div className="px-4">
                  <Pagination
                    page={data.page}
                    perPage={data.per_page}
                    total={data.total}
                    onPageChange={changePage}
                  />
                </div>
              </>
            )}
          </AuditResults>
        </div>
      </TabPanel>

      <TabPanel id="logins" active={tab}>
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-full sm:w-72">
              <TextInput
                label="Search"
                type="search"
                value={qRaw}
                placeholder="Username, attempt, IP or user agent"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => changeQuery(event.target.value)}
              />
            </div>
            <div className="w-40">
              <SelectField
                label="Result"
                value={successFilter}
                onChange={(event) => changeSuccess(event.target.value)}
                options={SUCCESS_OPTIONS}
              />
            </div>
            <div className="w-40">
              <TextInput
                label="Kind"
                value={kindInput}
                placeholder="e.g. password"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => {
                  setKindInput(event.target.value)
                  resetPage()
                }}
              />
            </div>
          </div>

          <AuditResults
            state={loginsState}
            loadingLabel="Loading sign-in events…"
          >
            {(data) => (
              <>
                <LoginEventsTable events={data.items} />
                <div className="px-4">
                  <Pagination
                    page={data.page}
                    perPage={data.per_page}
                    total={data.total}
                    onPageChange={changePage}
                  />
                </div>
              </>
            )}
          </AuditResults>
        </div>
      </TabPanel>

      <TabPanel id="registry" active={tab}>
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-full sm:w-72">
              <TextInput
                label="Search"
                type="search"
                value={qRaw}
                placeholder="Repository, reference, digest, IP or user"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => changeQuery(event.target.value)}
              />
            </div>
            <div className="w-40">
              <TextInput
                label="Action"
                value={actionInput}
                placeholder="e.g. blob.pull"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => {
                  setActionInput(event.target.value)
                  resetPage()
                }}
              />
            </div>
          </div>

          <AuditResults
            state={registryState}
            loadingLabel="Loading registry events…"
          >
            {(data) => (
              <>
                <RegistryEventsTable events={data.items} />
                <div className="px-4">
                  <Pagination
                    page={data.page}
                    perPage={data.per_page}
                    total={data.total}
                    onPageChange={changePage}
                  />
                </div>
              </>
            )}
          </AuditResults>
        </div>
      </TabPanel>
    </div>
  )
}
