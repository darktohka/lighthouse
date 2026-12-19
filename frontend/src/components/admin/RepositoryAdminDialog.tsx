import { AlertIcon, RepoIcon, TagIcon } from '@primer/octicons-react'
import { useState } from 'react'

import { isApiError } from '../../api/client'
import { admin } from '../../api/endpoints'
import type { AdminRepositoryDetail } from '../../api/schemas'
import {
  formatBytes,
  formatDateTime,
  formatNumber,
  formatRelativeTime,
  shortDigest,
} from '../../lib/format'
import { useAsync } from '../../lib/useAsync'
import { SwitchField, TextArea } from '../FormFields'
import { IndeterminateCheckbox } from '../IndeterminateCheckbox'
import { Box, BoxBody, BoxHeader } from '../primitives/Box'
import { Button } from '../primitives/Button'
import { CounterLabel } from '../primitives/CounterLabel'
import { Dialog } from '../primitives/Dialog'
import { Flash } from '../primitives/Flash'
import {
  EmptyState,
  ErrorState,
  LoadingState,
} from '../primitives/StateViews'
import { Table, type TableColumn } from '../primitives/Table'
import { TextInput } from '../primitives/TextInput'
import { VisibilityLabel } from '../VisibilityLabel'

export type RepositoryAdminDialogProps = {
  id: number
  onClose: () => void
  /** Called after mutations that leave the repository in place. */
  onChanged: () => void
  /** Called after a successful deletion with the message for the list page. */
  onDeleted: (message: string) => void
}

function actionMessage(error: unknown, fallback: string): string {
  return isApiError(error) ? error.message : fallback
}

/** Administrator settings, tag cleanup and deletion for one repository. */
export function RepositoryAdminDialog({
  id,
  onClose,
  onChanged,
  onDeleted,
}: RepositoryAdminDialogProps) {
  const state = useAsync(
    (signal) => admin.repositories.get(id, { signal }),
    `admin-repository:${id}`,
  )

  if (state.data) {
    return (
      <RepositoryAdminDialogFrame
        detail={state.data}
        onReload={state.reload}
        onClose={onClose}
        onChanged={onChanged}
        onDeleted={onDeleted}
      />
    )
  }

  return (
    <Dialog
      open
      title="Repository"
      description="Loading repository administration…"
      onClose={onClose}
      footer={<Button onClick={onClose}>Close</Button>}
    >
      {state.loading ? <LoadingState label="Loading repository…" /> : null}
      {state.error ? (
        <ErrorState error={state.error} onRetry={state.reload} />
      ) : null}
    </Dialog>
  )
}

type FrameProps = {
  detail: AdminRepositoryDetail
  onReload: () => void
  onClose: () => void
  onChanged: () => void
  onDeleted: (message: string) => void
}

