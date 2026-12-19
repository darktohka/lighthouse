import {
  ChevronRightIcon,
  PlayIcon,
} from '@primer/octicons-react'
import { useId, useState } from 'react'

import { isApiError } from '../../api/client'
import { admin } from '../../api/endpoints'
import type { AdminTask } from '../../api/schemas'
import {
  formatDateTime,
  formatNumber,
  formatRelativeTime,
} from '../../lib/format'
import { cx } from '../../lib/cx'
import { Box, BoxBody, BoxHeader } from '../primitives/Box'
import { Button } from '../primitives/Button'
import { Dialog } from '../primitives/Dialog'
import { Flash } from '../primitives/Flash'
import { Label } from '../primitives/Label'
import { Spinner } from '../primitives/StateViews'
import { Table, type TableColumn } from '../primitives/Table'
import { TextInput } from '../primitives/TextInput'
import { TaskStatusLabel } from './AdminBits'

/** Task kinds accepted by `POST /admin/tasks`, spelled exactly. */
type TaskKind =
  | 'gc_dry_run'
  | 'gc_run'
  | 'storage_sweep_orphans'
  | 'uploads_cleanup'
  | 'sessions_cleanup'
  | 'tokens_cleanup'
  | 'cache_flush'
  | 'db_optimize'
  | 'db_checkpoint'
  | 'db_quick_check'
  | 'db_vacuum'
  | 'email_test'

type TaskParameter = {
  name: 'grace_secs' | 'ttl_secs' | 'to'
  label: string
  hint: string
  type: 'number' | 'email'
  placeholder?: string
}

type TaskDefinition = {
  kind: TaskKind
  title: string
  description: string
  /** Red framing and a danger-styled Run button. */
  danger?: boolean
  /** Ask for a yes/no confirmation before the task starts. */
  confirm?: boolean
  /** The confirmation phrase that must be typed before the task starts. */
  confirmPhrase?: string
  parameters?: readonly TaskParameter[]
}

const GRACE_PARAMETER: TaskParameter = {
  name: 'grace_secs',
  label: 'Grace period (seconds)',
  hint: 'Leave blank to use the server GC grace window.',
  type: 'number',
  placeholder: 'Server default',
}

const TASK_DEFINITIONS: readonly TaskDefinition[] = [
  {
    kind: 'gc_dry_run',
    title: 'Garbage collection (dry run)',
    description:
      'Walk the registry and report the blobs, manifests and tags that garbage collection would remove, without deleting anything. The grace window protects recent pushes.',
    parameters: [GRACE_PARAMETER],
  },
  {
    kind: 'gc_run',
    title: 'Run garbage collection',
    description:
      'Mark unreachable blobs, manifests and tags, then sweep them from storage. The grace window leaves recently pushed content alone, so in-flight pushes are protected.',
    confirmPhrase: 'RUN GC',
    parameters: [GRACE_PARAMETER],
  },
  {
    kind: 'storage_sweep_orphans',
    title: 'Sweep orphan blob files',
    description:
      'Delete blob files on disk that no database record references, for example after an interrupted push. Files newer than the grace window are kept.',
    confirm: true,
    parameters: [GRACE_PARAMETER],
  },
  {
    kind: 'uploads_cleanup',
    title: 'Clean up stale uploads',
    description:
      'Remove unfinished upload sessions and their partial files once they are older than the TTL.',
    confirm: true,
    parameters: [
      {
        name: 'ttl_secs',
        label: 'TTL (seconds)',
        hint: 'Leave blank to use the configured upload session TTL.',
        type: 'number',
        placeholder: 'Server default',
      },
    ],
  },
  {
    kind: 'sessions_cleanup',
    title: 'Remove expired sessions',
    description: 'Delete web sessions whose expiry time has passed.',
  },
  {
    kind: 'tokens_cleanup',
    title: 'Remove expired tokens',
    description:
      'Delete used or expired e-mail tokens, OIDC login state and registry refresh tokens.',
  },
  {
    kind: 'cache_flush',
    title: 'Flush layer caches',
    description:
      'Clear the in-memory layer, listing and diff caches. They repopulate on demand, so the first requests afterwards are slower.',
  },
  {
    kind: 'db_optimize',
    title: 'Optimize database',
    description:
      'Run SQLite PRAGMA optimize so the query planner has current statistics.',
  },
  {
    kind: 'db_checkpoint',
    title: 'Checkpoint WAL (TRUNCATE)',
    description:
      'Copy the write-ahead log into the database file and truncate the WAL. Brief writer stalls are possible.',
  },
  {
    kind: 'db_quick_check',
    title: 'Database quick check',
    description:
      'Run SQLite PRAGMA quick_check to look for corruption. The result lists any problems found.',
  },
  {
    kind: 'db_vacuum',
    title: 'VACUUM database',
    description:
      'Rebuild the database file to reclaim free pages. Writers are blocked while VACUUM runs, and the rebuild needs enough free disk space for a second copy.',
    danger: true,
    confirmPhrase: 'VACUUM',
  },
  {
    kind: 'email_test',
    title: 'Send test e-mail',
    description:
      'Send a short test message to confirm that outbound e-mail delivery works.',
    parameters: [
      {
        name: 'to',
        label: 'Recipient',
        hint: 'Leave blank to send to the signed-in administrator.',
        type: 'email',
        placeholder: 'you@example.com',
      },
    ],
  },
]

