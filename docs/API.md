# Lighthouse — Control-Plane API

Base path `/api`. Every response is JSON. Authentication is the access-token
cookie (or `Authorization: Bearer`); see `docs/AUTH.md` for the identity surface
under `/api/auth`.

Errors use the envelope:

```json
{ "error": { "code": "not_found", "message": "repository not found" } }
```

| Code | HTTP | Meaning |
|---|---|---|
| `bad_request` | 400 | validation failure |
| `unauthorized` | 401 | no/expired credential |
| `forbidden` | 403 | authenticated but not permitted |
| `not_found` | 404 | resource does not exist or is not visible |
| `conflict` | 409 | duplicate name / already exists |
| `rate_limited` | 429 | limiter exhausted |
| `internal_error` | 500 | unexpected failure |

## Conventions

- Timestamps are RFC 3339 UTC strings (`2026-09-17T10:30:00.000Z`).
- Sizes are integers in **bytes**.
- List endpoints accept `?page=` (1-based) and `?per_page=` (default 25, max 100)
  and return:

```json
{ "items": [], "total": 0, "page": 1, "per_page": 25 }
```

- Repository paths are variable-length (`darktohka/more/complicated/project2`), so
  repository endpoints place the full name in a capture-all segment and the
  namespace is always the first path segment.
- Visibility: a private namespace is invisible unless the caller is the owner, a
  member, or holds a grant, and **none** of its repositories are visible to other
  callers regardless of their own `is_public`. A public namespace exposes only
  its public repositories, plus everything the caller may pull through a grant.
  Namespaces are public by default, and a repository created by a push inherits
  its namespace's visibility at creation time.

---

## 1. Users & social

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/users/{username}` | optional | profile |
| PATCH | `/users/me` | required | update own profile |
| GET | `/users/{username}/heatmap?end=YYYY-MM-DD` | optional | daily contribution counts |
| GET | `/users/{username}/followers` | optional | paginated `UserSummary` |
| GET | `/users/{username}/following` | optional | paginated `UserSummary` |
| POST | `/users/{username}/follow` | required | follow (204) |
| DELETE | `/users/{username}/follow` | required | unfollow (204) |
| GET | `/users/search?q=&limit=` | optional | username autocomplete (delegations) |

```
UserSummary   { id, username, first_name, last_name, avatar_url, avatar_hash }
UserProfile   { id, username, first_name, last_name, bio, company, location,
                website, avatar_url, avatar_hash, created_at, namespace,
                repository_count, public_repository_count, total_pulls,
                follower_count, following_count, is_following, is_self }
HeatmapDay    { date, count }
Heatmap       { start, end, days: [HeatmapDay], total }
UpdateProfile { first_name?, last_name?, bio?, company?, location?, website?, theme? }
```

`avatar_hash` is the lowercase hex SHA-256 of the trimmed, lowercased e-mail and
is public: it lets unauthenticated visitors and other users render the Libravatar
for any profile or user summary (the frontend builds the URL from
`VITE_LIBRAVATAR_BASE_URL`, default `https://seccdn.libravatar.org`). An explicit
`avatar_url`, when present, takes priority over the hash. The e-mail address
itself is never returned by `UserProfile` or `UserSummary`.

The heatmap window is the trailing 52 whole weeks (Sunday -> Saturday) ending
on the Saturday of `end`'s week; `end` defaults to today.

---

## 2. Namespaces

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/namespaces` | optional | visible namespaces |
| POST | `/namespaces` | required | create workspace |
| GET | `/namespaces/{name}` | optional | detail |
| PATCH | `/namespaces/{name}` | required (owner) | description / visibility |
| DELETE | `/namespaces/{name}` | required (owner) | delete workspace (not personal namespaces) |
| GET | `/namespaces/{name}/members` | optional | members |
| POST | `/namespaces/{name}/members` | required (owner) | add member `{username, role}` |
| DELETE | `/namespaces/{name}/members/{username}` | required (owner) | remove member |

```
Namespace       { id, name, kind: "user"|"workspace", owner: UserSummary|null,
                  description, is_public, repository_count, created_at,
                  updated_at }
