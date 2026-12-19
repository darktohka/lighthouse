import {
  CheckCircleIcon,
  ClockIcon,
  KeyIcon,
  ShieldCheckIcon,
  ShieldLockIcon,
  XCircleIcon,
} from '@primer/octicons-react'

import { Label } from '../primitives/Label'
import { Spinner } from '../primitives/StateViews'

/** Status pill for a maintenance task. */
export function TaskStatusLabel({ status }: { status: string }) {
  switch (status) {
    case 'running':
      return (
        <Label variant="accent">
          <Spinner className="h-3 w-3" />
          Running
        </Label>
      )
    case 'queued':
      return (
        <Label variant="attention">
          <ClockIcon size={12} aria-hidden="true" />
          Queued
        </Label>
      )
    case 'succeeded':
      return (
        <Label variant="success">
          <CheckCircleIcon size={12} aria-hidden="true" />
          Succeeded
        </Label>
      )
    case 'failed':
      return (
        <Label variant="danger">
          <XCircleIcon size={12} aria-hidden="true" />
          Failed
        </Label>
      )
    default:
      return <Label variant="muted">{status}</Label>
  }
}

export type AccountBadgeProps = {
  isAdmin?: boolean
  disabled?: boolean
  verified?: boolean
  hasPassword?: boolean
  twoFactor?: boolean
}

/** Compact set of account state badges used in tables and headers. */
export function AccountBadges({
  isAdmin = false,
  disabled = false,
  verified = true,
  hasPassword = true,
  twoFactor = false,
}: AccountBadgeProps) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {isAdmin ? (
        <Label variant="accent" title="Global administrator">
          <ShieldCheckIcon size={12} aria-hidden="true" />
          Admin
        </Label>
      ) : null}
      {disabled ? (
        <Label variant="danger" title="Suspended account">
          <ShieldLockIcon size={12} aria-hidden="true" />
          Suspended
        </Label>
      ) : null}
      {!disabled && !verified ? (
        <Label variant="attention" title="E-mail not verified">
          Unverified
        </Label>
      ) : null}
      {!hasPassword ? (
        <Label variant="muted" title="OpenID Connect only">
          SSO
        </Label>
      ) : null}
      {twoFactor ? (
        <Label variant="success" title="TOTP enabled">
          <KeyIcon size={12} aria-hidden="true" />
          2FA
        </Label>
      ) : null}
    </span>
  )
}