function parseSeconds(raw: string): number | null {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const value = Number(trimmed)
  return Number.isSafeInteger(value) ? value : null
}

function parameterError(field: TaskParameter, raw: string): string | null {
  if (field.type !== 'number') return null
  if (raw.trim().length === 0) return null
  return parseSeconds(raw) === null
    ? 'Enter a whole number of seconds (0 or more).'
    : null
}

function startErrorMessage(error: unknown): string {
  if (!isApiError(error)) return 'The task could not be started.'
  if (error.status === 409) {
    const detail = /[.!?]$/.test(error.message)
      ? error.message
      : `${error.message}.`
    return `Another maintenance task is already running. ${detail} Wait for it to finish and try again.`
  }
  return error.message
}

function lastTaskOfKind(
  tasks: readonly AdminTask[],
  kind: string,
): AdminTask | null {
  let latest: AdminTask | null = null
  for (const task of tasks) {
    if (task.kind !== kind) continue
    if (
      latest === null ||
      Date.parse(task.created_at) >= Date.parse(latest.created_at)
    ) {
      latest = task
    }
  }
  return latest
}

function activeTaskOfKind(
  tasks: readonly AdminTask[],
  kind: string,
): AdminTask | null {
  return (
    tasks.find(
      (task) =>
        task.kind === kind &&
        (task.status === 'queued' || task.status === 'running'),
    ) ?? null
  )
}