NamespaceMember { user: UserSummary, role: "admin"|"member", created_at }
```

`updated_at` is the recency of the namespace's contents: the `updated_at` of
its most recently updated visible repository (itself the newest tag), falling
back to the namespace row when it holds no repositories. `GET /namespaces`
returns the most recently updated namespaces first, ties broken by name.

Creating a workspace whose name collides with an existing username or workspace
returns `409 conflict` (`namespace_taken`). Reserved first segments
(`v2`, `api`, `admin`, `static`, `assets`, `login`, `register`, `settings`,
`explore`, `analytics`, `search`, `new`, `notifications`, `account`,
`organizations`, `libraries`) are rejected with `400 bad_request`.

---

## 3. Repositories (images) & tags

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/namespaces/{name}/repositories?sort=updated\|size\|name&order=desc\|asc` | optional | list images in a namespace |
| POST | `/namespaces/{name}/repositories` | required | create a repository before its first push (`{name, description?, is_public?}` → `RepositoryDetail`) |
| GET | `/repositories/{namespace}/{*repo}` | optional | image detail |
| PATCH | `/repositories/{namespace}/{*repo}` | required | description / visibility / hidden |
| DELETE | `/repositories/{namespace}/{*repo}` | required | delete the image and all its tags |
| GET | `/repositories/{namespace}/{*repo}/tags?sort=name\|digest\|compressed_size\|pull_count\|updated_at&order=desc\|asc&regex=&exclude=` | optional | paginated tags (`regex`, `exclude` filter tag names server-side) |
| GET | `/repositories/{namespace}/{*repo}/tags/{tag}` | optional | tag detail |
| DELETE | `/repositories/{namespace}/{*repo}/tags/{tag}` | required | delete one tag |
| POST | `/repositories/{namespace}/{*repo}/tags/batch-delete` | required | `{tags:[…]}` → `{deleted:n}` |
| GET | `/repositories/{namespace}/{*repo}/pulls?days=30` | optional | pull statistics |
| GET | `/tags?sort=total_size\|unique_size&order=desc\|asc&namespace=` | optional | all visible tags ranked by size |
| POST | `/tags/batch-delete` | required | `{items:[{repository,tag}]}` → `{deleted:n}` |

```
RepositorySummary { id, namespace, path, name, description, is_public, is_hidden,
                    tag_count, size, pull_count, updated_at }
RepositoryDetail  { ...RepositorySummary, manifest_count, platform_count,
                    total_size, unique_size, shared_size, created_at,
                    created_by: UserSummary|null,
                    permissions: PublicPermission[], can_pull, can_push }
TagSummary  { name, digest, media_type, size, compressed_size,
              platforms: Platform[], pull_count, updated_at }
TagDetail   { ...TagSummary, manifest: object,
              config: object|null, layers: LayerInfo[],
              platform_details: PlatformDetail[],
              attestations: Attestation[], can_pull, can_push }
Platform      { os, architecture, variant|null, digest, size }
PlatformDetail{ os, architecture, variant|null, digest, media_type, size,
                manifest: object, config: object|null, layers: LayerInfo[] }
Attestation   { digest, media_type, artifact_type: string|null, size,
                kinds: string[], predicates: AttestationPredicate[],
                subject_digest: string|null, referenced_digest: string|null,
                target: AttestationTarget|null }
AttestationPredicate { predicate_type: string|null, kind, digest, media_type, size }
AttestationTarget    { digest, os, architecture, variant: string|null }
LayerInfo   { digest, media_type, size, role: "config"|"layer",
              created: string|null, created_by: string|null, comment: string|null }
TagSizeEntry{ repository, namespace, tag, total_size, unique_size, shared_size,
              platforms: Platform[], updated_at }
```

- `can_pull` / `can_push` report the calling actor's effective access to the
  repository (push implies pull); the UI uses them to offer reads to pullers and
  mutations only to pushers.
- `is_hidden` marks a repository as unlisted. A hidden repository is visible on
  the control plane only to callers with explicit access (ownership, membership
  or a delegation); public visibility alone does not reveal it. It is otherwise
  omitted from listings, counts, analytics, the activity feed and the blob
  browser, and a namespace whose visible repositories are all hidden is not
  enumerated. Anonymous OCI `docker pull` authorization is unaffected.
- `size` is the sum of the compressed blob sizes referenced by the tag.
- `updated_at` is content recency, not row metadata: a repository's is its most
  recently updated tag (`tags.updated_at`, bumped by a push or retag), falling
  back to the repository row when it has no tags; a namespace's is the maximum
  over its visible repositories. A repository's own row timestamp (description,
  visibility or hidden changes) does not override a newer tag.