function RepositoryAdminDialogFrame({
  detail,
  onReload,
  onClose,
  onChanged,
  onDeleted,
}: FrameProps) {
  const repository = detail.repository
  const tags = detail.tags

  const [description, setDescription] = useState(repository.description ?? '')
  const [isPublic, setIsPublic] = useState(repository.is_public)
  const [isHidden, setIsHidden] = useState(repository.is_hidden)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [tagConfirm, setTagConfirm] = useState('')
  const [confirmName, setConfirmName] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const clearFeedback = () => {
    setActionError(null)
    setNotice(null)
  }

  const selectedTags = tags.filter((tag) => selected.has(tag.name))
  const selectedSize = selectedTags.reduce((sum, tag) => sum + tag.size, 0)
  const allSelected = tags.length > 0 && selectedTags.length === tags.length
  const someSelected = selectedTags.length > 0 && !allSelected

  const toggleTag = (name: string) => {
    setSelected((previous) => {
      const next = new Set(previous)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
    setTagConfirm('')
  }

  const toggleAll = () => {
    setSelected(
      allSelected ? new Set() : new Set(tags.map((tag) => tag.name)),
    )
    setTagConfirm('')
  }

  const save = () => {
    clearFeedback()
    setBusy('save')
    const nextDescription = description.trim()
    void admin.repositories
      .update(repository.id, {
        description: nextDescription.length > 0 ? nextDescription : null,
        is_public: isPublic,
        is_hidden: isHidden,
      })
      .then(
        () => {
          setBusy(null)
          setNotice('Repository settings saved.')
          onReload()
          onChanged()
        },
        (error: unknown) => {
          setBusy(null)
          setActionError(
            actionMessage(error, 'The repository settings could not be saved.'),
          )
        },
      )
  }

  const deleteSelectedTags = () => {
    if (tagConfirm.trim() !== repository.name || selectedTags.length === 0) {
      return
    }
    const names = selectedTags.map((tag) => tag.name)
    const count = names.length
    clearFeedback()
    setBusy('tags')
    void admin.repositories.deleteTags(repository.id, names, repository.name).then(
      () => {
        setBusy(null)
        setSelected(new Set())
        setTagConfirm('')
        setNotice(
          `Deleted ${formatNumber(count)} tag${count === 1 ? '' : 's'}.`,
        )
        onReload()
        onChanged()
      },
      (error: unknown) => {
        setBusy(null)
        setActionError(
          actionMessage(error, 'The selected tags could not be deleted.'),
        )
      },
    )
  }

  const deleteRepository = () => {
    if (confirmName.trim() !== repository.name) return
    clearFeedback()
    setBusy('delete')
    void admin.repositories.remove(repository.id, repository.name).then(
      () => {
        setBusy(null)
        onDeleted(`Deleted repository ${repository.path}.`)
      },
      (error: unknown) => {
        setBusy(null)
        setActionError(
          actionMessage(error, 'The repository could not be deleted.'),
        )
      },
    )
  }

  const closeDialog = busy === null ? onClose : () => undefined
  const canDeleteTags =
    busy === null &&
    selectedTags.length > 0 &&
    tagConfirm.trim() === repository.name
  const canDeleteRepository =
    busy === null && confirmName.trim() === repository.name

  const tagColumns: TableColumn<AdminRepositoryDetail['tags'][number]>[] = [
    {
      key: 'select',
      header: (
        <IndeterminateCheckbox
          checked={allSelected}
          indeterminate={someSelected}
          onChange={toggleAll}
          aria-label="Select all tags"
        />
      ),
      render: (tag) => (
        <input
          type="checkbox"
          className="h-3.5 w-3.5 cursor-pointer align-middle"
          checked={selected.has(tag.name)}
          onChange={() => toggleTag(tag.name)}
          aria-label={`Select tag ${tag.name}`}
        />
      ),
    },
    {
      key: 'tag',
      header: 'Tag',
      render: (tag) => <span className="font-mono">{tag.name}</span>,
    },
    {
      key: 'digest',
      header: 'Digest',
      render: (tag) => (
        <span className="font-mono text-xs text-muted" title={tag.digest}>
          {shortDigest(tag.digest)}
        </span>
      ),
    },
    {
      key: 'size',
      header: 'Size',
      align: 'right',
      render: (tag) => formatBytes(tag.size),
    },
    {
      key: 'updated',
      header: 'Updated',
      align: 'right',
      render: (tag) => (
        <span title={formatDateTime(tag.updated_at)}>
          {formatRelativeTime(tag.updated_at)}
        </span>
      ),
    },
  ]

  return (
    <Dialog
      open
      title={<span className="font-mono">{repository.name}</span>}
      description={
        <span className="font-mono">{repository.path}</span>
      }
      onClose={closeDialog}
      footer={
        <Button onClick={onClose} disabled={busy !== null}>
          Close
        </Button>
      }
    >
      {actionError ? (
        <div className="sticky top-0 z-10 -mx-4 -mt-3 mb-3 border-b border-border bg-canvas-overlay px-4 py-2">
          <Flash variant="danger" onDismiss={() => setActionError(null)}>
            {actionError}
          </Flash>
        </div>
      ) : null}
      {notice ? (
        <div className="sticky top-0 z-10 -mx-4 -mt-3 mb-3 border-b border-border bg-canvas-overlay px-4 py-2">
          <Flash variant="success" onDismiss={() => setNotice(null)}>
            {notice}
          </Flash>
        </div>
      ) : null}

      <div className="space-y-4">
        <Box>
          <BoxHeader>
            <span className="flex items-center gap-2 text-sm font-medium">
              <RepoIcon size={16} aria-hidden="true" />
              Repository
            </span>
            <VisibilityLabel
              isPublic={repository.is_public}
              isHidden={repository.is_hidden}
            />
          </BoxHeader>
          <BoxBody className="space-y-4">
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div className="sm:col-span-2">
                <dt className="text-xs text-muted">Path</dt>
                <dd className="mt-0.5 break-all font-mono">{repository.path}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Namespace</dt>
                <dd className="mt-0.5">{repository.namespace}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Created by</dt>
                <dd className="mt-0.5">
                  {repository.created_by ? (
                    <>@{repository.created_by.username}</>
                  ) : (
                    <span className="text-muted">Unknown</span>
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Tags</dt>
                <dd className="mt-0.5">
                  {formatNumber(repository.tag_count)}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Total size</dt>
                <dd className="mt-0.5">{formatBytes(repository.size)}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Pulls</dt>
                <dd className="mt-0.5">
                  {formatNumber(repository.pull_count)}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Manifests</dt>
                <dd className="mt-0.5">
                  {formatNumber(repository.manifest_count)}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Created</dt>
                <dd className="mt-0.5">
                  {formatDateTime(repository.created_at)}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Updated</dt>
                <dd className="mt-0.5">
                  {formatDateTime(repository.updated_at)}
                </dd>
              </div>
            </dl>

            <div className="space-y-3 border-t border-border pt-4">
              <TextArea
                label="Description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                hint="Shown on the repository page and in Explore."
              />
              <SwitchField
                label="Public repository"
                hint="Public repositories are readable without authentication."
                checked={isPublic}
                onCheckedChange={setIsPublic}
              />
              <SwitchField
                label="Hidden repository"
                hint="Hidden means unlisted, not private. Hidden repositories are excluded from Explore and namespace browsing, and their page requires authentication; anyone with access can still pull them."
                checked={isHidden}
                onCheckedChange={setIsHidden}
              />
              <Button
                variant="primary"
                disabled={busy !== null}
                onClick={save}
              >
                {busy === 'save' ? 'Saving…' : 'Save changes'}
              </Button>
            </div>
          </BoxBody>
        </Box>

        <Box>
          <BoxHeader>
            <span className="flex items-center gap-2 text-sm font-medium">
              <TagIcon size={16} aria-hidden="true" />
              Tags
              <CounterLabel>{formatNumber(repository.tag_count)}</CounterLabel>
            </span>
            <span className="text-xs text-muted">
              {formatBytes(repository.size)} total
            </span>
          </BoxHeader>

          {selectedTags.length > 0 ? (
            <div className="space-y-3 border-b border-border bg-canvas-subtle px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>
                  {formatNumber(selectedTags.length)} tag
                  {selectedTags.length === 1 ? '' : 's'} selected ·{' '}
                  {formatBytes(selectedSize)}
                </span>
                <button
                  type="button"
                  className="text-xs text-accent hover:underline"
                  onClick={() => {
                    setSelected(new Set())
                    setTagConfirm('')
                  }}
                >
                  Clear selection
                </button>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <div className="w-full sm:w-72">
                  <TextInput
                    label={`Type ${repository.name} to delete the selected tags`}
                    value={tagConfirm}
                    onChange={(event) => setTagConfirm(event.target.value)}
                    placeholder={repository.name}
                    autoComplete="off"
                  />
                </div>
                <Button
                  variant="danger"
                  disabled={!canDeleteTags}
                  onClick={deleteSelectedTags}
                >
                  {busy === 'tags'
                    ? 'Deleting…'
                    : `Delete ${formatNumber(selectedTags.length)} tag${
                        selectedTags.length === 1 ? '' : 's'
                      }`}
                </Button>
              </div>
              <p className="text-xs text-muted">
                Deleting tags removes manifests that no other tag references;
                garbage collection (GC) then reclaims unreferenced blobs.
              </p>
            </div>
          ) : null}

          <BoxBody>
            {tags.length === 0 ? (
              <EmptyState
                title="No tags"
                description="This repository has no tags yet."
                icon={<TagIcon size={24} aria-hidden="true" />}
                className="py-8"
              />
            ) : (
              <Table
                columns={tagColumns}
                rows={tags}
                rowKey={(tag) => tag.name}
                caption={`Tags in ${repository.path}`}
              />
            )}
          </BoxBody>
        </Box>

        <Box className="border-danger">
          <BoxHeader className="border-danger bg-danger-subtle">
            <span className="flex items-center gap-2 text-sm font-medium text-danger">
              <AlertIcon size={16} aria-hidden="true" />
              Danger zone
            </span>
          </BoxHeader>
          <BoxBody className="space-y-3">
            <p className="text-sm">
              Deleting{' '}
              <span className="font-mono font-medium">{repository.path}</span>{' '}
              removes its {formatNumber(repository.tag_count)} tag
              {repository.tag_count === 1 ? '' : 's'} and manifests. Garbage
              collection (GC) then reclaims blobs that no other repository
              references. This cannot be undone.
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <div className="w-full sm:w-64">
                <TextInput
                  label={`Type ${repository.name} to confirm`}
                  value={confirmName}
                  onChange={(event) => setConfirmName(event.target.value)}
                  placeholder={repository.name}
                  autoComplete="off"
                />
              </div>
              <Button
                variant="danger"
                disabled={!canDeleteRepository}
                onClick={deleteRepository}
              >
                {busy === 'delete' ? 'Deleting…' : 'Delete repository'}
              </Button>
            </div>
          </BoxBody>
        </Box>
      </div>
    </Dialog>
  )
}
