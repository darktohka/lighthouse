import {
  AlertIcon,
  OrganizationIcon,
  PeopleIcon,
  PersonAddIcon,
  RepoIcon,
} from '@primer/octicons-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'

import { isApiError } from '../../api/client'
import { admin } from '../../api/endpoints'
import type {
  AdminNamespaceDetail,
  NamespaceMemberRole,
} from '../../api/schemas'
import {
  formatBytes,
  formatDateTime,
  formatNumber,
  formatRelativeTime,
} from '../../lib/format'
import { useAsync } from '../../lib/useAsync'
import { ConfirmAction } from '../ConfirmAction'
import { SelectField, SwitchField, TextArea } from '../FormFields'
import { LibravatarAvatar } from '../LibravatarAvatar'
import { Box, BoxBody, BoxHeader } from '../primitives/Box'
import { Button } from '../primitives/Button'
import { CounterLabel } from '../primitives/CounterLabel'
import { Dialog } from '../primitives/Dialog'
import { Flash } from '../primitives/Flash'
import { Label } from '../primitives/Label'
import {
  EmptyState,
  ErrorState,
  LoadingState,
} from '../primitives/StateViews'
import { Table, type TableColumn } from '../primitives/Table'
import { TextInput } from '../primitives/TextInput'
import { VisibilityLabel } from '../VisibilityLabel'

export type NamespaceAdminDialogProps = {
  id: number
  onClose: () => void
  /** Called after mutations that leave the namespace in place. */
  onChanged: () => void
  /** Called after a successful deletion with the message for the list page. */
  onDeleted: (message: string) => void
}

function actionMessage(error: unknown, fallback: string): string {
  return isApiError(error) ? error.message : fallback
}

function kindLabel(kind: AdminNamespaceDetail['namespace']['kind']): string {
  return kind === 'workspace' ? 'Workspace' : 'Personal'
}