- A tag's top-level `manifest`, `config` and `layers` describe the *combined*
  view: `layers` is the union of every reachable child manifest's blobs,
  deduplicated by digest, and `config` is the first config blob found. For a
  multi-platform index, `platform_details` breaks that down per architecture —
  one entry per child manifest (`digest` is the child's digest, `os`/
  `architecture`/`variant` its platform, and `manifest`/`config`/`layers` that
  child's own data). A plain image manifest yields a single entry. The UI uses
  this to offer an "All platforms" vs per-arch view. `layers` always follows the
  order each manifest declares in its own `layers` array, never digest order; the
  combined view concatenates each child manifest's order (platform by platform)
  and deduplicates by digest, with the config blob first.
- `platforms` and `platform_details` contain **image platforms only**. BuildKit
  stores in-toto attestations as index entries with the placeholder platform
  `unknown/unknown`; those are excluded here and reported through
  `attestations` instead. `attestations` is always present (possibly `[]`) and
  holds one entry per attestation manifest, each carrying the short predicate
  `kinds` and the image platform it was built for in `target` (see
  `docs/OCI-COMPLIANCE.md` §1a). `target` is `null` only when the attestation
  names no subject; an attestation whose referenced manifest is not part of the
  tag keeps its digest with empty `os`/`architecture`.
- `created`, `created_by` and `comment` come from the image config's `history`
  array: entries with `empty_layer: true` are skipped and the remaining entries
  are mapped to the manifest's layers in order (the Nth non-empty entry is the
  Nth layer). Config-role entries always carry `null`. A missing or shorter
  history leaves the extra layers `null`; on a multi-platform index the
  top-level combined `layers` are ambiguous and carry `null` throughout, while
  each `platform_details` entry still uses its own child config.
- `unique_size` is the storage owned by the entity — every blob for which its
  earliest referencing tag (by `tags.created_at`) lives here; `shared_size` is
  `size - unique_size`, bytes an earlier tag already owned. Reuse between tags
  of the same repository does not count as shared.
- Deleting an image or tag runs reference-counted cleanup: blobs with no remaining
  references and no remaining repository links are deleted from disk immediately.
- `GET /tags` powers the "all my tags by size" page. `sort=unique_size` ranks by
  the storage each tag owns.
- `GET /namespaces/{name}/repositories` is paginated (`page`, `per_page`,
  defaults `1` / `25`) and sorted server-side. `sort` is `name`
  (case-insensitive path), `size` or `updated` (default `updated`); `order` is
  `asc` or `desc` (default `desc`). `order` applies to the primary key only;
  ties always break on `path` ascending, so the default is `updated_at` desc
  with `path` asc. Invalid `sort`/`order` values return `400 bad_request`. The
  response keeps the `{items, total, page, per_page}` envelope of
  `RepositorySummary`, filtered to the repositories the caller may pull.
- `GET /repositories/{namespace}/{*repo}/tags` is paginated (`page`, `per_page`,
  defaults `1` / `25`) and sorted server-side. `sort` is `name`, `digest`,
  `compressed_size`, `pull_count` or `updated_at` (default `name`); `order` is
  `asc` or `desc` (default `asc` for `name`/`digest`, otherwise `desc`). `order`
  applies to the primary key only; ties always break on `name` ascending, and
  `name` comparisons are case-insensitive. Invalid `sort`/`order` values return
  `400 bad_request`. The response keeps the `{items, total, page, per_page}`
  envelope of `TagSummary`.
- The tag listing also accepts an optional `regex` filter applied to tag names
  before sorting and pagination, so `total` counts only matching tags. An empty
  or whitespace-only `regex` is ignored (no filter). Patterns are capped at 512
  characters; a longer pattern returns `400 bad_request` (`regex must be at most
  512 characters`) and an unparsable one returns `400 bad_request` (`invalid
  regex: …`). Add `exclude=1` (also `true` or `yes`) to invert the match and
  return only tags that do *not* match. Filtering is server-side using the
  linear-time Rust `regex` engine (no backtracking), with bounded compile
  (1 MiB compiled-size and DFA budgets) and a 500 ms match budget per request;
  exceeding the match budget returns `400 bad_request` (`tag filter took too
  long; narrow the pattern`).

---

## 4. Manifest & layer browsing

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/repositories/{namespace}/{*repo}/manifests/{digest}` | optional | raw manifest/index JSON |
| GET | `/repositories/{namespace}/{*repo}/manifests/{digest}/references` | optional | referenced descriptors |
| GET | `/blobs/{digest}` | optional | raw blob bytes (`application/octet-stream`) |
| GET | `/blobs/{digest}/json` | optional | blob parsed as JSON (config blobs) |
| GET | `/repositories/{namespace}/{*repo}/layers/{digest}/tree?path=&mode=&manifest=` | optional | directory listing inside the layer tar (single layer, overlay or diff) |
| GET | `/repositories/{namespace}/{*repo}/layers/{digest}/file?path=` | optional | one file's bytes (`Content-Type` guessed) |
| GET | `/repositories/{namespace}/{*repo}/layers/{digest}/download` | optional | raw layer archive |

```
LayerTreeEntry { name, path, kind: "file"|"dir"|"symlink", size,
                 mode, link_target, link_resolved, link_kind,
                 change: "new"|"modified"|"removed"|null,
                 source_digest: string|null }
