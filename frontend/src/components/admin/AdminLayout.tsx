import {
  ChecklistIcon,
  GearIcon,
  GraphIcon,
  KeyIcon,
  OrganizationIcon,
  PeopleIcon,
  RepoIcon,
  ServerIcon,
} from '@primer/octicons-react'
import type { ReactNode } from 'react'
import { NavLink, Outlet } from 'react-router-dom'

import { cx } from '../../lib/cx'

type AdminLink = {
  to: string
  label: string
  icon: ReactNode
  end?: boolean
}

const LINKS: readonly AdminLink[] = [
  { to: '/admin', label: 'Overview', icon: <GraphIcon size={16} />, end: true },
  { to: '/admin/users', label: 'Users', icon: <PeopleIcon size={16} /> },
  {
    to: '/admin/namespaces',
    label: 'Namespaces',
    icon: <OrganizationIcon size={16} />,
  },
  {
    to: '/admin/repositories',
    label: 'Repositories',
    icon: <RepoIcon size={16} />,
  },
  {
    to: '/admin/credentials',
    label: 'Credentials',
    icon: <KeyIcon size={16} />,
  },
  {
    to: '/admin/maintenance',
    label: 'Maintenance',
    icon: <ServerIcon size={16} />,
  },
  {
    to: '/admin/audit',
    label: 'Audit',
    icon: <ChecklistIcon size={16} />,
  },
  { to: '/admin/system', label: 'System', icon: <GearIcon size={16} /> },
]

function linkClass({ isActive }: { isActive: boolean }): string {
  return cx(
    'flex shrink-0 items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium',
    isActive
      ? 'bg-neutral-subtle text-foreground'
      : 'text-muted hover:bg-neutral-subtle hover:text-foreground',
  )
}

/** Two-column administration shell: section nav plus the route outlet. */
export function AdminLayout() {
  return (
    <div className="lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-6">
      <nav aria-label="Administration" className="mb-4 lg:mb-0">
        <p className="mb-2 hidden px-3 text-xs font-semibold uppercase tracking-wide text-muted lg:block">
          Administration
        </p>
        <div className="flex gap-1 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible">
          {LINKS.map((link) => (
            <NavLink
              key={link.to}
              to={link.to}
              end={link.end}
              className={linkClass}
            >
              {link.icon}
              <span>{link.label}</span>
            </NavLink>
          ))}
        </div>
      </nav>
      <div className="min-w-0">
        <Outlet />
      </div>
    </div>
  )
}
