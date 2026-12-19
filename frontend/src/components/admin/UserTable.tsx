import { Link } from 'react-router-dom'

import type { AdminUserListItem } from '../../api/schemas'
import { formatDateTime, formatNumber, formatRelativeTime } from '../../lib/format'
import { LibravatarAvatar } from '../LibravatarAvatar'
import { Table, type TableColumn } from '../primitives/Table'
import { AccountBadges } from './AdminBits'

export type UserTableProps = {
  users: readonly AdminUserListItem[]
  caption?: string
}

function displayName(user: AdminUserListItem): string {
  return [user.first_name, user.last_name].filter(Boolean).join(' ')
}

/** Admin user directory table with state badges and a per-row detail link. */
export function UserTable({ users, caption = 'Users' }: UserTableProps) {
  const columns: TableColumn<AdminUserListItem>[] = [
    {
      key: 'user',
      header: 'User',
      render: (user) => {
        const name = displayName(user)
        return (
          <div className="flex min-w-0 items-center gap-2">
            <LibravatarAvatar
              hash={user.avatar_hash}
              name={user.username}
              size={32}
            />
            <div className="min-w-0">
              <Link
                to={`/admin/users/${user.id}`}
                className="font-medium text-accent hover:underline"
              >
                @{user.username}
              </Link>
              {name ? (
                <p className="truncate text-xs text-muted">{name}</p>
              ) : null}
            </div>
          </div>
        )
      },
    },
    {
      key: 'email',
      header: 'E-mail',
      render: (user) => (
        <div className="min-w-44 space-y-1">
          <p className="break-all">{user.email}</p>
          <AccountBadges
            isAdmin={user.is_admin}
            disabled={user.disabled}
            verified={user.email_verified}
            hasPassword={user.has_password}
            twoFactor={user.two_factor_enabled}
          />
        </div>
      ),
    },
    {
      key: 'last_login',
      header: 'Last sign-in',
      render: (user) =>
        user.last_login_at ? (
          <span
            className="whitespace-nowrap"
            title={formatDateTime(user.last_login_at)}
          >
            {formatRelativeTime(user.last_login_at)}
          </span>
        ) : (
          <span className="whitespace-nowrap text-muted">Never</span>
        ),
    },
    {
      key: 'repositories',
      header: 'Repositories',
      align: 'right',
      render: (user) => formatNumber(user.repository_count),
    },
    {
      key: 'created',
      header: 'Created',
      render: (user) => (
        <span className="whitespace-nowrap">
          {formatDateTime(user.created_at)}
        </span>
      ),
    },
    {
      key: 'manage',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      render: (user) => (
        <Link
          to={`/admin/users/${user.id}`}
          aria-label={`Manage @${user.username}`}
          className="whitespace-nowrap text-xs text-accent hover:underline"
        >
          Manage
        </Link>
      ),
    },
  ]

  return (
    <Table columns={columns} rows={users} rowKey={(user) => user.id} caption={caption} />
  )
}
