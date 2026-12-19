# Lighthouse — Administration

The administration panel is a global, instance-wide control plane at `/admin`.
It is visible only to accounts with `users.is_admin = 1`; every endpoint is
additionally gated by the backend `Admin` extractor, which rejects anonymous
callers, registry bearer tokens and app passwords.

## 1. Becoming an administrator

Registration always creates a non-administrator. Bootstrap the first
administrator directly in SQLite while the service is stopped:

```sh
docker compose stop lighthouse
sqlite3 database/lighthouse.db \
  "UPDATE users SET is_admin = 1 WHERE username = 'your-user';"
docker compose start lighthouse
```

After that, administrators can promote or demote others in **Admin → Users**
(subject to the last-administrator and self-protection rules).

## 2. Pages

| Page | Path | Purpose |
|---|---|---|
| Overview | `/admin` | instance counts, 30-day signup/pull/push charts, storage breakdown, recent tasks and audit entries |
| Users | `/admin/users` | searchable/filterable directory, create user, CSV export |
| User detail | `/admin/users/{id}` | profile, authentication, access, activity and danger zone |
| Namespaces | `/admin/namespaces` | every user namespace and workspace, including private ones |
| Repositories | `/admin/repositories` | every image, including private and hidden ones, CSV export |
| Credentials | `/admin/credentials` | global app-password and service-account inventory |
| Maintenance | `/admin/maintenance` | garbage collection, cleanup and database tasks |
| Audit | `/admin/audit` | administrator actions, sign-ins and registry events |
| System | `/admin/system` | read-only effective configuration and runtime information |

Configuration remains environment-driven. The System page reports what the
running process loaded; edit `.env` and restart to change it.

## 3. User administration

| Action | Endpoint | Notes |
|---|---|---|
| Create | `POST /admin/users` | Works even when self-registration is disabled. A blank password creates an SSO-only account. The personal namespace is created with the account. |
| Edit | `PATCH /admin/users/{id}` | E-mail, verification, names, profile fields, avatar, theme, global admin flag. Usernames are immutable. Changing the e-mail clears verification unless explicitly retained. |
| Suspend / reinstate | `POST /admin/users/{id}/disable`, `/enable` | Suspension revokes web sessions and registry refresh tokens; every authentication path rejects the account. |
| Reset password | `POST /admin/users/{id}/password-reset` | `mode=link` returns a one-time URL, `mode=email` also sends it, `mode=temporary` sets a password (generated when omitted) with `must_change_password`. Link modes require an existing password; SSO-only accounts use a temporary password. |
| Set / clear password | `POST /admin/users/{id}/password` | `password: null` removes the password and leaves an SSO-only account; refused when no OIDC identity remains. |
| Verify e-mail | `POST /admin/users/{id}/email/verify` | Marks the address verified and consumes outstanding verification tokens. |
| Resend verification | `POST /admin/users/{id}/email/resend` | Returns the verification URL as well as sending it. |
| Reset 2FA | `POST /admin/users/{id}/two-factor/reset` | Removes the TOTP secret, replay marker and backup codes; the user re-enrols. |
| Revoke sessions | `POST /admin/users/{id}/sessions/revoke` | Immediate: access-token resolution re-checks the session row on every request. |
| Revoke one session | `DELETE /admin/users/{id}/sessions/{session_id}` | |
| Revoke app password | `DELETE /admin/users/{id}/app-passwords/{id}` | Also revokes its registry refresh tokens. |
| Delete service account | `DELETE /admin/users/{id}/service-accounts/{id}` | Also revokes its registry refresh tokens. |
| Unlink OIDC identity | `DELETE /admin/users/{id}/oidc-identities/{id}` | Refused if it is the only sign-in method. |
| Delete account | `DELETE /admin/users/{id}` | Requires `{ "confirm": "<username>" }`. Cascades namespaces, repositories, tags, sessions and credentials; GC reclaims unreferenced blobs. |

### Temporary passwords

An administrator-issued temporary password sets `must_change_password = 1`.
After signing in, the web app redirects the account to
**Settings → Password** and asks for a replacement. The flag is cleared by the
normal change-password endpoint, which keeps the current session and revokes
every other session and registry refresh token.

### Suspension enforcement

A suspended account (`users.disabled_at IS NOT NULL`) is rejected by:

- password sign-in and the two-factor completion step;
- OpenID Connect provisioning/completion;
- access-token resolution for the web control plane;
- refresh-token rotation;
- app-password and Basic authentication;
- service-account authentication (the owner is checked);
- registry refresh-token redemption;
- new registry bearer tokens issued by `/api/auth/token`.

Registry bearer tokens already minted remain valid until their short TTL
(`REGISTRY_TOKEN_TTL_SECS`, 5 minutes by default).

