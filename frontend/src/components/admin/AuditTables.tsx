import {
  ChecklistIcon,
  ChevronRightIcon,
  PackageIcon,
  SignInIcon,
} from '@primer/octicons-react'
import { useState } from 'react'

import type {
  AdminAuditEntry,
  AdminLoginEvent,
  AdminRegistryEvent,
} from '../../api/schemas'
import { cx } from '../../lib/cx'
import {
  formatDateTime,
  formatNumber,
  formatRelativeTime,
  shortDigest,
} from '../../lib/format'
import { Label } from '../primitives/Label'
import { EmptyState } from '../primitives/StateViews'
import { Table, type TableColumn } from '../primitives/Table'

function WhenCell({ value }: { value: string }) {
  return (
    <time
      dateTime={value}
      title={formatDateTime(value)}
      className="whitespace-nowrap"
    >
      {formatRelativeTime(value)}
    </time>
  )
}

function OutcomeLabel({ success }: { success: boolean }) {
  return (
    <Label variant={success ? 'success' : 'danger'}>
      {success ? 'Success' : 'Failed'}
    </Label>
  )
}

function statusVariant(status: number): 'success' | 'attention' | 'danger' {
  if (status >= 400) return 'danger'
  if (status >= 300) return 'attention'
  return 'success'
}

function jsonText(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? 'null'
  } catch {
    return String(value)
  }
}

function AuditDetails({ entry }: { entry: AdminAuditEntry }) {
  return (
    <div id={`audit-details-${entry.id}`} className="space-y-3 text-xs">
      <div className="grid gap-1 sm:grid-cols-[7rem_minmax(0,1fr)]">
        <span className="font-semibold">Target</span>
        <span className="break-all font-mono">
          {entry.target_kind}
          {entry.target_label ? ` / ${entry.target_label}` : ''}
          {entry.target_id !== null ? ` (#${entry.target_id})` : ''}
        </span>
        <span className="font-semibold">User agent</span>
        <span className="break-all font-mono">
          {entry.user_agent ?? '-'}
        </span>
        {entry.error ? (
          <>
            <span className="font-semibold text-danger">Error</span>
            <span className="break-words text-danger">{entry.error}</span>
          </>
        ) : null}
      </div>
      <div>
        <p className="font-semibold">Metadata</p>
        {entry.metadata === null || entry.metadata === undefined ? (
          <p className="mt-0.5 text-muted">No metadata recorded.</p>
        ) : (
          <pre className="mt-1 max-h-64 overflow-auto rounded-md border border-border bg-canvas-default p-2 font-mono text-xs scrollbar-thin">
            {jsonText(entry.metadata)}
          </pre>
        )}
      </div>
    </div>
  )
}

export type AuditActionsTableProps = {
  entries: readonly AdminAuditEntry[]
}