LayerReference { digest, media_type, size, role,
                 created: string|null, created_by: string|null, comment: string|null }
```

`references` resolves a manifest's descriptors. For a non-index image the
`layer`-role references carry the same `created`/`created_by`/`comment` history
metadata as `LayerInfo`, taken from the image config's `history` array (non-empty
entries mapped to layers in manifest order); `config` and index `manifest`
references carry `null`.

`size` is the uncompressed byte count for a file or symlink; for a directory it
is the recursive total of every file below it, computed once when the layer index
is built and served from the cache. For a symlink, `link_resolved` is the
normalized layer path it points at (following chains) and `link_kind` is the
resolved entry's kind (`file`/`dir`); both are `null` for a dangling or cyclic
link and for every non-symlink entry.

`tree` accepts `mode=single|aggregate|diff|aggregate-diff` (default `single`)
and `manifest={digest|tag}`. `single` is the plain single-layer browse and
reports `change` and `source_digest` as `null`. `aggregate` overlays the
manifest's ordered layers from the first through the requested layer; `diff`
returns only what that layer changes relative to everything below it, with
removed paths shown as ghosts; `aggregate-diff` is the full overlay with change
colouring plus the ghosts. `change` is `new`, `modified` or `removed`
(ghost) in the diff modes and `null` in `single`/`aggregate`; `source_digest` is
the digest of the layer supplying the entry, so a file can be previewed through
`/layers/{source_digest}/file`. Every non-`single` mode requires `manifest`,
which must be a manifest of this repository and whose ordered layer list must
contain the requested layer (a shared layer is disambiguated by the manifest).
Missing `manifest` is `400 bad_request`; a layer not in the resolved manifest is
`404 not_found`. See `docs/LAYER_BROWSER.md` §4.

Layer archives are decompressed transparently for browsing — `tar`,
`tar+gzip` and `tar+zstd` are supported, selected by the layer media type. Paths
are sanitized (no `..`, no absolute paths, no symlink traversal) before use. Large
layers are streamed and entries are capped per request.

---

## 5. Permissions & delegations

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/namespaces/{name}/permissions` | required (owner) | grants on a namespace |
| POST | `/namespaces/{name}/permissions` | required (owner) | add grant |
| DELETE | `/namespaces/{name}/permissions/{id}` | required (owner) | revoke grant |
| GET | `/repositories/{namespace}/{*repo}/permissions` | required (owner) | grants on an image |
| POST | `/repositories/{namespace}/{*repo}/permissions` | required (owner) | add grant |
| DELETE | `/repositories/{namespace}/{*repo}/permissions/{id}` | required (owner) | revoke grant |

```
CreateGrant { subject_type: "user"|"anonymous", subject?: string, can_push: bool }
PublicPermission { id, subject_type, subject: UserSummary|null,
                   can_pull, can_push, created_at }
```

`can_push` implies `can_pull` server-side. `subject` is a username and is
required only when `subject_type == "user"`.

---

## 6. Service accounts

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/service-accounts` | required | caller's service accounts |
| POST | `/service-accounts` | required | create; token returned **once** |
| GET | `/service-accounts/{id}` | required | detail with grants |
| PATCH | `/service-accounts/{id}` | required | set/clear the category |
| DELETE | `/service-accounts/{id}` | required | delete |
| POST | `/service-accounts/{id}/token` | required | rotate; new token returned once |
| POST | `/service-accounts/{id}/grants` | required | add a grant |
| DELETE | `/service-accounts/{id}/grants/{grant_id}` | required | remove a grant |
| POST | `/service-accounts/{id}/ip-ranges` | required | add an IP allowlist entry `{cidr}` |
| DELETE | `/service-accounts/{id}/ip-ranges/{range_id}` | required | remove an IP allowlist entry |
| GET | `/service-account-categories` | required | caller's categories with counts |
| POST | `/service-account-categories` | required | create a category |
| DELETE | `/service-account-categories/{id}` | required | delete an empty category |

```
ServiceAccount { id, name, username, description, category_id: number|null,
                 token_prefix, token_suffix, created_at, last_used_at,
                 grants: ServiceAccountGrant[],
                 ip_ranges: ServiceAccountIpRange[] }
