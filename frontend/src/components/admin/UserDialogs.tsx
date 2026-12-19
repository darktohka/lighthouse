import { useId, useState, type FormEvent } from 'react'

import { isApiError } from '../../api/client'
import { admin } from '../../api/endpoints'
import type {
  AdminCreateUser,
  AdminPasswordResetResult,
  AdminUpdateUser,
  AdminUser,
} from '../../api/schemas'
import { cx } from '../../lib/cx'
import { formatDateTime, formatNumber } from '../../lib/format'
import { SelectField, SwitchField, TextArea } from '../FormFields'
import { OneTimeToken } from '../OneTimeToken'
import { Button } from '../primitives/Button'
import { Dialog } from '../primitives/Dialog'
import { Flash } from '../primitives/Flash'
import { TextInput } from '../primitives/TextInput'

function errorMessage(error: unknown, fallback: string): string {
  return isApiError(error) ? error.message : fallback
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export type CreateUserDialogProps = {
  onClose: () => void
  /** Called after a successful create; the parent closes the dialog. */
  onCreated: (message: string) => void
}

export function CreateUserDialog({ onClose, onCreated }: CreateUserDialogProps) {
  const formId = useId()
  const [username, setUsername] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [emailVerified, setEmailVerified] = useState(true)
  const [isAdmin, setIsAdmin] = useState(false)
  const [usernameError, setUsernameError] = useState<string | null>(null)
  const [emailError, setEmailError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(null)
    setUsernameError(null)
    setEmailError(null)

    const usernameValue = username.trim()
    const emailValue = email.trim()
    if (usernameValue.length === 0) {
      setUsernameError('Enter a username.')
      return
    }
    if (emailValue.length === 0) {
      setEmailError('Enter an e-mail address.')
      return
    }

    const body: AdminCreateUser = {
      username: usernameValue,
      email: emailValue,
      email_verified: emailVerified,
      is_admin: isAdmin,
      ...(password.trim().length > 0 ? { password } : {}),
      ...(firstName.trim() ? { first_name: firstName.trim() } : {}),
      ...(lastName.trim() ? { last_name: lastName.trim() } : {}),
    }

    setSubmitting(true)
    void admin.users.create(body).then(
      (response) => {
        setSubmitting(false)
        const suffix =
          password.trim().length > 0
            ? ''
            : ' The account is SSO-only until a password is set.'
        onCreated(`Created @${response.user.username}.${suffix}`)
      },
      (failure: unknown) => {
        setSubmitting(false)
        setError(errorMessage(failure, 'The user could not be created.'))
      },
    )
  }

  return (
    <Dialog
      open
      title="Create user"
      description="Provision an account directly from the administration panel."
      onClose={submitting ? () => undefined : onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            disabled={submitting}
          >
            {submitting ? 'Creating…' : 'Create user'}
          </Button>
        </>
      }
    >
      <form id={formId} className="space-y-4" onSubmit={submit} noValidate>
        {error ? (
          <Flash variant="danger" onDismiss={() => setError(null)}>
            {error}
          </Flash>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <TextInput
            label="Username"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            error={usernameError}
            required
            autoComplete="off"
          />
          <TextInput
            label="E-mail"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            error={emailError}
            required
            autoComplete="off"
          />
          <div className="sm:col-span-2">
            <TextInput
              label="Password"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              hint="Leave blank to create an SSO-only account that signs in through OpenID Connect. A password can be set later."
              autoComplete="new-password"
            />
          </div>
          <TextInput
            label="First name"
            value={firstName}
            onChange={(event) => setFirstName(event.target.value)}
            autoComplete="off"
          />
          <TextInput
            label="Last name"
            value={lastName}
            onChange={(event) => setLastName(event.target.value)}
            autoComplete="off"
          />
        </div>

        <div className="space-y-3 rounded-md border border-border bg-canvas-subtle p-3">
          <SwitchField
            label="E-mail verified"
            hint="Skip the verification e-mail and trust this address immediately."
            checked={emailVerified}
            onCheckedChange={setEmailVerified}
          />
          <SwitchField
            label="Administrator"
            hint="Administrators can open every page in this panel and manage all accounts."
            checked={isAdmin}
            onCheckedChange={setIsAdmin}
          />
        </div>

        <p className="text-xs text-muted">
          With a blank password the account cannot sign in locally; it must use
          OpenID Connect.
        </p>
      </form>
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// Edit
// ---------------------------------------------------------------------------

export type EditUserDialogProps = {
  user: AdminUser
  /** True when the administrator is editing their own account. */
  isSelf: boolean
  onClose: () => void
  onSaved: (message: string) => void
}

export function EditUserDialog({
  user,
  isSelf,
  onClose,
  onSaved,
}: EditUserDialogProps) {
  const formId = useId()
  const [email, setEmail] = useState(user.email)
  const [emailVerified, setEmailVerified] = useState(user.email_verified)
  const [firstName, setFirstName] = useState(user.first_name ?? '')
  const [lastName, setLastName] = useState(user.last_name ?? '')
  const [bio, setBio] = useState(user.bio ?? '')
  const [company, setCompany] = useState(user.company ?? '')
  const [location, setLocation] = useState(user.location ?? '')
  const [website, setWebsite] = useState(user.website ?? '')
  const [avatarUrl, setAvatarUrl] = useState(user.avatar_url ?? '')
  const [theme, setTheme] = useState<'light' | 'dark'>(user.theme)
  const [isAdmin, setIsAdmin] = useState(user.is_admin)
  const [emailError, setEmailError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(null)
    setEmailError(null)

    const emailValue = email.trim()
    if (emailValue.length === 0) {
      setEmailError('Enter an e-mail address.')
      return
    }
    if (isSelf && !isAdmin && user.is_admin) {
      setError(
        'Administrators cannot remove their own administrator access. Ask another administrator to do it.',
      )
      return
    }

    const changes: AdminUpdateUser = {}
    const emailChanged = emailValue !== user.email
    if (emailChanged) {
      // The server resets verification when the address changes, so send the
      // checkbox value alongside it even when the checkbox itself did not move.
      changes.email = emailValue
      changes.email_verified = emailVerified
    } else if (emailVerified !== user.email_verified) {
      changes.email_verified = emailVerified
    }

    const normalize = (value: string): string | null => {
      const trimmed = value.trim()
      return trimmed.length === 0 ? null : trimmed
    }
    const unchanged = (value: string, original: string | null): boolean =>
      value.trim() === (original ?? '').trim()

    if (!unchanged(firstName, user.first_name)) {
      changes.first_name = normalize(firstName)
    }
    if (!unchanged(lastName, user.last_name)) {
      changes.last_name = normalize(lastName)
    }
    if (!unchanged(bio, user.bio)) changes.bio = normalize(bio)
    if (!unchanged(company, user.company)) changes.company = normalize(company)
    if (!unchanged(location, user.location)) changes.location = normalize(location)
    if (!unchanged(website, user.website)) changes.website = normalize(website)
    if (!unchanged(avatarUrl, user.avatar_url)) {
      changes.avatar_url = normalize(avatarUrl)
    }
    if (theme !== user.theme) changes.theme = theme
    if (isAdmin !== user.is_admin) changes.is_admin = isAdmin

    if (Object.keys(changes).length === 0) {
      setError('No changes to save.')
      return
    }

    setSubmitting(true)
    void admin.users.update(user.id, changes).then(
      () => {
        setSubmitting(false)
        onSaved(`Saved changes to @${user.username}.`)
      },
      (failure: unknown) => {
        setSubmitting(false)
        setError(errorMessage(failure, 'The changes could not be saved.'))
      },
    )
  }

  return (
    <Dialog
      open
      title={`Edit @${user.username}`}
      description="Usernames are immutable; all other profile fields can be edited."
      onClose={submitting ? () => undefined : onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            disabled={submitting}
          >
            {submitting ? 'Saving…' : 'Save changes'}
          </Button>
        </>
      }
    >
      <form id={formId} className="space-y-4" onSubmit={submit} noValidate>
        {error ? (
          <Flash variant="danger" onDismiss={() => setError(null)}>
            {error}
          </Flash>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <TextInput
              label="Username"
              value={user.username}
              disabled
              hint="Usernames cannot be changed."
            />
          </div>
          <TextInput
            label="E-mail"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            error={emailError}
            required
            autoComplete="off"
          />
          <SelectField
            label="Theme"
            value={theme}
            onChange={(event) =>
              setTheme(event.target.value === 'dark' ? 'dark' : 'light')
            }
            options={[
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
            ]}
          />
          <TextInput
            label="First name"
            value={firstName}
            onChange={(event) => setFirstName(event.target.value)}
            autoComplete="off"
          />
          <TextInput
            label="Last name"
            value={lastName}
            onChange={(event) => setLastName(event.target.value)}
            autoComplete="off"
          />
          <div className="sm:col-span-2">
            <TextArea
              label="Bio"
              value={bio}
              onChange={(event) => setBio(event.target.value)}
              hint="Leave blank to clear the field."
            />
          </div>
          <TextInput
            label="Company"
            value={company}
            onChange={(event) => setCompany(event.target.value)}
            autoComplete="off"
          />
          <TextInput
            label="Location"
            value={location}
            onChange={(event) => setLocation(event.target.value)}
            autoComplete="off"
          />
          <TextInput
            label="Website"
            value={website}
            onChange={(event) => setWebsite(event.target.value)}
            placeholder="https://example.com"
            autoComplete="off"
          />
          <TextInput
            label="Avatar URL"
            value={avatarUrl}
            onChange={(event) => setAvatarUrl(event.target.value)}
            placeholder="https://example.com/avatar.png"
            autoComplete="off"
          />
        </div>

        <div className="space-y-3 rounded-md border border-border bg-canvas-subtle p-3">
          <SwitchField
            label="E-mail verified"
            hint="Unchecking marks the address as unverified; the user is not sent an e-mail automatically."
            checked={emailVerified}
            onCheckedChange={setEmailVerified}
          />
          <SwitchField
            label="Administrator"
            hint={
              isSelf
                ? 'You cannot remove your own administrator access. Ask another administrator to do it.'
                : 'Administrators can open every page in this panel and manage all accounts.'
            }
            checked={isAdmin}
            onCheckedChange={setIsAdmin}
            disabled={isSelf}
          />
        </div>

        <p className="text-xs text-muted">
          Leave a profile field blank to clear it. Empty fields are stored as
          unset rather than as empty strings.
        </p>
      </form>
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// Password reset
// ---------------------------------------------------------------------------

type ResetMode = 'link' | 'email' | 'temporary'

const RESET_MODES: ReadonlyArray<{
  id: ResetMode
  label: string
  description: string
}> = [
  {
    id: 'link',
    label: 'Reset link',
    description: 'Generate a one-time link to show here.',
  },
  {
    id: 'email',
    label: 'E-mail link',
    description: 'Generate the link and e-mail it to the account address.',
  },
  {
    id: 'temporary',
    label: 'Temporary password',
    description: 'Set a password directly; leave the field blank to generate one.',
  },
]

export type ResetPasswordDialogProps = {
  user: AdminUser
  onClose: () => void
  onDone: (message: string) => void
}

export function ResetPasswordDialog({
  user,
  onClose,
  onDone,
}: ResetPasswordDialogProps) {
  const formId = useId()
  const modeName = useId()
  const [mode, setMode] = useState<ResetMode>(
    user.has_password ? 'link' : 'temporary',
  )
  const [password, setPassword] = useState('')
  const [mustChange, setMustChange] = useState(true)
  const [result, setResult] = useState<AdminPasswordResetResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const finish = () => {
    if (!result) return
    if ('reset_url' in result) {
      const emailed =
        result.emailed && result.email_delivery_enabled
          ? ` and e-mailed it to ${user.email}`
          : ''
      onDone(`Created a password reset link for @${user.username}${emailed}.`)
    } else {
      onDone(`Set a temporary password for @${user.username}.`)
    }
  }

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(null)
    setSubmitting(true)
    void admin.users
      .resetPassword(user.id, {
        mode,
        ...(mode === 'temporary'
          ? {
              ...(password.trim().length > 0 ? { password } : {}),
              must_change: mustChange,
            }
          : {}),
      })
      .then(
        (response) => {
          setSubmitting(false)
          setResult(response)
        },
        (failure: unknown) => {
          setSubmitting(false)
          setError(errorMessage(failure, 'The password reset could not be created.'))
        },
      )
  }

  return (
    <Dialog
      open
      title={`Reset password for @${user.username}`}
      description={
        result
          ? 'Copy the value below before closing this dialog.'
          : 'Choose how the user receives or is given a new password.'
      }
      onClose={submitting ? () => undefined : result ? finish : onClose}
      footer={
        result ? (
          <Button variant="primary" onClick={finish}>
            Done
          </Button>
        ) : (
          <>
            <Button onClick={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button
              type="submit"
              form={formId}
              variant="primary"
              disabled={submitting}
            >
              {submitting ? 'Working…' : 'Reset password'}
            </Button>
          </>
        )
      }
    >
      {result ? (
        <div className="space-y-3">
          {'reset_url' in result ? (
            <>
              <OneTimeToken
                token={result.reset_url}
                title="Copy the password reset link now"
                onDismiss={finish}
              />
              <p className="text-xs text-muted">
                Expires {formatDateTime(result.expires_at)}.
                {result.emailed && result.email_delivery_enabled
                  ? ` A copy was e-mailed to ${user.email}.`
                  : result.emailed
                    ? ' E-mail delivery is disabled on this instance, so share the link securely.'
                    : ' Copy the link and share it securely.'}
              </p>
            </>
          ) : (
            <>
              <OneTimeToken
                token={result.password}
                title="Copy the temporary password now"
                onDismiss={finish}
              />
              <p className="text-xs text-muted">
                {result.generated
                  ? 'Password generated by the server.'
                  : 'The password you entered was accepted.'}{' '}
                {result.must_change_password
                  ? 'The user must change it after signing in.'
                  : 'The user can keep this password.'}
              </p>
            </>
          )}
          <p className="text-sm">
            This value is shown once and cannot be retrieved again after this
            dialog closes.
          </p>
        </div>
      ) : (
        <form id={formId} className="space-y-4" onSubmit={submit} noValidate>
          {error ? (
            <Flash variant="danger" onDismiss={() => setError(null)}>
              {error}
            </Flash>
          ) : null}

          {!user.has_password ? (
            <Flash variant="default">
              This account is SSO-only, so only a temporary password can be set.
              Use the reset link modes once a password exists.
            </Flash>
          ) : null}

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Reset method</legend>
            {RESET_MODES.map((option) => {
              const disabled = !user.has_password && option.id !== 'temporary'
              return (
                <label
                  key={option.id}
                  className={cx(
                    'flex items-start gap-2 rounded-md border border-border px-3 py-2',
                    disabled
                      ? 'cursor-not-allowed opacity-60'
                      : 'cursor-pointer hover:bg-canvas-subtle',
                  )}
                >
                  <input
                    type="radio"
                    name={modeName}
                    value={option.id}
                    checked={mode === option.id}
                    disabled={disabled}
                    onChange={() => setMode(option.id)}
                    className="mt-1"
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">
                      {option.label}
                    </span>
                    <span className="block text-xs text-muted">
                      {option.description}
                    </span>
                  </span>
                </label>
              )
            })}
          </fieldset>

          {mode === 'temporary' ? (
            <div className="space-y-3">
              <TextInput
                label="Temporary password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                hint="Leave blank to generate a strong password. Passwords must be 8–128 characters."
                autoComplete="new-password"
              />
              <SwitchField
                label="Require a password change"
                hint="The user must choose a new password at the next sign-in."
                checked={mustChange}
                onCheckedChange={setMustChange}
              />
            </div>
          ) : null}

          <p className="text-xs text-muted">
            Setting a temporary password revokes all of the user&apos;s sessions
            and registry refresh tokens. Reset links work the same way once
            redeemed.
          </p>
        </form>
      )}
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// Set or remove password
// ---------------------------------------------------------------------------

export type SetPasswordDialogProps = {
  user: AdminUser
  /** Used to explain when removing the password would lock the user out. */
  oidcIdentityCount: number
  onClose: () => void
  onDone: (message: string) => void
}

export function SetPasswordDialog({
  user,
  oidcIdentityCount,
  onClose,
  onDone,
}: SetPasswordDialogProps) {
  const formId = useId()
  const [password, setPassword] = useState('')
  const [mustChange, setMustChange] = useState(true)
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null)
  const [error, setError] = useState<string | null>(null)

  const canRemove = user.has_password && oidcIdentityCount > 0
  const canSave = password.trim().length > 0 && busy === null

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(null)
    if (password.trim().length === 0) {
      setError('Enter a new password, or remove the password instead.')
      return
    }
    setBusy('save')
    void admin.users
      .setPassword(user.id, { password, must_change: mustChange })
      .then(
        () => {
          setBusy(null)
          onDone(`Set a password for @${user.username}.`)
        },
        (failure: unknown) => {
          setBusy(null)
          setError(errorMessage(failure, 'The password could not be set.'))
        },
      )
  }

  const remove = () => {
    setError(null)
    setBusy('remove')
    void admin.users.setPassword(user.id, { password: null }).then(
      () => {
        setBusy(null)
        onDone(`Removed the password for @${user.username}; the account is now SSO-only.`)
      },
      (failure: unknown) => {
        setBusy(null)
        setError(errorMessage(failure, 'The password could not be removed.'))
      },
    )
  }

  return (
    <Dialog
      open
      title={`Set or remove password for @${user.username}`}
      description="Password changes revoke every session and registry refresh token for the account."
      onClose={busy ? () => undefined : onClose}
      footer={
        <>
          <Button
            variant="danger"
            onClick={remove}
            disabled={!canRemove || busy !== null}
            title={
              !user.has_password
                ? 'The account has no password to remove.'
                : oidcIdentityCount === 0
                  ? 'Link an OpenID Connect identity before removing the password.'
                  : 'Remove the password and leave the account SSO-only.'
            }
          >
            {busy === 'remove' ? 'Removing…' : 'Remove password (SSO only)'}
          </Button>
          <Button onClick={onClose} disabled={busy !== null}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            disabled={!canSave}
          >
            {busy === 'save' ? 'Saving…' : 'Set password'}
          </Button>
        </>
      }
    >
      <form id={formId} className="space-y-4" onSubmit={save} noValidate>
        {error ? (
          <Flash variant="danger" onDismiss={() => setError(null)}>
            {error}
          </Flash>
        ) : null}

        <TextInput
          label="New password"
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          hint="8–128 characters. Leave blank and use Remove password to leave the account SSO-only."
          autoComplete="new-password"
        />
        <SwitchField
          label="Require a password change"
          hint="The user must choose a new password at the next sign-in."
          checked={mustChange}
          onCheckedChange={setMustChange}
        />

        <div className="rounded-md border border-border bg-canvas-subtle p-3 text-xs text-muted">
          <p>
            Removing the password leaves the account usable only through OpenID
            Connect.
          </p>
          <p className="mt-1">
            {oidcIdentityCount > 0
              ? `${formatNumber(oidcIdentityCount)} linked identit${oidcIdentityCount === 1 ? 'y' : 'ies'} can still sign in.`
              : 'No OpenID Connect identity is linked, so the password cannot be removed.'}
          </p>
        </div>
      </form>
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// Disable
// ---------------------------------------------------------------------------

export type DisableUserDialogProps = {
  user: AdminUser
  onClose: () => void
  onDisabled: (message: string) => void
}

export function DisableUserDialog({
  user,
  onClose,
  onDisabled,
}: DisableUserDialogProps) {
  const formId = useId()
  const [reason, setReason] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const matches = confirm === user.username

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!matches) return
    setError(null)
    setSubmitting(true)
    const trimmedReason = reason.trim()
    void admin.users
      .disable(
        user.id,
        confirm,
        trimmedReason.length > 0 ? trimmedReason : undefined,
      )
      .then(
        () => {
          setSubmitting(false)
          onDisabled(`Disabled @${user.username}.`)
        },
        (failure: unknown) => {
          setSubmitting(false)
          setError(errorMessage(failure, 'The account could not be disabled.'))
        },
      )
  }

  return (
    <Dialog
      open
      title={`Disable @${user.username}`}
      description="Disabling revokes every active session and registry refresh token."
      onClose={submitting ? () => undefined : onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="danger"
            disabled={submitting || !matches}
          >
            {submitting ? 'Disabling…' : 'Disable account'}
          </Button>
        </>
      }
    >
      <form id={formId} className="space-y-4" onSubmit={submit} noValidate>
        {error ? (
          <Flash variant="danger" onDismiss={() => setError(null)}>
            {error}
          </Flash>
        ) : null}

        <TextArea
          label="Reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          hint="Optional. Stored with the account and visible to other administrators."
        />

        <TextInput
          label="Type the username to confirm"
          value={confirm}
          onChange={(event) => setConfirm(event.target.value)}
          hint={`Type ${user.username} exactly to enable the disable button.`}
          autoComplete="off"
          required
        />
        {confirm.length > 0 && !matches ? (
          <p className="text-xs text-danger">The username does not match.</p>
        ) : null}
      </form>
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

export type DeleteUserDialogProps = {
  user: AdminUser
  ownedNamespaces: number
  ownedRepositories: number
  /** True when the target is the signed-in administrator. */
  selfDeletionBlocked: boolean
  onClose: () => void
  onDeleted: (message: string) => void
}

export function DeleteUserDialog({
  user,
  ownedNamespaces,
  ownedRepositories,
  selfDeletionBlocked,
  onClose,
  onDeleted,
}: DeleteUserDialogProps) {
  const formId = useId()
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const matches = confirm === user.username
  const canDelete = matches && !selfDeletionBlocked

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canDelete) return
    setError(null)
    setSubmitting(true)
    void admin.users.remove(user.id, confirm).then(
      () => {
        setSubmitting(false)
        onDeleted(`Deleted @${user.username}.`)
      },
      (failure: unknown) => {
        setSubmitting(false)
        setError(errorMessage(failure, 'The account could not be deleted.'))
      },
    )
  }

  return (
    <Dialog
      open
      title={`Delete @${user.username}`}
      description="This action cannot be undone."
      onClose={submitting ? () => undefined : onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="danger"
            disabled={submitting || !canDelete}
          >
            {submitting ? 'Deleting…' : 'Delete account'}
          </Button>
        </>
      }
    >
      <form id={formId} className="space-y-4" onSubmit={submit} noValidate>
        {error ? (
          <Flash variant="danger" onDismiss={() => setError(null)}>
            {error}
          </Flash>
        ) : null}

        {selfDeletionBlocked ? (
          <Flash variant="danger" title="Self-deletion is blocked">
            You cannot delete the account you are currently signed in with.
            Sign in as another administrator to delete it.
          </Flash>
        ) : null}

        <Flash variant="warning" title="Content is deleted too">
          This account owns{' '}
          <strong>{formatNumber(ownedNamespaces)}</strong>{' '}
          namespace{ownedNamespaces === 1 ? '' : 's'} and{' '}
          <strong>{formatNumber(ownedRepositories)}</strong>{' '}
          repositor{ownedRepositories === 1 ? 'y' : 'ies'}. Deleting the account
          removes every owned namespace, repository and tag. Referenced blobs
          become unreachable and are reclaimed by the next garbage-collection
          pass.
        </Flash>

        <TextInput
          label="Type the username to confirm"
          value={confirm}
          onChange={(event) => setConfirm(event.target.value)}
          hint={`Type ${user.username} exactly to enable the delete button.`}
          autoComplete="off"
          required
        />
        {confirm.length > 0 && !matches ? (
          <p className="text-xs text-danger">The username does not match.</p>
        ) : null}
      </form>
    </Dialog>
  )
}