function formatDuration(task: AdminTask): string {
  if (!task.started_at || !task.finished_at) return '-'
  const started = Date.parse(task.started_at)
  const finished = Date.parse(task.finished_at)
  if (Number.isNaN(started) || Number.isNaN(finished) || finished < started) {
    return '-'
  }
  const ms = finished - started
  if (ms < 1000) return `${ms} ms`
  if (ms < 60_000) {
    return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`
  }
  const minutes = Math.floor(ms / 60_000)
  const seconds = Math.round((ms % 60_000) / 1000)
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`
}

function formatResultValue(value: unknown): string {
  if (typeof value === 'number') return formatNumber(value)
  if (typeof value === 'boolean') return value ? 'yes' : 'no'
  if (typeof value === 'string') {
    return value.length > 60 ? `${value.slice(0, 60)}…` : value
  }
  if (value === null) return 'null'
  try {
    const serialized = JSON.stringify(value)
    if (serialized === undefined) return String(value)
    return serialized.length > 60 ? `${serialized.slice(0, 60)}…` : serialized
  } catch {
    return String(value)
  }
}

function summarizeResult(task: AdminTask) {
  if (task.error) {
    return <span className="break-words text-danger">{task.error}</span>
  }
  if (task.result === null || task.result === undefined) {
    return (
      <span className="text-muted">
        {task.status === 'queued' || task.status === 'running'
          ? 'In progress'
          : '-'}
      </span>
    )
  }
  if (typeof task.result !== 'object') {
    return (
      <span className="font-mono text-xs">{formatResultValue(task.result)}</span>
    )
  }
  const entries = Object.entries(task.result as Record<string, unknown>)
    .filter(([, value]) => value !== null && value !== undefined)
    .slice(0, 3)
    .map(([key, value]) => `${key.replaceAll('_', ' ')}: ${formatResultValue(value)}`)
  if (entries.length === 0) {
    return (
      <span className="font-mono text-xs text-muted">
        {formatResultValue(task.result)}
      </span>
    )
  }
  return (
    <span
      className="text-xs text-muted"
      title={formatResultValue(task.result)}
    >
      {entries.join(' · ')}
    </span>
  )
}

function jsonText(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? 'null'
  } catch {
    return String(value)
  }
}

function TaskDetails({ task }: { task: AdminTask }) {
  return (
    <div id={`task-details-${task.id}`} className="space-y-3 text-xs">
      {task.error ? (
        <div>
          <p className="font-semibold text-danger">Error</p>
          <p className="mt-0.5 break-words text-danger">{task.error}</p>
        </div>
      ) : null}
      <div>
        <p className="font-semibold">Result</p>
        {task.result === null || task.result === undefined ? (
          <p className="mt-0.5 text-muted">No result recorded.</p>
        ) : (
          <pre className="mt-1 max-h-64 overflow-auto rounded-md border border-border bg-canvas-default p-2 font-mono text-xs scrollbar-thin">
            {jsonText(task.result)}
          </pre>
        )}
      </div>
      <div>
        <p className="font-semibold">Parameters</p>
        <pre className="mt-1 max-h-40 overflow-auto rounded-md border border-border bg-canvas-default p-2 font-mono text-xs scrollbar-thin">
          {jsonText(task.params)}
        </pre>
      </div>
    </div>
  )
}

export type TaskPanelsProps = {
  tasks: readonly AdminTask[]
  onStarted: (task: AdminTask) => void
  /** Used only as the placeholder for the test e-mail recipient. */
  defaultRecipient?: string | null
}

/** One card per maintenance task kind, with optional parameters and confirm. */
export function TaskPanels({
  tasks,
  onStarted,
  defaultRecipient,
}: TaskPanelsProps) {
  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {TASK_DEFINITIONS.map((definition) => (
        <TaskPanel
          key={definition.kind}
          definition={definition}
          tasks={tasks}
          onStarted={onStarted}
          defaultRecipient={defaultRecipient}
        />
      ))}
    </div>
  )
}

type TaskPanelProps = {
  definition: TaskDefinition
  tasks: readonly AdminTask[]
  onStarted: (task: AdminTask) => void
  defaultRecipient?: string | null
}

