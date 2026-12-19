import { useEffect, useState } from 'react'

import { admin } from '../../api/endpoints'
import type { AdminTask } from '../../api/schemas'
import {
  TaskHistory,
  TaskPanels,
} from '../../components/admin/TaskPanels'
import { PageHeader } from '../../components/PageHeader'
import { Box, BoxHeader } from '../../components/primitives/Box'
import { Flash } from '../../components/primitives/Flash'
import {
  ErrorState,
  LoadingState,
  Spinner,
} from '../../components/primitives/StateViews'
import { useAuth } from '../../lib/auth-context'
import { formatNumber } from '../../lib/format'
import { useAsync } from '../../lib/useAsync'

const TASK_HISTORY_LIMIT = 100
const POLL_INTERVAL_MS = 2000

export function AdminMaintenancePage() {
  const { user } = useAuth()
  const [notice, setNotice] = useState<string | null>(null)
  const { data, error, loading, reload } = useAsync(
    (signal) => admin.tasks.list(TASK_HISTORY_LIMIT, { signal }),
    'admin-tasks',
  )

  const tasks: readonly AdminTask[] = data?.items ?? []
  const anyActive = tasks.some(
    (task) => task.status === 'queued' || task.status === 'running',
  )

  // Follow a running task until it reaches a terminal state; stop as soon as
  // nothing is queued or running.
  useEffect(() => {
    if (!anyActive) return
    const timer = window.setInterval(() => reload(), POLL_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [anyActive, reload])

  const handleStarted = (task: AdminTask) => {
    setNotice(
      `A ${task.kind} task started in the background. Its status is shown below.`,
    )
    reload()
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Maintenance"
        description="Maintenance tasks run in the background and are recorded for auditing. Start a task here and follow its progress in the task history."
      />

      {notice ? (
        <Flash variant="success" onDismiss={() => setNotice(null)}>
          {notice}
        </Flash>
      ) : null}

      {loading && !data ? (
        <LoadingState label="Loading maintenance tasks…" />
      ) : null}
      {error ? <ErrorState error={error} onRetry={reload} /> : null}

      {data ? (
        <>
          <section aria-labelledby="available-tasks-heading" className="space-y-2">
            <h2
              id="available-tasks-heading"
              className="text-sm font-semibold"
            >
              Available tasks
            </h2>
            <TaskPanels
              tasks={data.items}
              onStarted={handleStarted}
              defaultRecipient={user?.email ?? null}
            />
          </section>

          <Box>
            <BoxHeader>
              <h2 className="text-sm font-semibold">Task history</h2>
              <span
                className="flex items-center gap-1.5 text-xs text-muted"
                aria-live="polite"
              >
                {anyActive ? (
                  <>
                    <Spinner className="h-3 w-3" />
                    Refreshing every 2 seconds…
                  </>
                ) : (
                  `Latest ${formatNumber(data.items.length)} task${
                    data.items.length === 1 ? '' : 's'
                  }`
                )}
              </span>
            </BoxHeader>
            <TaskHistory tasks={data.items} />
          </Box>
        </>
      ) : null}
    </div>
  )
}