/** Administrative actions with an expandable metadata row. */
export function AuditActionsTable({ entries }: AuditActionsTableProps) {
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set())

  const toggle = (id: number) => {
    setExpanded((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const columns: TableColumn<AdminAuditEntry>[] = [
    {
      key: 'expand',
      header: <span className="sr-only">Details</span>,
      render: (entry) => {
        const open = expanded.has(entry.id)
        return (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? `audit-details-${entry.id}` : undefined}
            aria-label={`${open ? 'Hide' : 'Show'} metadata for ${entry.action}`}
            onClick={() => toggle(entry.id)}
            className="cursor-pointer rounded p-1 text-muted hover:bg-neutral-subtle hover:text-foreground"
          >
            <ChevronRightIcon
              size={14}
              aria-hidden="true"
              className={cx('transition-transform', open && 'rotate-90')}
            />
          </button>
        )
      },
    },
    {
      key: 'when',
      header: 'When',
      render: (entry) => <WhenCell value={entry.created_at} />,
    },
    {
      key: 'actor',
      header: 'Actor',
      render: (entry) => (
        <span className="whitespace-nowrap">
          {entry.actor_username || 'system'}
        </span>
      ),
    },
    {
      key: 'action',
      header: 'Action',
      render: (entry) => (
        <span className="whitespace-nowrap font-mono text-xs">
          {entry.action}
        </span>
      ),
    },
    {
      key: 'target',
      header: 'Target',
      render: (entry) => (
        <span className="flex flex-col gap-0.5">
          <span className="font-mono text-xs">{entry.target_kind}</span>
          <span className="break-words text-xs text-muted">
            {entry.target_label || '-'}
            {entry.target_id !== null ? ` (#${entry.target_id})` : ''}
          </span>
        </span>
      ),
    },
    {
      key: 'summary',
      header: 'Summary',
      render: (entry) => (
        <span
          className="line-clamp-2 block max-w-[22rem] break-words"
          title={entry.summary || undefined}
        >
          {entry.summary || '-'}
        </span>
      ),
    },
    {
      key: 'outcome',
      header: 'Outcome',
      render: (entry) => <OutcomeLabel success={entry.success} />,
    },
    {
      key: 'ip',
      header: 'IP',
      render: (entry) => (
        <span className="whitespace-nowrap font-mono text-xs text-muted">
          {entry.ip ?? '-'}
        </span>
      ),
    },
  ]

  return (
    <Table
      columns={columns}
      rows={entries}
      rowKey={(entry) => entry.id}
      caption="Administrative actions"
      empty={
        <EmptyState
          icon={<ChecklistIcon size={24} aria-hidden="true" />}
          title="No administrative actions found"
          description="Actions taken in the administration panel are recorded here."
        />
      }
      rowDetails={(entry) =>
        expanded.has(entry.id) ? <AuditDetails entry={entry} /> : null
      }
    />
  )
}

function LoginIdentity({ event }: { event: AdminLoginEvent }) {
  if (event.service_account_id !== null) {
    return (
      <span className="flex flex-col gap-0.5">
        <span className="break-words">
          {event.service_account_username ||
            `service account #${event.service_account_id}`}
        </span>
        <span className="text-[11px] text-muted">service account</span>
      </span>
    )
  }
  if (event.username) {
    return <span className="break-words">{event.username}</span>
  }
  if (event.username_attempted) {
    return (
      <span className="flex flex-col gap-0.5">
        <span className="break-words">{event.username_attempted}</span>
        <span className="text-[11px] text-muted">attempted</span>
      </span>
    )
  }
  return <span className="text-muted">-</span>
}

export type LoginEventsTableProps = {
  events: readonly AdminLoginEvent[]
}

/** Sign-in attempts with identity, method and result. */
export function LoginEventsTable({ events }: LoginEventsTableProps) {
  const columns: TableColumn<AdminLoginEvent>[] = [
    {
      key: 'when',
      header: 'When',
      render: (event) => <WhenCell value={event.created_at} />,
    },
    {
      key: 'identity',
      header: 'Identity',
      render: (event) => <LoginIdentity event={event} />,
    },
    {
      key: 'kind',
      header: 'Kind',
      render: (event) => (
        <span className="whitespace-nowrap font-mono text-xs">
          {event.kind}
        </span>
      ),
    },
    {
      key: 'result',
      header: 'Result',
      render: (event) => <OutcomeLabel success={event.success} />,
    },
    {
      key: 'ip',
      header: 'IP',
      render: (event) => (
        <span className="whitespace-nowrap font-mono text-xs text-muted">
          {event.ip ?? '-'}
        </span>
      ),
    },
    {
      key: 'agent',
      header: 'User agent',
      render: (event) => (
        <span
          className="block max-w-[20rem] truncate text-xs text-muted"
          title={event.user_agent ?? undefined}
        >
          {event.user_agent ?? '-'}
        </span>
      ),
    },
  ]

  return (
    <Table
      columns={columns}
      rows={events}
      rowKey={(event) => event.id}
      caption="Sign-in events"
      empty={
        <EmptyState
          icon={<SignInIcon size={24} aria-hidden="true" />}
          title="No sign-in events found"
          description="Successful and failed sign-in attempts are recorded here."
        />
      }
    />
  )
}

function RegistryIdentity({ event }: { event: AdminRegistryEvent }) {
  const name =
    event.service_account_username || event.username || null
  if (name !== null) return <span className="break-words">{name}</span>
  if (event.is_anonymous) {
    return <span className="text-muted">Anonymous</span>
  }
  return <span className="text-muted">-</span>
}

export type RegistryEventsTableProps = {
  events: readonly AdminRegistryEvent[]
}

/** Registry pull/push activity with reference and digest. */
export function RegistryEventsTable({ events }: RegistryEventsTableProps) {
  const columns: TableColumn<AdminRegistryEvent>[] = [
    {
      key: 'when',
      header: 'When',
      render: (event) => <WhenCell value={event.created_at} />,
    },
    {
      key: 'action',
      header: 'Action',
      render: (event) => (
        <span className="whitespace-nowrap font-mono text-xs">
          {event.action}
        </span>
      ),
    },
    {
      key: 'repository',
      header: 'Repository',
      render: (event) => (
        <span
          className="block max-w-[16rem] truncate font-mono text-xs"
          title={
            event.repository_name
              ? `${event.repository_name}${
                  event.repository_id !== null
                    ? ` (#${event.repository_id})`
                    : ''
                }`
              : undefined
          }
        >
          {event.repository_name ?? '-'}
        </span>
      ),
    },
    {
      key: 'reference',
      header: 'Reference / digest',
      render: (event) => (
        <span className="flex flex-col gap-0.5">
          {event.reference ? (
            <span className="font-mono text-xs">{event.reference}</span>
          ) : null}
          {event.digest && event.digest !== event.reference ? (
            <span
              className="font-mono text-[11px] text-muted"
              title={event.digest}
            >
              {shortDigest(event.digest)}
            </span>
          ) : null}
          {!event.reference && !event.digest ? (
            <span className="text-muted">-</span>
          ) : null}
        </span>
      ),
    },
    {
      key: 'identity',
      header: 'Identity',
      render: (event) => <RegistryIdentity event={event} />,
    },
    {
      key: 'status',
      header: 'Status',
      render: (event) =>
        event.status === null ? (
          <span className="text-muted">-</span>
        ) : (
          <Label variant={statusVariant(event.status)}>
            {formatNumber(event.status)}
          </Label>
        ),
    },
    {
      key: 'ip',
      header: 'IP',
      render: (event) => (
        <span className="whitespace-nowrap font-mono text-xs text-muted">
          {event.ip ?? '-'}
        </span>
      ),
    },
  ]

  return (
    <Table
      columns={columns}
      rows={events}
      rowKey={(event) => event.id}
      caption="Registry events"
      empty={
        <EmptyState
          icon={<PackageIcon size={24} aria-hidden="true" />}
          title="No registry events found"
          description="Pull, push and delete activity appears here once clients use the registry."
        />
      }
    />
  )
}