## 4. Namespaces and repositories

Administrators see and manage every namespace and repository without needing a
grant. This bypass is confined to `/api/admin`; it does **not** change `/v2`
authorization. An administrator still needs a normal permission to run
`docker push` or `docker pull` against someone else's image.

- Namespaces support description/visibility edits, member add/remove, workspace
  ownership transfer and deletion. Personal namespaces are deleted with their
  user.
- Repositories support description/visibility/hidden edits, tag deletion and
  repository deletion. Deletions run GC and invalidate affected layer caches.
- Destructive endpoints require the target name in a `confirm` field.

## 5. Maintenance tasks

Tasks run in the background, are persisted in `admin_tasks`, and are polled
through `GET /admin/tasks/{id}`. At most one task per resource group runs at a
time; a conflicting start returns `409`.

| Kind | Mutating | Parameters | Result |
|---|---|---|---|
| `gc_dry_run` | no | `grace_secs?` | marked/blobs/manifests/bytes report |
| `gc_run` | yes | `grace_secs?` | same report, caches invalidated |
| `storage_sweep_orphans` | yes | `grace_secs?` | `removed` |
| `uploads_cleanup` | yes | `ttl_secs?` | `removed` |
| `sessions_cleanup` | yes | — | `removed` |
| `tokens_cleanup` | yes | — | removed e-mail/OIDC/registry tokens |
| `cache_flush` | no | — | layer cache cleared, derived caches swept |
| `db_optimize` | yes | — | `PRAGMA optimize` |
| `db_checkpoint` | yes | — | WAL frame counts |
| `db_quick_check` | no | — | `ok` plus messages |
| `db_vacuum` | yes | — | `vacuumed` |
| `email_test` | no | `to?` | delivery target and whether e-mail is enabled |

`gc_run` protects blobs younger than the grace window, so an in-flight push
cannot be collected. `db_vacuum` blocks writers and needs free disk space; run
it during a maintenance window.

## 6. Audit trail

Every administrative mutation writes an `admin_audit` row with the actor, action,
target, summary, metadata, client IP, user agent and outcome. The Audit page
exposes that trail plus the global `login_events` and `registry_events` tables.
Audit rows are retained; there is no automatic pruning.

## 7. Safety rules

- A signed-in administrator can never demote, suspend or delete their own
  account from the panel.
- The last active administrator can never be demoted, suspended or deleted.
- Destructive operations require the target's name, validated by the server.
- Mutating admin requests reject cross-site browser origins (`Origin` and
  `Sec-Fetch-Site` checks) in addition to the `SameSite=Lax` session cookie.
- Admin responses are sent with `Cache-Control: no-store`.
- Secrets (password hashes, TOTP secrets, full tokens, API keys) are never
  serialized; credential metadata shows only display prefix/suffix.

## 8. API summary

All routes are under `/api` and require an administrator session.

```
GET    /admin/overview
GET    /admin/system
GET    /admin/users
GET    /admin/users/export
POST   /admin/users
GET    /admin/users/{id}
PATCH  /admin/users/{id}
DELETE /admin/users/{id}
POST   /admin/users/{id}/disable
POST   /admin/users/{id}/enable
POST   /admin/users/{id}/password-reset
POST   /admin/users/{id}/password
POST   /admin/users/{id}/email/verify
POST   /admin/users/{id}/email/resend
POST   /admin/users/{id}/two-factor/reset
POST   /admin/users/{id}/sessions/revoke
DELETE /admin/users/{id}/sessions/{session_id}
DELETE /admin/users/{id}/app-passwords/{id}
DELETE /admin/users/{id}/service-accounts/{id}
DELETE /admin/users/{id}/oidc-identities/{id}
GET    /admin/namespaces
GET    /admin/namespaces/{id}
PATCH  /admin/namespaces/{id}
DELETE /admin/namespaces/{id}
POST   /admin/namespaces/{id}/members
DELETE /admin/namespaces/{id}/members/{user_id}
POST   /admin/namespaces/{id}/transfer
GET    /admin/repositories
GET    /admin/repositories/export
GET    /admin/repositories/{id}
PATCH  /admin/repositories/{id}
DELETE /admin/repositories/{id}
POST   /admin/repositories/{id}/tags/delete
GET    /admin/app-passwords
DELETE /admin/app-passwords/{id}
GET    /admin/service-accounts
DELETE /admin/service-accounts/{id}
GET    /admin/tasks
POST   /admin/tasks
GET    /admin/tasks/{id}
GET    /admin/audit
GET    /admin/login-events
GET    /admin/registry-events
```

List endpoints accept `page` and `per_page` and return
`{items, total, page, per_page}`.