function TaskPanel({
  definition,
  tasks,
  onStarted,
  defaultRecipient,
}: TaskPanelProps) {
  const titleId = useId()
  const formId = useId()
  const [values, setValues] = useState<Record<string, string>>({})
  const [starting, setStarting] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [phrase, setPhrase] = useState('')

  const lastTask = lastTaskOfKind(tasks, definition.kind)
  const activeTask = activeTaskOfKind(tasks, definition.kind)
  const confirmRequired = definition.confirmPhrase !== undefined
  const needsConfirm = definition.confirm === true || confirmRequired

  const params: Record<string, unknown> = {}
  let invalid = false
  for (const field of definition.parameters ?? []) {
    const raw = values[field.name] ?? ''
    if (parameterError(field, raw) !== null) {
      invalid = true
      continue
    }
    const trimmed = raw.trim()
    if (trimmed.length === 0) continue
    if (field.type === 'number') {
      const seconds = parseSeconds(trimmed)
      if (seconds !== null) params[field.name] = seconds
    } else {
      params[field.name] = trimmed
    }
  }

  const closeConfirm = () => {
    setConfirmOpen(false)
    setPhrase('')
  }

  const runTask = () => {
    if (starting) return
    if (
      definition.confirmPhrase !== undefined &&
      phrase.trim() !== definition.confirmPhrase
    ) {
      return
    }
    setActionError(null)
    setStarting(true)
    void admin.tasks.start(definition.kind, params).then(
      (task) => {
        setStarting(false)
        closeConfirm()
        onStarted(task)
      },
      (error: unknown) => {
        setStarting(false)
        closeConfirm()
        setActionError(startErrorMessage(error))
      },
    )
  }

  const requestRun = () => {
    setActionError(null)
    if (needsConfirm) {
      setPhrase('')
      setConfirmOpen(true)
      return
    }
    runTask()
  }

  const runDisabled = starting || activeTask !== null || invalid
  const runLabel = starting
    ? 'Starting…'
    : activeTask
      ? activeTask.status === 'running'
        ? 'Running…'
        : 'Queued…'
      : 'Run'

  return (
    <Box
      role="group"
      className={cx(
        'flex h-full flex-col',
        definition.danger ? 'ring-1 ring-danger' : undefined,
      )}
      aria-labelledby={titleId}
    >
      <BoxHeader>
        <h3 id={titleId} className="text-sm font-semibold">
          {definition.title}
        </h3>
        {definition.danger ? <Label variant="danger">Danger</Label> : null}
      </BoxHeader>
      <BoxBody className="flex flex-1 flex-col gap-3">
        <p className="text-xs text-muted">{definition.description}</p>

        {(definition.parameters ?? []).length > 0 ? (
          <div className="space-y-2">
            {(definition.parameters ?? []).map((field) => {
              const raw = values[field.name] ?? ''
              const hint =
                field.name === 'to' && defaultRecipient
                  ? `Leave blank to send to ${defaultRecipient}.`
                  : field.hint
              const placeholder =
                field.name === 'to' && defaultRecipient
                  ? defaultRecipient
                  : field.placeholder
              return (
                <TextInput
                  key={field.name}
                  label={field.label}
                  type={field.type === 'number' ? 'text' : field.type}
                  inputMode={field.type === 'number' ? 'numeric' : undefined}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={placeholder}
                  value={raw}
                  onChange={(event) =>
                    setValues((previous) => ({
                      ...previous,
                      [field.name]: event.target.value,
                    }))
                  }
                  hint={hint}
                  error={parameterError(field, raw)}
                />
              )
            })}
          </div>
        ) : null}

        {actionError ? (
          <Flash variant="danger" onDismiss={() => setActionError(null)}>
            {actionError}
          </Flash>
        ) : null}

        <div className="mt-auto space-y-2 border-t border-border pt-2">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">
                Last run
              </p>
              {lastTask ? (
                <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs">
                  <TaskStatusLabel status={lastTask.status} />
                  <time
                    dateTime={lastTask.created_at}
                    title={formatDateTime(lastTask.created_at)}
                    className="text-muted"
                  >
                    {formatRelativeTime(lastTask.created_at)}
                  </time>
                </p>
              ) : (
                <p className="mt-0.5 text-xs text-muted">Never run</p>
              )}
            </div>
            <Button
              size="sm"
              variant={definition.danger ? 'danger' : 'primary'}
              disabled={runDisabled}
              title={
                activeTask
                  ? `A ${definition.kind} task is already ${activeTask.status}.`
                  : invalid
                    ? 'Fix the parameter values before running this task.'
                    : undefined
              }
              onClick={requestRun}
              leadingIcon={
                starting ? (
                  <Spinner className="h-3.5 w-3.5" />
                ) : (
                  <PlayIcon size={14} aria-hidden="true" />
                )
              }
            >
              {runLabel}
            </Button>
          </div>
          {lastTask?.error ? (
            <p
              className="line-clamp-2 break-words text-xs text-danger"
              title={lastTask.error}
            >
              {lastTask.error}
            </p>
          ) : null}
        </div>
      </BoxBody>

      <Dialog
        open={confirmOpen}
        onClose={closeConfirm}
        title={definition.title}
        description="This action cannot be undone."
        widthClassName="max-w-lg"
        footer={
          <>
            <Button size="sm" onClick={closeConfirm} disabled={starting}>
              Cancel
            </Button>
            <Button
              size="sm"
              type="submit"
              form={formId}
              variant={definition.danger ? 'danger' : 'primary'}
              disabled={
                starting ||
                (definition.confirmPhrase !== undefined &&
                  phrase.trim() !== definition.confirmPhrase)
              }
            >
              {starting ? 'Starting…' : 'Run task'}
            </Button>
          </>
        }
      >
        <form
          id={formId}
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault()
            runTask()
          }}
        >
          <p className="text-sm">{definition.description}</p>
          {confirmRequired ? (
            <TextInput
              label={`Type ${definition.confirmPhrase} to confirm`}
              value={phrase}
              onChange={(event) => setPhrase(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              placeholder={definition.confirmPhrase}
              hint="The phrase must match exactly."
            />
          ) : null}
        </form>
      </Dialog>
    </Box>
  )
}