CreatedServiceAccount { account: ServiceAccount, token: string }
ServiceAccountGrant { id, namespace: string|null, repository: string|null,
                      can_pull, can_push }
ServiceAccountIpRange { id, cidr }
ServiceAccountCategory { id, name, account_count }
CreateServiceAccount { name, description?, category_id?: number|null,
                       ip_ranges?: string[],
                       grants?: CreateServiceAccountGrant[] }
UpdateServiceAccount { category_id: number|null }
CreateServiceAccountGrant { namespace?: string, repository?: string, can_push: bool }
CreateServiceAccountIpRange { cidr: string }
CreateServiceAccountCategory { name: string }
```

The plaintext token (`lhr_…`) is present only in the create/rotate response.
Thereafter only `token_prefix` + `token_suffix` are exposed for identification.

`ip_ranges` holds normalized CIDRs: a bare address is stored as a host route
(`/32` for IPv4, `/128` for IPv6) and a network is truncated to its base
(`10.1.2.3/24` becomes `10.1.2.0/24`). An empty list means unrestricted. At most
64 ranges are allowed per account. `POST .../ip-ranges` returns
`201 { id, cidr }` and rejects an invalid CIDR or an IPv4-mapped IPv6 range with
`400 bad_request`, a duplicate (after normalization) with `409 conflict`, an
account not owned by the caller with `404 not_found`, and a list that exceeds the
cap with `400 bad_request`. `DELETE .../ip-ranges/{range_id}` returns `204`, or
`404 not_found` for an unknown range. See `docs/AUTH.md` for how the allowlist is
enforced during authentication.

`category_id` groups an account under one of the caller's categories (or `null`).
A category id that the caller does not own is always reported as `404 not_found`
("category not found"), both on create and on patch. `PATCH /service-accounts/{id}`
requires the `category_id` key (there are no other patchable fields), returns the
full `ServiceAccount` with `200`, and `null` clears the assignment. Deleting an
account leaves its category in place.

`grants` on create is an atomic batch: each entry is validated exactly like
`POST .../grants` (`namespace` xor `repository`, namespace-admin required, no
duplicates) and the created account is returned with them in `account.grants`. If
any entry fails, the whole creation is rolled back — the account row is deleted
(which cascades grants and IP ranges) and the failing grant's status is returned,
so a rejected request never leaves an account behind.

Categories are owner-scoped:

| Method | Path | Result |
|---|---|---|
| GET | `/service-account-categories` | `200` bare array `[{ id, name, account_count }]`, ordered by `name` (`COLLATE NOCASE`); `account_count` counts only the caller's accounts in that category |
| POST | `/service-account-categories` | `201 { id, name, account_count: 0 }`; the name is trimmed, empty or > 40 characters is `400 bad_request`, a duplicate (case-insensitive) name for the same owner is `409 conflict` |
| DELETE | `/service-account-categories/{id}` | `204`; `404 not_found` when the category is unknown or not owned by the caller, `409 conflict` ("category is not empty") while any service account still references it — accounts are never reassigned or deleted |

---

## 7. Analytics

`GET /api/analytics/overview?namespace=` (auth optional; scoped to what the
caller may read)

```json
{
  "total_size": 0,
  "unique_size": 0,
  "shared_size": 0,
  "shared_percentage": 0.0,
  "blob_count": 0,
  "manifest_count": 0,
  "repository_count": 0,
  "tag_count": 0,
  "pull_count": 0,
  "pull_count_30d": 0,
  "largest_tags": [],
  "disk_usage_by_repository": [],
  "pulls_over_time": [],
  "top_repositories": []
}
```

```
DiskUsageEntry   { repository, size, unique_size }
PullsOverTime    { date, pulls }
TopRepository    { repository, pulls }
```

`shared_percentage = shared_size / total_size * 100` (0 when total is 0).
`disk_usage_by_repository` and `largest_tags` are ordered descending.

---

## 8. Activity & dashboard

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/activity` | optional | public activity feed |
| GET | `/activity/me` | required | the caller's activity |
| GET | `/dashboard` | required | own repositories + timeline + counters |

```
ActivityEntry { id, kind, summary, actor: UserSummary|null, namespace,
                repository, metadata, created_at }
Dashboard     { repositories: RepositorySummary[],
                activity: ActivityEntry[],
                stats: { repository_count, tag_count, total_size,
                         pull_count_30d } }
```

Activity kinds include `user.registered`, `namespace.created`,
`repository.created`, `tag.pushed`, `tag.deleted`, `manifest.deleted`,
`permission.granted`, `permission.revoked`, `service_account.created`.

