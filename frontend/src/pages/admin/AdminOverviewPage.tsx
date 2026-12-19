import { DatabaseIcon, ServerIcon, SyncIcon } from '@primer/octicons-react'
import { Link } from 'react-router-dom'

import { admin } from '../../api/endpoints'
import { AdminActivityChart, StorageBreakdown } from '../../components/admin/AdminOverviewCharts'
import { TaskStatusLabel } from '../../components/admin/AdminBits'
import { PageHeader } from '../../components/PageHeader'
import { StatCard } from '../../components/StatCard'
import { Box, BoxBody, BoxHeader } from '../../components/primitives/Box'
import { LinkButton } from '../../components/primitives/Button'
import {
  ErrorState,
  LoadingState,
} from '../../components/primitives/StateViews'
import { Table, type TableColumn } from '../../components/primitives/Table'
import { formatBytes, formatDateTime, formatNumber, formatRelativeTime } from '../../lib/format'
import { useAsync } from '../../lib/useAsync'
import type { AdminTask } from '../../api/schemas'

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (days > 0) return `${formatNumber(days)}d ${hours}h`
  if (hours > 0) return `${hours}h ${minutes}m`
  return `${minutes}m`
}

export function AdminOverviewPage() {
  const { data, error, loading, reload } = useAsync(
    (signal) => admin.overview({ signal }),
    'admin-overview',
  )

  if (loading && !data) return <LoadingState label="Loading instance overview…" />
  if (error) return <ErrorState error={error} onRetry={reload} />
  if (!data) return null

  const { counts, storage, runtime } = data

  const taskColumns: TableColumn<AdminTask>[] = [
    {
      key: 'kind',
      header: 'Task',
      render: (task) => <span className="font-mono text-xs">{task.kind}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (task) => <TaskStatusLabel status={task.status} />,
    },
    {
      key: 'actor',
      header: 'Started by',
      render: (task) => task.actor_username ?? '—',
    },
    {
      key: 'created',
      header: 'When',
      render: (task) => (
        <span title={formatDateTime(task.created_at)}>
          {formatRelativeTime(task.created_at)}
        </span>
      ),
    },
    {
      key: 'result',
      header: 'Result',
      render: (task) => {
        if (task.error) {
          return <span className="text-danger">{task.error}</span>
        }
        if (task.result && typeof task.result === 'object') {
          const report = task.result as Record<string, unknown>
          const deleted = report.blobs_deleted ?? report.removed
          if (typeof deleted === 'number') {
            return <span>{formatNumber(deleted)} removed</span>
          }
        }
        return <span className="text-muted">—</span>
      },
    },
  ]

  return (
    <div className="space-y-4">
      <PageHeader
        title="Administration"
        description="Instance health, storage and recent administrative activity."
        actions={
          <>
            <LinkButton
              to="/admin/maintenance"
              size="sm"
              leadingIcon={<SyncIcon size={14} aria-hidden="true" />}
            >
              Maintenance
            </LinkButton>
            <LinkButton to="/admin/users" size="sm">
              Manage users
            </LinkButton>
          </>
        }
      />

      <section aria-labelledby="admin-users-heading" className="space-y-2">
        <h2 id="admin-users-heading" className="text-sm font-semibold">
          People
        </h2>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-6">
          <StatCard label="Users" value={formatNumber(counts.users)} hint={`${formatNumber(counts.verified_users)} verified`} />
          <StatCard label="Admins" value={formatNumber(counts.admin_users)} />
          <StatCard label="SSO-only" value={formatNumber(counts.passwordless_users)} />
          <StatCard label="2FA enabled" value={formatNumber(counts.two_factor_users)} />
          <StatCard label="Suspended" value={formatNumber(counts.disabled_users)} />
          <StatCard label="Active sessions" value={formatNumber(counts.active_sessions)} />
        </div>
      </section>

      <section aria-labelledby="admin-content-heading" className="space-y-2">
        <h2 id="admin-content-heading" className="text-sm font-semibold">
          Content
        </h2>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-6">
          <StatCard label="Namespaces" value={formatNumber(counts.namespaces)} hint={`${formatNumber(counts.workspaces)} workspaces`} />
          <StatCard label="Repositories" value={formatNumber(counts.repositories)} hint={`${formatNumber(counts.public_repositories)} public`} />
          <StatCard label="Tags" value={formatNumber(counts.tags)} />
          <StatCard label="Manifests" value={formatNumber(counts.manifests)} />
          <StatCard label="Blobs" value={formatNumber(counts.blobs)} />
          <StatCard label="In-progress uploads" value={formatNumber(counts.uploads)} hint={`${formatBytes(counts.upload_bytes)} received`} />
        </div>
      </section>

      <section aria-labelledby="admin-traffic-heading" className="space-y-2">
        <h2 id="admin-traffic-heading" className="text-sm font-semibold">
          Last 24 hours
        </h2>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          <StatCard label="Pulls" value={formatNumber(counts.pulls_24h)} />
          <StatCard label="Pushes" value={formatNumber(counts.pushes_24h)} />
          <StatCard label="Sign-ins" value={formatNumber(counts.logins_24h)} />
          <StatCard label="Failed sign-ins" value={formatNumber(counts.failed_logins_24h)} />
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-3">
        <Box>
          <BoxHeader>
            <h2 className="text-sm font-semibold">New users · 30 days</h2>
          </BoxHeader>
          <BoxBody>
            <AdminActivityChart data={data.series.signups} label="Sign-ups" />
          </BoxBody>
        </Box>
        <Box>
          <BoxHeader>
            <h2 className="text-sm font-semibold">Pulls · 30 days</h2>
          </BoxHeader>
          <BoxBody>
            <AdminActivityChart data={data.series.pulls} label="Pulls" />
          </BoxBody>
        </Box>
        <Box>
          <BoxHeader>
            <h2 className="text-sm font-semibold">Pushes · 30 days</h2>
          </BoxHeader>
          <BoxBody>
            <AdminActivityChart data={data.series.pushes} label="Pushes" tone="success" />
          </BoxBody>
        </Box>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Box>
          <BoxHeader>
            <h2 className="text-sm font-semibold">Storage</h2>
            <DatabaseIcon size={16} aria-hidden="true" className="text-muted" />
          </BoxHeader>
          <BoxBody className="grid grid-cols-2 gap-4 text-sm">
            <div>
              <p className="text-xs text-muted">Content (deduplicated)</p>
              <p className="font-semibold">{formatBytes(storage.blob_bytes)}</p>
            </div>
            <div>
              <p className="text-xs text-muted">Database</p>
              <p className="font-semibold">{formatBytes(storage.database_bytes)}</p>
            </div>
            <div>
              <p className="text-xs text-muted">WAL</p>
              <p className="font-semibold">{formatBytes(storage.database_wal_bytes)}</p>
            </div>
            <div>
              <p className="text-xs text-muted">Last GC</p>
              <p className="font-semibold">
                {data.last_gc
                  ? formatRelativeTime(data.last_gc.created_at)
                  : 'Never'}
              </p>
            </div>
            <div className="col-span-2">
              <p className="mb-1 text-xs text-muted">Largest repositories</p>
              <StorageBreakdown
                data={storage.top_repositories}
                total={storage.blob_bytes}
              />
            </div>
          </BoxBody>
        </Box>

        <Box>
          <BoxHeader>
            <h2 className="text-sm font-semibold">Runtime</h2>
            <ServerIcon size={16} aria-hidden="true" className="text-muted" />
          </BoxHeader>
          <BoxBody className="grid grid-cols-2 gap-4 text-sm">
            <div>
              <p className="text-xs text-muted">Version</p>
              <p className="font-mono text-xs">{runtime.version}</p>
            </div>
            <div>
              <p className="text-xs text-muted">Uptime</p>
              <p className="font-semibold">{formatUptime(runtime.uptime_seconds)}</p>
            </div>
            <div>
              <p className="text-xs text-muted">Public host</p>
              <p className="break-all font-mono text-xs">{runtime.public_host}</p>
            </div>
            <div>
              <p className="text-xs text-muted">Next janitor run</p>
              <p className="font-semibold" title={formatDateTime(runtime.janitor_next_run)}>
                {formatRelativeTime(runtime.janitor_next_run)}
              </p>
            </div>
          </BoxBody>
        </Box>
      </div>

      <Box>
        <BoxHeader>
          <h2 className="text-sm font-semibold">Recent tasks</h2>
          <Link to="/admin/maintenance" className="text-xs text-accent hover:underline">
            View all
          </Link>
        </BoxHeader>
        <Table
          columns={taskColumns}
          rows={data.recent_tasks}
          rowKey={(task) => task.id}
          empty={<p className="px-4 py-6 text-sm text-muted">No maintenance tasks have run yet.</p>}
        />
      </Box>

      <Box>
        <BoxHeader>
          <h2 className="text-sm font-semibold">Recent administrative actions</h2>
          <Link to="/admin/audit" className="text-xs text-accent hover:underline">
            Open audit log
          </Link>
        </BoxHeader>
        {data.recent_audit.length === 0 ? (
          <p className="px-4 py-6 text-sm text-muted">No administrative actions recorded yet.</p>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {data.recent_audit.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-2">
                <span>
                  <span className="font-medium">{entry.actor_username || 'system'}</span>{' '}
                  <span className="text-muted">{entry.summary}</span>
                </span>
                <span className="text-xs text-muted" title={formatDateTime(entry.created_at)}>
                  {formatRelativeTime(entry.created_at)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Box>
    </div>
  )
}