export type TaskHistoryProps = {
  tasks: readonly AdminTask[]
}

/** Expandable history of maintenance tasks, newest first. */
export function TaskHistory({ tasks }: TaskHistoryProps) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())

  const toggle = (id: string) => {
    setExpanded((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const columns: TableColumn<AdminTask>[] = [
    {
      key: 'expand',
      header: <span className="sr-only">Details</span>,
      render: (task) => {
        const open = expanded.has(task.id)
        return (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? `task-details-${task.id}` : undefined}
            aria-label={`${open ? 'Hide' : 'Show'} result for ${task.kind}`}
            onClick={() => toggle(task.id)}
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
      key: 'kind',
      header: 'Kind',
      render: (task) => (
        <span className="whitespace-nowrap font-mono text-xs">{task.kind}</span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (task) => <TaskStatusLabel status={task.status} />,
    },
    {
      key: 'actor',
      header: 'Started by',
      render: (task) => (
        <span className="whitespace-nowrap">
          {task.actor_username || 'system'}
        </span>
      ),
    },
    {
      key: 'created',
      header: 'Created',
      render: (task) => (
        <time
          dateTime={task.created_at}
          title={formatDateTime(task.created_at)}
          className="whitespace-nowrap"
        >
          {formatRelativeTime(task.created_at)}
        </time>
      ),
    },
    {
      key: 'duration',
      header: 'Duration',
      align: 'right',
      render: (task) => (
        <span className="whitespace-nowrap font-mono text-xs">
          {formatDuration(task)}
        </span>
      ),
    },
    {
      key: 'outcome',
      header: 'Result / error',
      render: (task) => (
        <span className="block max-w-[24rem]">{summarizeResult(task)}</span>
      ),
    },
  ]

  return (
    <Table
      columns={columns}
      rows={tasks}
      rowKey={(task) => task.id}
      caption="Maintenance task history"
      empty={
        <p className="px-4 py-6 text-sm text-muted">
          No maintenance tasks have run yet.
        </p>
      }
      rowDetails={(task) =>
        expanded.has(task.id) ? <TaskDetails task={task} /> : null
      }
    />
  )
}