---

## 9. App passwords

Per-account registry credentials for human users. The plaintext token
(`lhp_…`) is returned once; only a SHA-256 hash plus the first and last three
characters are stored. See `docs/AUTH.md` for the full model.

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/app-passwords` | required | caller's app passwords |
| POST | `/app-passwords` | required | create `{name, category_id?}`; token returned **once** |
| PATCH | `/app-passwords/{id}` | required | set/clear the category |
| POST | `/app-passwords/{id}/token` | required | rotate; new token returned once |
| DELETE | `/app-passwords/{id}` | required | delete |
| GET | `/app-password-categories` | required | caller's categories with counts |
| POST | `/app-password-categories` | required | create a category |
| DELETE | `/app-password-categories/{id}` | required | delete an empty category |

```
AppPassword         { id, name, category_id: number|null, token_prefix,
                      token_suffix, created_at, last_used_at }
CreatedAppPassword  { app_password: AppPassword, token: string }
CreateAppPassword   { name: string, category_id?: number|null }
UpdateAppPassword   { category_id: number|null }
AppPasswordCategory { id, name, password_count }
```

Names are unique per user. An app password authenticates over Basic auth and
bypasses TOTP, so it is the credential to use for `docker login` once 2FA is
enabled.

`PATCH /api/app-passwords/{id}` requires the `category_id` key: `null` clears
the category, a number assigns one, and a body without the key is
`400 bad_request`. The response is the full `AppPassword`. A category that does
not exist or belongs to another user is `404 not_found` ("category not found"),
here and on creation alike. `POST /api/app-passwords` accepts an optional
`category_id`; it is validated before the credential is created, and a failed
assignment rolls the credential back so no half-configured secret is returned.

Categories are owner-scoped:

| Method | Path | Result |
|---|---|---|
| GET | `/app-password-categories` | `200` bare array `[{ id, name, password_count }]`, ordered by `name` (`COLLATE NOCASE`); `password_count` counts only the caller's app passwords in that category |
| POST | `/app-password-categories` | `201 { id, name, password_count: 0 }`; the name is trimmed, empty or > 40 characters is `400 bad_request`, a duplicate (case-insensitive) name for the same owner is `409 conflict` |
| DELETE | `/app-password-categories/{id}` | `204`; `404 not_found` when the category is unknown or not owned by the caller, `409 conflict` ("category is not empty") while any app password still references it — credentials are never reassigned or deleted |

---

## 10. Two-factor authentication

All endpoints require a web session and live under `/api/auth`. Full behaviour
is in `docs/AUTH.md`.

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/auth/2fa` | required | `{enabled, backup_codes_remaining}` |
| POST | `/auth/2fa/setup` | required | returns `{secret, otpauth_uri, backup_codes:[…8]}` |
| POST | `/auth/2fa/enable` | required | confirm `{code}`; revokes other sessions |
| POST | `/auth/2fa/disable` | required | `{password, code}`; clears the factor |
| POST | `/auth/2fa/backup-codes` | required | reissue `{code}` → `{backup_codes:[…8]}` |
| POST | `/auth/login/2fa` | none | `{mfa_token, code}` → `{user, refresh_token}` + cookie |

```
TwoFactorStatus { enabled, backup_codes_remaining }
TwoFactorSetup  { secret, otpauth_uri, backup_codes: string[] }
UserView        { id, username, email, first_name, last_name, email_verified,
                  has_password, is_admin, avatar_url, avatar_hash, theme,
                  created_at }
AuthResponse    { user: UserView, refresh_token }
```

`UserView` is the authenticated user object returned by `/auth/login`,
`/auth/login/2fa`, `/auth/register` and `/auth/me`. Its `avatar_hash` is the
lowercase hex SHA-256 of the trimmed, lowercased e-mail (the public Libravatar
key), with the same semantics as `UserSummary`/`UserProfile` in §1: it lets the
browser render the signed-in user's avatar without using the e-mail for that
purpose. `email` is retained for account management. `has_password` is `false`
for accounts provisioned through OpenID Connect (and for any account whose
password hash is not a valid PHC string); the web UI hides the password tab for
those accounts and `POST /auth/change-password` and `POST /auth/reset-password`
answer `400 password_not_set`, while `POST /auth/forgot-password` stays `202`
but sends nothing.

When 2FA is enabled, `POST /api/auth/login` without a `code` returns
`{ two_factor_required: true, mfa_token }` and no cookie; the client then calls
`/auth/login/2fa`.

---