/** Administrator detail, member and ownership management for one namespace. */
export function NamespaceAdminDialog({
  id,
  onClose,
  onChanged,
  onDeleted,
}: NamespaceAdminDialogProps) {
  const state = useAsync(
    (signal) => admin.namespaces.get(id, { signal }),
    `admin-namespace:${id}`,
  )

  if (state.data) {
    return (
      <NamespaceAdminDialogFrame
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
      title="Namespace"
      description="Loading namespace administration…"
      onClose={onClose}
      footer={<Button onClick={onClose}>Close</Button>}
    >
      {state.loading ? <LoadingState label="Loading namespace…" /> : null}
      {state.error ? (
        <ErrorState error={state.error} onRetry={state.reload} />
      ) : null}
    </Dialog>
  )
}

type FrameProps = {
  detail: AdminNamespaceDetail
  onReload: () => void
  onClose: () => void
  onChanged: () => void
  onDeleted: (message: string) => void
}

function NamespaceAdminDialogFrame({
  detail,
  onReload,
  onClose,
  onChanged,
  onDeleted,
}: FrameProps) {
  const namespace = detail.namespace
  const owner = namespace.owner
  const isWorkspace = namespace.kind === 'workspace'

  const [description, setDescription] = useState(namespace.description ?? '')
  const [isPublic, setIsPublic] = useState(namespace.is_public)
  const [memberName, setMemberName] = useState('')
  const [memberRole, setMemberRole] = useState<NamespaceMemberRole>('member')
  const [transferName, setTransferName] = useState('')
  const [confirmName, setConfirmName] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const clearFeedback = () => {
    setActionError(null)
    setNotice(null)
  }

  const save = () => {
    clearFeedback()
    setBusy('save')
    const nextDescription = description.trim()
    void admin.namespaces
      .update(namespace.id, {
        description: nextDescription.length > 0 ? nextDescription : null,
        is_public: isPublic,
      })
      .then(
        () => {
          setBusy(null)
          setNotice('Namespace settings saved.')
          onReload()
          onChanged()
        },
        (error: unknown) => {
          setBusy(null)
          setActionError(
            actionMessage(error, 'The namespace settings could not be saved.'),
          )
        },
      )
  }

  const addMember = () => {
    clearFeedback()
    const username = memberName.trim().replace(/^@/, '')
    if (username.length === 0) {
      setActionError('Enter the username of the person you want to add.')
      return
    }
    setBusy('member-add')
    void admin.namespaces.addMember(namespace.id, username, memberRole).then(
      () => {
        setBusy(null)
        setMemberName('')
        setNotice(`Added @${username} to the namespace.`)
        onReload()
        onChanged()
      },
      (error: unknown) => {
        setBusy(null)
        setActionError(
          actionMessage(error, 'The member could not be added.'),
        )
      },
    )
  }

  const removeMember = (userId: number, username: string) => {
    clearFeedback()
    setBusy(`member-${userId}`)
    void admin.namespaces.removeMember(namespace.id, userId).then(
      () => {
        setBusy(null)
        setNotice(`Removed @${username} from the namespace.`)
        onReload()
        onChanged()
      },
      (error: unknown) => {
        setBusy(null)
        setActionError(
          actionMessage(error, 'The member could not be removed.'),
        )
      },
    )
  }

  const transfer = () => {
    clearFeedback()
    const username = transferName.trim().replace(/^@/, '')
    if (username.length === 0) {
      setActionError('Enter the username of the new owner.')
      return
    }
    setBusy('transfer')
    void admin.namespaces.transfer(namespace.id, username).then(
      () => {
        setBusy(null)
        setTransferName('')
        setNotice(`Ownership transferred to @${username}.`)
        onReload()
        onChanged()
      },
      (error: unknown) => {
        setBusy(null)
        setActionError(
          actionMessage(error, 'Ownership could not be transferred.'),
        )
      },
    )
  }

  const remove = () => {
    if (confirmName.trim() !== namespace.name) return
    clearFeedback()
    setBusy('delete')
    void admin.namespaces.remove(namespace.id, namespace.name).then(
      () => {
        setBusy(null)
        onDeleted(`Deleted namespace ${namespace.name}.`)
      },
      (error: unknown) => {
        setBusy(null)
        setActionError(
          actionMessage(error, 'The namespace could not be deleted.'),
        )
      },
    )
  }

  const closeDialog = busy === null ? onClose : () => undefined
  const addDisabled = busy !== null
  const canTransfer = busy === null && transferName.trim().length > 0
  const canDelete =
    busy === null && confirmName.trim() === namespace.name

  const memberColumns: TableColumn<AdminNamespaceDetail['members'][number]>[] =
    [
      {
        key: 'user',
        header: 'Member',
        render: (member) => (
          <span className="flex min-w-0 items-center gap-2">
            <LibravatarAvatar
              hash={member.user.avatar_hash}
              name={member.user.username}
              size={18}
            />
            <span className="truncate font-medium">
              @{member.user.username}
            </span>
            {owner?.id === member.user.id ? (
              <Label variant="accent">Owner</Label>
            ) : null}
          </span>
        ),
      },
      {
        key: 'role',
        header: 'Role',
        render: (member) => (
          <Label variant={member.role === 'admin' ? 'accent' : 'muted'}>
            {member.role}
          </Label>
        ),
      },
      {
        key: 'created',
        header: 'Added',
        render: (member) => (
          <span title={formatDateTime(member.created_at)}>
            {formatRelativeTime(member.created_at)}
          </span>
        ),
      },
      {
        key: 'actions',
        header: <span className="sr-only">Actions</span>,
        align: 'right',
        render: (member) =>
          owner?.id === member.user.id ? (
            <span className="text-xs text-muted">Owner</span>
          ) : (
            <ConfirmAction
              label="Remove"
              confirmLabel="Remove member"
              resourceName={member.user.username}
              pending={busy === `member-${member.user.id}`}
              disabled={busy !== null}
              onConfirm={() =>
                removeMember(member.user.id, member.user.username)
              }
            />
          ),
      },
    ]

  const repositoryColumns: TableColumn<
    AdminNamespaceDetail['repositories'][number]
  >[] = [
    {
      key: 'name',
      header: 'Repository',
      render: (repository) => (
        <Link
          to={`/admin/repositories?q=${encodeURIComponent(repository.name)}`}
          className="font-mono text-accent hover:underline"
        >
          {repository.name}
        </Link>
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
      header: 'Size',
      align: 'right',
      render: (repository) => formatBytes(repository.size),
    },
    {
      key: 'updated',
      header: 'Updated',
      align: 'right',
      render: (repository) => (
        <span title={formatDateTime(repository.updated_at)}>
          {formatRelativeTime(repository.updated_at)}
        </span>
      ),
    },
  ]

  return (
    <Dialog
      open
      title={<span className="font-mono">{namespace.name}</span>}
      description={`${kindLabel(namespace.kind)} namespace administration`}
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
              <OrganizationIcon size={16} aria-hidden="true" />
              Overview
            </span>
            <Label variant="muted">#{namespace.id}</Label>
          </BoxHeader>
          <BoxBody className="space-y-4">
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs text-muted">Kind</dt>
                <dd className="mt-0.5">
                  <Label variant={isWorkspace ? 'accent' : 'muted'}>
                    {kindLabel(namespace.kind)}
                  </Label>
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Owner</dt>
                <dd className="mt-0.5 flex min-w-0 items-center gap-1.5">
                  {owner ? (
                    <>
                      <LibravatarAvatar
                        hash={owner.avatar_hash}
                        name={owner.username}
                        size={16}
                      />
                      <span className="truncate">@{owner.username}</span>
                    </>
                  ) : (
                    <span className="text-muted">No owner</span>
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Visibility</dt>
                <dd className="mt-0.5">
                  <VisibilityLabel isPublic={namespace.is_public} />
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Created</dt>
                <dd className="mt-0.5">{formatDateTime(namespace.created_at)}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Repositories</dt>
                <dd className="mt-0.5">
                  {formatNumber(namespace.repository_count)}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Members</dt>
                <dd className="mt-0.5">{formatNumber(namespace.member_count)}</dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-xs text-muted">Last updated</dt>
                <dd className="mt-0.5">{formatDateTime(namespace.updated_at)}</dd>
              </div>
            </dl>

            <div className="space-y-3 border-t border-border pt-4">
              <TextArea
                label="Description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                hint="Shown on the namespace page and in Explore."
              />
              <SwitchField
                label="Public namespace"
                hint="Public namespaces list their repositories in Explore."
                checked={isPublic}
                onCheckedChange={setIsPublic}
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
              <PeopleIcon size={16} aria-hidden="true" />
              Members
              <CounterLabel>
                {formatNumber(namespace.member_count)}
              </CounterLabel>
            </span>
          </BoxHeader>
          <BoxBody className="space-y-3">
            <form
              className="grid gap-3 rounded-md border border-border bg-canvas-subtle p-3 sm:grid-cols-[minmax(0,1fr)_10rem_auto] sm:items-end"
              onSubmit={(event) => {
                event.preventDefault()
                addMember()
              }}
            >
              <TextInput
                label="Add member"
                value={memberName}
                onChange={(event) => setMemberName(event.target.value)}
                placeholder="username"
                hint="Username, without the @."
                autoComplete="off"
              />
              <SelectField
                label="Role"
                value={memberRole}
                onChange={(event) =>
                  setMemberRole(
                    event.target.value === 'admin' ? 'admin' : 'member',
                  )
                }
                options={[
                  { value: 'member', label: 'Member' },
                  { value: 'admin', label: 'Admin' },
                ]}
              />
              <Button
                type="submit"
                variant="primary"
                disabled={addDisabled}
                leadingIcon={<PersonAddIcon size={14} aria-hidden="true" />}
              >
                {busy === 'member-add' ? 'Adding…' : 'Add member'}
              </Button>
            </form>

            {detail.members.length === 0 ? (
              <EmptyState
                title="No members"
                description="The owner is implicit; add teammates to give them access."
                icon={<PeopleIcon size={24} aria-hidden="true" />}
                className="py-8"
              />
            ) : (
              <Table
                columns={memberColumns}
                rows={detail.members}
                rowKey={(member) => member.user.id}
                caption={`Members of ${namespace.name}`}
              />
            )}
          </BoxBody>
        </Box>

        <Box>
          <BoxHeader>
            <span className="flex items-center gap-2 text-sm font-medium">
              <RepoIcon size={16} aria-hidden="true" />
              Repositories
              <CounterLabel>
                {formatNumber(namespace.repository_count)}
              </CounterLabel>
            </span>
          </BoxHeader>
          <BoxBody>
            {detail.repositories.length === 0 ? (
              <EmptyState
                title="No repositories"
                description="Repositories pushed to this namespace will appear here."
                icon={<RepoIcon size={24} aria-hidden="true" />}
                className="py-8"
              />
            ) : (
              <Table
                columns={repositoryColumns}
                rows={detail.repositories}
                rowKey={(repository) => repository.id}
                caption={`Repositories in ${namespace.name}`}
              />
            )}
          </BoxBody>
        </Box>

        {isWorkspace ? (
          <>
            <Box>
              <BoxHeader>
                <span className="text-sm font-medium">Transfer ownership</span>
              </BoxHeader>
              <BoxBody className="space-y-3">
                <p className="text-sm text-muted">
                  Transfer this workspace to another account. The new owner
                  must not be suspended.
                </p>
                <p className="text-xs text-muted">
                  {owner ? (
                    <>
                      <span className="font-medium">@{owner.username}</span>{' '}
                      loses ownership immediately. Repositories, tags and
                      members stay in place.
                    </>
                  ) : (
                    'This workspace currently has no owner.'
                  )}
                </p>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="w-full sm:w-64">
                    <TextInput
                      label="New owner username"
                      value={transferName}
                      onChange={(event) => setTransferName(event.target.value)}
                      placeholder="username"
                      hint="Username, without the @."
                      autoComplete="off"
                    />
                  </div>
                  <ConfirmAction
                    key={owner?.id ?? 'no-owner'}
                    label="Transfer ownership"
                    confirmLabel="Confirm transfer"
                    resourceName={namespace.name}
                    pending={busy === 'transfer'}
                    disabled={!canTransfer}
                    size="md"
                    onConfirm={transfer}
                  />
                </div>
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
                  <span className="font-mono font-medium">{namespace.name}</span>{' '}
                  removes{' '}
                  {namespace.repository_count > 0
                    ? `${formatNumber(namespace.repository_count)} repositories, their tags and manifests, `
                    : 'its repositories, tags and manifests, '}
                  every member and grant. Garbage collection (GC) then reclaims
                  blobs that no other repository references. This cannot be
                  undone.
                </p>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="w-full sm:w-64">
                    <TextInput
                      label={`Type ${namespace.name} to confirm`}
                      value={confirmName}
                      onChange={(event) => setConfirmName(event.target.value)}
                      placeholder={namespace.name}
                      autoComplete="off"
                    />
                  </div>
                  <Button
                    variant="danger"
                    disabled={!canDelete}
                    onClick={remove}
                  >
                    {busy === 'delete' ? 'Deleting…' : 'Delete namespace'}
                  </Button>
                </div>
              </BoxBody>
            </Box>
          </>
        ) : (
          <Box>
            <BoxHeader>
              <span className="text-sm font-medium">Deletion</span>
            </BoxHeader>
            <BoxBody>
              <p className="text-sm text-muted">
                Personal namespaces belong to a user account and are deleted
                together with that user. They cannot be deleted from the
                namespace panel.
              </p>
            </BoxBody>
          </Box>
        )}
      </div>
    </Dialog>
  )
}
