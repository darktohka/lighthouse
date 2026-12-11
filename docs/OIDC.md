# Lighthouse — OpenID Connect sign-in

Lighthouse can delegate sign-in to one or more OpenID Connect providers. The
authorization-code flow, provider discovery
(`<issuer>/.well-known/openid-configuration`), the JWKS and ID-token signature
verification are handled by the [`openidconnect`](https://crates.io/crates/openidconnect)
crate; Lighthouse adds account provisioning, profile refresh, group-to-access
mappings and a normal web session.

Password sign-in stays available unless it is switched off with
`LOCAL_LOGIN_ENABLED=false`.

---

## 1. Configuration

The `OIDC_<ID>_*` variables define one provider. `<ID>` is a short lowercase
identifier (`[a-z0-9_-]`, at most 40 characters) that appears in the login URL,
e.g. `keycloak` → `/api/auth/oidc/keycloak/login`.

```dotenv
# Order the providers (optional). Unset: every OIDC_<ID>_ISSUER is discovered.
OIDC_PROVIDERS=keycloak,github

# Required per provider
OIDC_KEYCLOAK_ISSUER=https://sso.example.com/realms/main
OIDC_KEYCLOAK_CLIENT_ID=lighthouse
OIDC_KEYCLOAK_CLIENT_SECRET=...            # omit for public clients

# Optional
OIDC_KEYCLOAK_DISPLAY_NAME=Company SSO     # button label, default: the id
OIDC_KEYCLOAK_SCOPES=openid profile email groups
OIDC_KEYCLOAK_GROUPS_CLAIM=groups          # dotted path allowed
OIDC_KEYCLOAK_ALLOW_SIGNUP=true            # provision unknown identities
OIDC_KEYCLOAK_GROUP_MAPPINGS=[...]         # JSON, see §4
```

| Variable | Default | Meaning |
|---|---|---|
| `OIDC_PROVIDERS` | auto-discover | Comma-separated provider ids and their order |
| `OIDC_<ID>_ISSUER` | — | Issuer URL; must match the provider's `iss` exactly, trailing slash included |
| `OIDC_<ID>_CLIENT_ID` | — | Registered client id |
| `OIDC_<ID>_CLIENT_SECRET` | none | Client secret (confidential client) |
| `OIDC_<ID>_DISPLAY_NAME` | id | Label on the sign-in button |
| `OIDC_<ID>_SCOPES` | `openid profile email` | Space-separated scopes; `openid` is always sent |
| `OIDC_<ID>_GROUPS_CLAIM` | `groups` | Claim holding group names; dotted paths (`realm_access.roles`) are supported |
| `OIDC_<ID>_ALLOW_SIGNUP` | `true` | Create an account for an unknown subject |
| `OIDC_<ID>_GROUP_MAPPINGS` | `[]` | JSON array, see §4 |
| `LOCAL_LOGIN_ENABLED` | `true` | `false` disables password login **and** self-service registration |
| `ANONYMOUS_ACCESS_ENABLED` | `true` | `false` requires a session for every page and API call; only login, registration and the public config stay open |

`LOCAL_LOGIN_ENABLED=false` without any provider is a startup error.

The redirect URI to register at the provider is:

```
<BASE_URL>/api/auth/oidc/<ID>/callback
```

One client registration per provider; `BASE_URL` must be the publicly reachable
scheme and host.

### Provider examples

Keycloak:

```dotenv
OIDC_KEYCLOAK_ISSUER=https://sso.example.com/realms/main
OIDC_KEYCLOAK_CLIENT_ID=lighthouse
OIDC_KEYCLOAK_CLIENT_SECRET=...
OIDC_KEYCLOAK_GROUPS_CLAIM=groups
```

Google (public client with PKCE; Google does not expose groups):

```dotenv
OIDC_GOOGLE_ISSUER=https://accounts.google.com
OIDC_GOOGLE_CLIENT_ID=...apps.googleusercontent.com
OIDC_GOOGLE_CLIENT_SECRET=...
OIDC_GOOGLE_SCOPES=openid profile email
```

GitLab (`groups` requires the `read_api` scope and is only present in the
UserInfo response when the token is allowed to read it):

```dotenv
OIDC_GITLAB_ISSUER=https://gitlab.example.com
OIDC_GITLAB_CLIENT_ID=...
OIDC_GITLAB_CLIENT_SECRET=...
OIDC_GITLAB_SCOPES=openid profile email read_api
```

authentik (the issuer ends in `/application/o/<slug>/` — copy the trailing
slash, it is compared verbatim):

```dotenv
OIDC_AUTHENTIK_ISSUER=https://sso.example.com/application/o/registry/
OIDC_AUTHENTIK_CLIENT_ID=...
OIDC_AUTHENTIK_CLIENT_SECRET=...
```

---

## 2. Sign-in flow

1. The browser opens `/login`. `GET /api/auth/config` reports
   `local_login_enabled`, `registration_enabled` and the provider list.
2. With exactly one provider and `LOCAL_LOGIN_ENABLED=false`, `GET /login`
   answers `303` straight to `GET /api/auth/oidc/<id>/login` (the backend
   intercepts the route before serving the SPA; when the frontend is served
   separately it performs the same redirect itself). The web app's **Sign in**
   button and protected-route redirects link straight to the provider as well,
   so the sign-in page is never rendered in this configuration. With several
   providers each gets a button; with local login enabled the password form is
   shown as well. `/login?oidc_error=…` is never redirected so the failure
   message can be displayed.
3. The login endpoint discovers the provider, stores `state`, `nonce` and the
   PKCE verifier in `oidc_login_states` (10 minutes) and redirects to the
   provider's `authorization_endpoint`.
4. The provider redirects back to `/api/auth/oidc/<id>/callback`. Lighthouse
   atomically claims the state row, exchanges the code (with PKCE), verifies the
   ID token against the JWKS (issuer, audience, expiry, nonce) and fetches the
   UserInfo document. The UserInfo `sub` must match the ID token.
5. The identity is linked or the account is provisioned, the profile is updated
   and the group mappings are reconciled.
6. A normal web session is created: the access token is set as the `HttpOnly`
   cookie and the refresh token is handed to the browser through a one-time
   ticket. The browser lands on `/oidc/callback?ticket=…`, exchanges the ticket
   at `POST /api/auth/oidc/complete`, stores the refresh token exactly like a
   password login and continues to `next` (default `/dashboard`).

Failures redirect to `/login?oidc_error=<code>` with a human-readable message;
the code is one of `provider_error`, `unknown_provider`, `missing_code`,
`invalid_state`, `discovery_failed`, `configuration_error`,
`token_exchange_failed`, `missing_id_token`, `invalid_id_token`,
`userinfo_subject_mismatch`, `provisioning_failed`, `session_failed`.

### Disabling password login

```dotenv
LOCAL_LOGIN_ENABLED=false
OIDC_PROVIDERS=keycloak
OIDC_KEYCLOAK_ISSUER=...
OIDC_KEYCLOAK_CLIENT_ID=...
OIDC_KEYCLOAK_CLIENT_SECRET=...
```

`POST /api/auth/login`, `POST /api/auth/login/2fa` and `POST /api/auth/register`
then answer `403` (`local_login_disabled` / `registration_disabled`), the login
page shows only the provider buttons, and the header, sign-in page and
registration page hide every sign-up control.

### Disabling two-factor authentication

An OIDC account can already carry a TOTP enrolment (for example when the
identity was linked to a local account, or when the database was migrated from a
deployment that required 2FA). OIDC sign-in never asks for a code, but the
stored `totp_enabled` flag still gates password and Basic-auth logins and keeps
the security settings visible. Disable the feature deployment-wide with:

```dotenv
TWO_FACTOR_ENABLED=false
```

While it is false:

* TOTP is not checked during login: password and Basic-auth logins complete
  even when the account has `totp_enabled=1` (the stored enrolment is ignored,
  not deleted).
* Every `/api/auth/2fa*` endpoint, including `/api/auth/login/2fa`, answers
  `403 two_factor_disabled`.
* `GET /api/auth/config` reports `two_factor_enabled: false` and the web UI
  hides the Security tab.

Set it back to `true` (the default) to restore the previous behaviour; existing
enrolments and backup codes are still in the database.

---

## 3. Accounts

Identities are keyed by `(provider, subject)` in `oidc_identities`; the provider
and subject — never the e-mail address — decide which account signs in.

**Provisioning** (no identity yet):

1. If an existing account has the **verified** e-mail claim and no identity for
   this provider, it is linked. Unverified e-mail claims never link, so a
   provider cannot take over an account by asserting its address.
2. Otherwise a new account is created when `ALLOW_SIGNUP=true`:
   * username: `preferred_username`, else the e-mail local part, else the display
     name, sanitized to a valid namespace (`alice-smith`), with `-2`, `-3`, …
     appended on collision;
   * e-mail: the claim, or `<provider>-<sub>@oidc.local` when absent, with `+n`
     on collision;
   * names and avatar from `given_name` / `family_name` / `picture` (or split
     from `name`);
   * `email_verified = 1`; a personal namespace named after the username is
     created; the account has no usable password.
3. With `ALLOW_SIGNUP=false` an unknown subject fails with
   `provisioning_failed` instead of creating an account.

**On every login** the profile is refreshed from UserInfo: e-mail (only when the
claim is verified and not taken by another account), first/last name, avatar and
the stored group list. The username is deliberately **not** renamed, so
namespace paths stay stable.

---

## 4. Group mappings

`OIDC_<ID>_GROUP_MAPPINGS` is a JSON array. Each entry names a group (exact,
case-sensitive match against the configured groups claim) and the namespaces or
repositories its members may access:

```json
[
  {
    "group": "platform-admins",
    "access": "manage",
    "namespaces": ["platform", "infrastructure"]
  },
  {
    "group": "backend-devs",
    "access": "push",
    "repositories": ["platform/api", "platform/worker"]
  },
  {
    "group": "contractors",
    "access": "pull",
    "namespaces": ["platform"]
  }
]
```

* `access` is the mapping default for every target: `pull`, `push` or `manage`.
* A target is either a name (`"platform"`) or an object that overrides the
  access level: `{ "name": "platform/api", "access": "manage" }`.
* `namespaces` grants apply to the namespace and **every repository inside it**.
* `repositories` grants apply to that repository only; the repository does not
  have to exist yet, so a mapping can pre-authorize a repository name.
* A user in several matching groups gets the union, and the highest level wins.

| Level | Effect |
|---|---|
| `pull` | Read manifests, blobs, tags and the web UI |
| `push` | Everything `pull` can, plus push, retag and delete |
| `manage` | Everything `push` can, plus namespace administration (member and delegated-permission management) |

Grants are stored in `oidc_grants` and **rewritten on every successful login**
from the groups the provider currently reports. Removing a group at the provider
therefore removes access at the next sign-in; no manual cleanup is needed.
Manual `namespace_permissions` / `repository_permissions` grants are separate
and unaffected.

The groups claim is read from the UserInfo response. It can be:

* an array of strings — `["admins", "devs"]`, or
* a single string — `"admins, devs"` or `"admins devs"`.

Dotted paths address nested claims, e.g. Keycloak's
`OIDC_KEYCLOAK_GROUPS_CLAIM=realm_access.roles`.

Namespace and repository ownership, workspace membership and explicit grants
keep precedence over OIDC grants. The full resolution order is documented in
[`PERMISSIONS.md`](PERMISSIONS.md).

---

## 5. Endpoints

| Method | Path | Auth | Response |
|---|---|---|---|
| GET | `/api/auth/config` | no | `{local_login_enabled, registration_enabled, providers:[{id, display_name, login_url}]}` |
| GET | `/api/auth/oidc/providers` | no | Alias of `/api/auth/config` |
| GET | `/api/auth/oidc/{provider}/login?return_to=/path` | no | `303` to the provider; `return_to` must be a local absolute path |
| GET | `/api/auth/oidc/{provider}/callback` | no | `303` to `/oidc/callback?ticket=…` (or `/login?oidc_error=…`), sets the access cookie |
| POST | `/api/auth/oidc/complete` | no | `{user, refresh_token}` for a valid single-use ticket |
| GET | `/api/auth/oidc/identities` | session | `{identities:[{provider, email, last_login_at}]}` for the caller |

`/api/auth/oidc/complete` accepts `{"ticket": "…"}`. Tickets live for two
minutes, are single-use and are bound to the session created in the callback.

---

## 6. Database

| Table | Purpose |
|---|---|
| `oidc_identities` | `(provider, subject)` → `user_id`, plus the last-seen email, preferred username, groups and login time |
| `oidc_login_states` | Short-lived `state`, `nonce`, PKCE verifier and `return_to` for one round trip |
| `oidc_login_tickets` | One-time refresh-token hand-off between the callback and the SPA |
| `oidc_grants` | Reconciled group grants (`namespace_name` or `repository_name`, `access`) |

All four cascade from `users`; deleting an account removes its identities,
tickets and grants.

---

## 7. Security notes

* The ID token is verified by the `openidconnect` crate against the provider's
  published JWKS; only the algorithms the provider advertises are accepted. The
  nonce, issuer, audience and expiry are checked.
* PKCE (`S256`) is used for every provider, including confidential clients.
* `state` is single-use and deleted inside the callback transaction, so replaying
  a callback URL fails with `invalid_state`.
* The UserInfo `sub` must equal the ID-token `sub`.
* The client secret, when present, is sent with the token request; it is never
  exposed to the browser.
* The e-mail claim is only trusted for linking when `email_verified` is true.
* The login redirect is restricted to same-origin absolute paths (`return_to`,
  `next`), preventing open redirects.

---

## 8. Tests

`backend/src/auth/oidc.rs` starts an in-process mock provider (discovery, JWKS,
token and UserInfo endpoints, RS256-signed ID tokens) and covers:

* discovery + authorization URL + PKCE/state/nonce generation,
* callback code exchange, ID-token verification and UserInfo merge,
* account provisioning, username sanitization and collision handling,
* profile refresh and identity reuse on the second login,
* group-mapping reconciliation (grant added, grant removed, highest level wins),
* namespace `manage` access and repository `push` access through
  `permissions::repository_access`,
* `ALLOW_SIGNUP=false`, invalid/replayed state and single-use tickets,
* `LOCAL_LOGIN_ENABLED=false` for the login, register and config endpoints.

Run them with:

```bash
cargo test --manifest-path backend/Cargo.toml auth::oidc
```

`backend/src/config.rs` covers provider discovery, validation and the mapping
JSON format; `backend/src/permissions.rs` covers the grant resolution.

---

## 9. Troubleshooting

| Symptom | Likely cause |
|---|---|
| `discovery_failed` on the login endpoint | `<issuer>/.well-known/openid-configuration` unreachable from the server, or `OIDC_<ID>_ISSUER` does not exactly match the document's `issuer` |
| `invalid_id_token` | Client id mismatch, clock skew beyond tolerance, or the provider signs with an algorithm it does not advertise |
| `invalid_state` | Callback URL opened twice, or the round trip took longer than 10 minutes |
| `provisioning_failed` | `ALLOW_SIGNUP=false` and no account matches; ask an administrator to pre-create or link the account |
| Redirect URI error at the provider | Register `<BASE_URL>/api/auth/oidc/<ID>/callback` verbatim |
| No group grants | The groups claim is missing from UserInfo; check `OIDC_<ID>_GROUPS_CLAIM`, the requested scopes and that the provider emits the claim in UserInfo (not only in the ID token) |