## 11. Health

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/healthz` | none | liveness |
| GET | `/api/health` | none | liveness (JSON) |

---

## 12. Registry token endpoint

| Method | Path | Auth | Description |
|---|---|---|---|
| GET, POST | `/auth/token` | optional (Basic) | registry bearer-token service |

Public. `GET` reads the query string; `POST` reads a form-encoded body and any
query string. The access-token cookie is ignored. Credentials come from an
`Authorization: Basic` header or, for `grant_type=password`, from the body.
`grant_type=refresh_token` must be sent in a POST body; a GET carrying it is
rejected with `invalid_request`.

Parameters:

| Name | Meaning |
|---|---|
| `service` | service name from the registry challenge; accepted, not validated |
| `scope` | repeatable and space-joined; `repository:<name>:pull[,push]` or `registry:catalog:*` |
| `client_id` | client identifier recorded with an issued refresh token |
| `account` | account name supplied by the client; accepted |
| `offline_token` | request a refresh token; empty, `1`, `true` or `yes` |
| `access_type` | `offline` requests a refresh token when `offline_token` is absent |
| `grant_type` | `password` or `refresh_token` |
| `refresh_token` | required with `grant_type=refresh_token`, which must be a POST |
| `username`, `password` | required with `grant_type=password` when no Basic header is sent |

Response:

```json
{
  "token": "<jwt>",
  "access_token": "<jwt>",
  "expires_in": 300,
  "issued_at": "<rfc3339>"
}
```

`token` and `access_token` are the same HS256 registry bearer JWT. `expires_in`
is `REGISTRY_TOKEN_TTL_SECS` (default 300). `issued_at` is an RFC 3339
timestamp. A `refresh_token` field is added only on an authenticated offline
issuance; it is the stable value `docker login` stores as `identitytoken`. A
`grant_type=refresh_token` response never contains `refresh_token`, because the
secret does not rotate. No credentials yields an anonymous token. See
`docs/AUTH.md` §9 and §10 for the token claims and the offline-token model.

Request-validation failures return HTTP `400` with
`{"error": "...", "error_description": "..."}`:

| `error` | Trigger |
|---|---|
| `invalid_request` | `grant_type=refresh_token` without `refresh_token`, or sent as a GET; `grant_type=password` without `username`/`password` |
| `invalid_grant` | wrong `username`/`password` under `grant_type=password` |
| `unsupported_grant_type` | `grant_type` other than `password` or `refresh_token` |

A rejected refresh redemption (unknown, expired or revoked refresh token) is
answered `401` with the OAuth2 body `{"error":"invalid_grant",...}` and a
`WWW-Authenticate: Basic realm="Lighthouse Registry"` header, so the client
prompts for credentials again.

A request carrying Basic credentials that do not authenticate is also answered
`401` with a `WWW-Authenticate: Basic realm="Lighthouse Registry"` header, but
with the control-plane envelope
`{"error":{"code":"unauthorized","message":"authentication required"}}`.

---

## 13. OpenID Connect

Provider sign-in uses the authorization-code flow; the browser is redirected,
so these endpoints are normally reached by navigation rather than `fetch`.
Full behaviour is in [`OIDC.md`](OIDC.md).

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/auth/config` | none | `{local_login_enabled, registration_enabled, anonymous_access_enabled, providers:[{id, display_name, login_url}]}` (also `/auth/oidc/providers`) |
| GET | `/auth/oidc/{provider}/login?return_to=/path` | none | `303` to the provider's authorization endpoint |
| GET | `/auth/oidc/{provider}/callback` | none | code exchange + ID-token verification; `303` to `/oidc/callback?ticket=…` (or `/login?oidc_error=…`) and sets the access cookie |
| POST | `/auth/oidc/complete` | none | `{ticket}` → `{user, refresh_token}`, mirroring `/auth/login` |
| GET | `/auth/oidc/identities` | required | `{identities:[{provider, email, last_login_at}]}` |

`registration_enabled` is false whenever `LOCAL_LOGIN_ENABLED=false`;
`POST /auth/login`, `/auth/login/2fa` and `/auth/register` then answer `403`
with `local_login_disabled` / `registration_disabled`.

When `ANONYMOUS_ACCESS_ENABLED=false`, every other `/api` route answers `401
unauthorized` for an anonymous caller; only the sign-in, registration,
password-recovery, captcha, registry-token and public-config routes above stay
reachable. OCI `/v2` authorization likewise grants anonymous callers nothing,
so `docker login` is required before any pull.

---

## 14. Administration

Every route below requires a signed-in account with `users.is_admin = 1`. The
backend `Admin` extractor rejects anonymous callers, registry bearer tokens and
app-password credentials with `403 forbidden`. Responses carry
`Cache-Control: no-store`.

List endpoints accept `page` and `per_page` and return
`{ "items": [...], "total": n, "page": n, "per_page": n }`.

| Method | Path | Description |
|---|---|---|
| GET | `/admin/overview` | instance counts, storage, 24-hour traffic, runtime, last GC, recent tasks and audit |
| GET | `/admin/system` | read-only effective configuration (secrets masked) |
| GET | `/admin/users` | `?q=&filter=admin\|unverified\|passwordless\|two_factor\|disabled\|active&sort=created\|username\|last_login\|repositories` |
| GET | `/admin/users/export` | CSV of the same filtered directory |
| POST | `/admin/users` | create a user even when registration is disabled |
| GET | `/admin/users/{id}` | profile, security, OIDC identities/grants, namespaces, credentials, sessions, activity |
| PATCH | `/admin/users/{id}` | edit profile/e-mail/verification/admin flag; usernames are immutable |
| DELETE | `/admin/users/{id}` | body `{confirm: username}`; cascades owned content |
| POST | `/admin/users/{id}/disable` | body `{confirm: username, reason?}` |
| POST | `/admin/users/{id}/enable` | reinstate the account |
| POST | `/admin/users/{id}/password-reset` | `{mode: link\|email\|temporary, password?, must_change?}` |
| POST | `/admin/users/{id}/password` | `{password: string\|null, must_change?}`; `null` removes the password |
| POST | `/admin/users/{id}/email/verify` | mark verified |
| POST | `/admin/users/{id}/email/resend` | send a fresh verification link |
| POST | `/admin/users/{id}/two-factor/reset` | clear TOTP enrolment and backup codes |
| POST | `/admin/users/{id}/sessions/revoke` | revoke every session and registry refresh token |
| DELETE | `/admin/users/{id}/sessions/{session_id}` | revoke one session |
| DELETE | `/admin/users/{id}/app-passwords/{id}` | revoke an app password |
| DELETE | `/admin/users/{id}/service-accounts/{id}` | delete a service account |
| DELETE | `/admin/users/{id}/oidc-identities/{id}` | unlink an identity |
| GET | `/admin/namespaces` | `?q=&kind=user\|workspace` |
| GET | `/admin/namespaces/{id}` | members and repositories |
| PATCH | `/admin/namespaces/{id}` | description and visibility |
| DELETE | `/admin/namespaces/{id}` | body `{confirm: name}`; workspaces only |
| POST | `/admin/namespaces/{id}/members` | `{username, role}` |
| DELETE | `/admin/namespaces/{id}/members/{user_id}` | remove a member |
| POST | `/admin/namespaces/{id}/transfer` | `{username}`; workspaces only |
| GET | `/admin/repositories` | `?q=&namespace=&visibility=&hidden=&sort=updated\|name\|size` |
| GET | `/admin/repositories/export` | CSV of the filtered repository list |
| GET | `/admin/repositories/{id}` | repository detail and tags |
| PATCH | `/admin/repositories/{id}` | description, visibility, hidden |
| DELETE | `/admin/repositories/{id}` | body `{confirm: name}` |
| POST | `/admin/repositories/{id}/tags/delete` | `{tags: [...], confirm: name}` |
| GET | `/admin/app-passwords` | global app-password inventory |
| DELETE | `/admin/app-passwords/{id}` | revoke any app password |
| GET | `/admin/service-accounts` | global service-account inventory |
| DELETE | `/admin/service-accounts/{id}` | delete any service account |
| GET | `/admin/tasks` | task history; `?limit=` |
| POST | `/admin/tasks` | `{kind, params}` → `202` task |
| GET | `/admin/tasks/{id}` | task status, result or error |
| GET | `/admin/audit` | administrator actions |
| GET | `/admin/login-events` | global sign-in history |
| GET | `/admin/registry-events` | global registry operation log |

Task kinds and the suspension semantics are documented in
[`ADMIN.md`](ADMIN.md).

### Admin error codes

| Code | Status | Trigger |
|---|---|---|
| `forbidden` | 403 | caller is not an active administrator |
| `account_disabled` | 403 | sign-in or token refresh for a suspended account |
| `confirmation_mismatch` | 400 | destructive request without the target name |
| `password_not_set` | 400 | reset link requested for an SSO-only account |
| `email_taken` | 409 | e-mail already belongs to another account |
| `email_already_verified` | 400 | resend verification for a verified address |
| `conflict` | 409 | duplicate task/resource state |
