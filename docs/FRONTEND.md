# Lighthouse — Frontend

The control plane is a Vite + React + TypeScript single-page app styled with
Tailwind CSS v4 using the **Primer (GitHub)** design system. It is built to
`frontend/dist` and served as static files by the Rust binary in production.

This document describes the structure, theming, API layer and conventions. It is
the reference for the next wave of pages.

---

## 1. Tooling & commands

| Concern | Choice |
|---|---|
| Bundler | Vite 8 |
| Language | TypeScript 6 (`tsc -b`, project references) |
| UI | React 19 |
| Routing | `react-router-dom` 7 |
| Styling | Tailwind CSS v4 (`@tailwindcss/vite`, CSS-first config) |
| Validation | Valibot 1 |
| Icons | `@primer/octicons-react` |
| Captcha | `pow-captcha-react` |
| Charts | `recharts` (installed for the analytics page in a later wave) |
| Lint | `oxlint` |

```bash
cd frontend
bun install
bun run dev      # Vite dev server; proxies /api and /v2 to http://localhost:8080
bun run build    # tsc -b && vite build  →  frontend/dist
bun run lint     # oxlint
```

`vite.config.ts` registers the Tailwind plugin and proxies `/api` and `/v2` to
the backend so the httpOnly access cookie is issued on the Vite origin and sent
on every request during development.

---

## 2. Directory structure

```
frontend/
├── index.html              Theme-resolution bootstrap (no FOUC)
├── vite.config.ts          Tailwind plugin + /api & /v2 dev proxy
├── src/
│   ├── main.tsx            Providers + root render
│   ├── App.tsx             Route table
│   ├── index.css           Primer tokens + Tailwind @theme mapping
│   ├── api/
│   │   ├── schemas.ts      Valibot DTOs for docs/API.md & docs/AUTH.md
│   │   ├── client.ts       Typed fetch wrapper, refresh-on-401, ApiError
│   │   └── endpoints.ts    One typed binding per endpoint
│   ├── lib/
│   │   ├── theme-context.ts / theme.tsx    Theme context + provider
│   │   ├── auth-context.ts / auth.tsx      Auth context + provider
│   │   ├── paths.ts        URL/route encoding + nested-repo route parsing
│   │   ├── format.ts       bytes / time / digest formatters
│   │   ├── forms.ts        Valibot → per-field errors
│   │   ├── auth-errors.ts  Server error code → human sentence
│   │   ├── useAsync.ts     Async loader with loading/error/reload
│   │   ├── ui.ts           Button/input/label class builders
│   │   └── cx.ts           Class-name joiner
│   ├── components/
│   │   ├── primitives/     Box, Button, Label, Table, Timeline, …
│   │   ├── AppShell.tsx    Header + main + footer layout route
│   │   ├── Header.tsx      Top navigation, search, avatar menu
│   │   ├── json-viewer/    Recursive collapsible JSON viewer
│   │   ├── CaptchaField.tsx
│   │   ├── ActivityTimeline.tsx
│   │   └── …
│   └── pages/              One component per route
└── public/
```

Components are colocated by role: generic primitives under
`components/primitives/`, feature widgets directly under `components/`, and
route components under `pages/`.

---

## 3. Theming

### Tokens

All colours are CSS custom properties prefixed `--lh-` and defined twice — on
`:root` (light) and `.dark` (dark) — in `src/index.css`. They are mapped into
Tailwind's theme with `@theme inline` so utilities such as `bg-canvas-default`,
`text-muted`, `border-border`, `text-success` and `bg-danger-subtle` follow the
active palette. Because `inline` keeps the utility pointing at the variable
(not a baked-in value), the `.dark` override works without `dark:` variants.

| Semantic token | Light | Dark |
|---|---|---|
| `canvas-default` | `#ffffff` | `#0d1117` |
| `canvas-subtle` | `#f6f8fa` | `#161b22` |
| `canvas-overlay` | `#ffffff` | `#161b22` |
| `foreground` | `#1f2328` | `#e6edf3` |
| `muted` | `#636c76` | `#848d97` |
| `border` | `#d0d7de` | `#30363d` |
| `accent` | `#0969da` | `#2f81f7` |
| `success` | `#1a7f37` | `#3fb950` |
| `attention` | `#9a6700` | `#d29922` |
| `danger` | `#d1242f` | `#f85149` |

Supporting tokens (`canvas-inset`, `border-muted`, `*-emphasis`, `*-subtle`,
`neutral-subtle`) are derived from the same Primer ramps. Typography uses the
Primer system stack (14px/1.5 body, `ui-monospace` for code); radii are 6px
(`rounded-md`) and 10px (`rounded-lg`); the soft shadow is `shadow-primer`
(`0 1px 0 rgba(27,31,35,0.04)`) and menus use `shadow-medium`. Focus is a 2px
accent outline applied globally on `:focus-visible`.

Reusable primitives live in `components/primitives/`: `Box`, `Button`
(default/primary/danger, plus `LinkButton`/`AnchorButton`), `Label`, `Table`,
`Timeline`, `CounterLabel`, `Avatar`, `TextInput`, `Flash`, `LoadingState`,
`EmptyState`, `ErrorState`.

### Preference resolution

`index.html` contains a tiny inline script that resolves the theme **before
first paint**, so there is no flash of the wrong palette. `src/lib/theme.tsx`
persists the choice to `localStorage` under `lighthouse.theme`, toggles
`class="dark"` on `<html>` and sets `color-scheme`.

Resolution order:

1. Stored `lighthouse.theme` (`light` / `dark`).
2. On first visit only, `prefers-color-scheme`.
3. The server-side `theme` from `GET /api/auth/me` once the session loads (the
   `AuthProvider` calls `setTheme(user.theme)`), which wins over 1–2.

Light is the default.

---

## 4. API layer

### `src/api/schemas.ts`

A Valibot schema per DTO in `docs/API.md` and `docs/AUTH.md`, with TypeScript
types derived via `v.InferOutput`. This includes every user/social, namespace,
repository, tag, platform, layer, permission, service-account, analytics,
activity, dashboard, pagination and auth DTO, plus request payloads and
form schemas. The page envelope is generated by `pageSchema(itemSchema)`.

### `src/api/client.ts`

`api.get/post/patch/delete(path, schema, body?)` plus `postVoid`, `deleteVoid`
and `raw` for non-JSON payloads.

- Every request sends `credentials: 'include'`. **The access token is an
  httpOnly cookie and is never read or stored in JS.**
- Every JSON response is parsed with `v.safeParse`; a shape mismatch throws an
  `ApiError` with code `invalid_response`.
- Failures are normalised from the `{ "error": { code, message } }` envelope
  into an `ApiError` carrying `status`, `code` and `message`.
- On `401`, a **single-flight** refresh (`refreshSession`) rotates the refresh
  token using the value in `localStorage` (`lighthouse.refresh_token`) and
  retries the original request once. Auth endpoints pass `retry: false`.

### `src/api/endpoints.ts`

One typed function per documented endpoint, grouped by section. Path builders in
`src/lib/paths.ts` encode **each** segment individually so nested repository
names (`alice/more/complicated/app`) and digests (`sha256:…`) survive intact.

---

## 5. Routing & nested repository paths

`src/App.tsx` mounts a single `AppShell` layout route. Routes:

| Path | Page |
|---|---|
| `/`, `/explore` | Explore / landing |
| `/login`, `/register` | Auth |
| `/verify-email`, `/forgot-password`, `/reset-password` | Auth flows |
| `/dashboard` | Dashboard (auth-gated by `RequireAuth`) |
| `/new` | New workspace (auth-gated); starts public, may be switched private before create |
| `/new/repository` | New repository before its first push (auth-gated): name, description and the public setting; defaults to the selected namespace's visibility |
| `/:namespace` | Namespace repositories; redirects (replace) to `/users/{username}` for user accounts — including private personal namespaces, where a 404 from the namespace endpoint falls back to the public profile endpoint to confirm the account |
| `/:namespace/*` | Repository, tag or layer (dispatched) — works for user, workspace and non-namespace repository paths |
| `/users/:username` | Profile; hosts the personal namespace's description + visibility settings when `is_self` |
| `/namespaces/:name/settings` | Workspace settings (general, members, delegations); redirects to `/users/{username}` for user accounts |

`AppShell` wraps every route in `AnonymousAccessGate`. When the deployment sets
`ANONYMOUS_ACCESS_ENABLED=false` it sends anonymous visitors to `/login` from
every page except the auth flow (`/login`, `/register`, `/forgot-password`,
`/reset-password`, `/verify-email`, `/oidc/callback`); with a sole provider and
no local login it navigates straight to that provider instead.

Repository names are variable-length, so a single `/:namespace/*` splat is
parsed by `parseRepositoryRoute` into one of three views: repository, `…/tags/:tag`
or `…/layers/:digest`. The last `tags`/`layers` segment before a single trailing
segment acts as the delimiter. A repository literally named `tags` at a deeper
path is an accepted ambiguity.

Static routes outrank `:namespace`, and the reserved first segments from
`docs/API.md` (`login`, `explore`, `dashboard`, …) never collide with a
namespace.

---

## 6. Conventions

- **No `any`, no `@ts-ignore`, no `as` casts.** Types come from Valibot
  inference; value parsers use `v.safeParse` and branch on `result.success`.
- **No non-null assertions on parsed data.** Guard with `if (!x) return …`.
- **Every async state is rendered explicitly** — `LoadingState`, `EmptyState`
  or `ErrorState`; there are no blank screens. Data loading goes through
  `useAsync(loader, key)`, which aborts in-flight requests and keeps the key in
  its internal state so loading is derived rather than set in an effect.
- **Responsive to ~768px**: tables live in horizontal-scroll containers, grids
  collapse, and the header search moves to its own row on small screens.
- **Accessibility**: inputs are labelled with hint/error wiring
  (`aria-describedby`, `aria-invalid`), interactive widgets use `aria-expanded` /
  `role="tablist"` / `role="menu"`, headings are semantic, and the shell has a
  skip-to-content link.

---

## 7. What this wave ships

Pages: Explore/landing, Login, Register, Verify e-mail, Forgot password, Reset
password, Dashboard (repositories + activity timeline + counters), New workspace,
New repository, Namespace
repositories, Repository detail (header, pull snippet, tag table with sizes /
platform badges / pull counts / delete), Tag detail (Layers / Manifest / Config
tabs with the recursive JSON viewer + layer table, defaulting to Layers, where a
config row's Browse button opens the Config tab), Layer browser (breadcrumbs,
directory listing, inline text preview, binary download, large-layer notice) and
a 404 page. The layer browser has four deep-linked tabs (`?tab=`) — Layer,
Aggregated, Diff and Aggregated Difference — mapped to the `single`,
`aggregate`, `diff` and `aggregate-diff` tree modes. The three non-`single`
modes read `?manifest=`; tag pages thread it from the platform detail that owns
each layer (falling back to the tag's own digest). Diff modes colour the name
and icon for `new`/`modified`/`removed` green/orange/red with a legend, strike
through removed files (not previewable), and preview files through the entry's
`source_digest` so aggregate previews read the owning layer. Switching tabs
resets the browsed path.

Auth uses `pow-captcha-react`; `GET /api/auth/captcha` decides whether the
widget is rendered (a `204` means captcha is disabled and nothing is shown).

Repository lists are sortable by name, size or last update (ascending or
descending) and paginated. The profile (`UserRepositories`) and workspace
(`NamespacePage`) tables sort **server-side** through
`GET /api/namespaces/{name}/repositories?sort=name|size|updated&order=asc|desc`
(default `updated`/`desc`), resetting to page 1 when the sort changes; their
headers use the shared `TableSortHeader` / `TableColumn.sortDirection` pair so
`aria-sort` tracks the active column. The dashboard ("Your repositories") and
Explore ("Repositories") payloads arrive whole, so they sort and paginate
**client-side** with `src/lib/repositorySort.ts` (dashboard 25 per page, Explore
12 per page, both reusing the same default directions). Explore has no table
headers, so it exposes a labelled `<select>` plus an ascending/descending toggle
and re-sorts/re-pages the filtered result after the search filter is applied.

## 8. Deferred to the next wave (and contract notes)

- **Analytics page** — `recharts` is installed but unused; the
  `/analytics/overview` binding is ready.
- **Profile pages / follows / heatmap**, **settings** (profile, theme, password,
  sessions, login history), **service accounts**, **permission management**,
  **tags-by-size**, **namespace/workspace management** and **repository
  settings** — schemas and endpoint bindings exist; the UI is not built.
- **Pull statistics UI** — `docs/API.md` describes `GET …/pulls?days=` but not
  its response body, so it is bound as opaque JSON and rendered nowhere yet.
- **Global repository search** — there is no cross-namespace repository search
  endpoint, so Explore lists the namespaces the caller can pull from and then
  fetches repositories for the first eight of them; a namespace-scoped report
  notes this.
- **Captcha transport** — `docs/AUTH.md` mounts `pow-captcha-axum` under
  `/api/auth/captcha` (`/challenge`, `/redeem`, …). `src/routes.rs` currently
  only implements `GET /api/auth/captcha`; the React widget targets the
  documented `/api/auth/captcha/` prefix, so enabling captcha requires mounting
  `captcha::service()` server-side. With `CAPTCHA_ENABLED=false` the `204`
  short-circuit skips the widget entirely.
- **DTO shape assumptions** where the contract is terse: `RepositorySummary.path`
  is treated as the fully-qualified path (`namespace/...`) with
  `repositoryRelativePath` tolerating a relative value; `UserProfile.namespace`
  is treated as a namespace name; `/namespaces`, `/namespaces/{name}/permissions`
  and `/users/search` follow the paginated-envelope convention.
- **Avatars** — every user avatar (profiles, user summaries and the signed-in
  auth user) resolves its Libravatar from the public `avatar_hash` (lowercase hex
  SHA-256 of the normalized e-mail; base URL from `VITE_LIBRAVATAR_BASE_URL`,
  default `https://seccdn.libravatar.org`) regardless of the viewer's auth state.
  An explicit `avatar_url` from the API takes priority when present, and initials
  are only the last-resort fallback when the image fails to load.

---

## 9. Wave 3 pages

Built on the frozen foundation. Routes are registered in `src/App.tsx`, the top
navigation and account menu gained entries, and new widgets live under
`src/components/`.

| Route | Page | Notes |
|---|---|---|
| `/analytics` | `AnalyticsPage` | `recharts` disk usage, largest tags, pulls over time and top repositories; headline counters; namespace filter |
| `/tags` | `TagCleanupPage` | sortable total/unique size, shared-storage bar, multi-select batch delete |
| `/users/:username` | `ProfilePage` | follow/unfollow, paginated followers/following, access-filtered repositories, rolling 52-week contribution heatmap; for the signed-in user it also hosts the personal namespace's description + public visibility settings (`NamespaceGeneralPanel`) |
| `/settings` | `SettingsPage` | profile, profile picture (Libravatar), sessions, login history, password, security (2FA), service accounts, app passwords |
| `/new` | `WorkspaceCreatePage` | live reserved/taken workspace-name validation |
| `/namespaces/:name/settings` | `NamespaceSettingsPage` | general settings, members, delegations |
| `/repositories/:namespace/*` | `RepositorySettingsRouteView` | repository `…/settings`: description/visibility, image delegations, delete image |

Service accounts (`ServiceAccountsPanel`) and app passwords
(`AppPasswordsPanel`) are tabs on `/settings`, not standalone routes; the active
tab is deep-linked through the `tab` query parameter (for example
`/settings?tab=service-accounts`).

### Service accounts

The panel is one bordered list grouped by **category**, not a stack of cards:

- **Toolbar.** A live search box (`type="search"`, keyboard-clearable) and a
  green **New service account** button (`variant="success"`). There is no
  always-visible create form; creation happens in a modal dialog.
- **Create dialog** (`CreateServiceAccountDialog` over the `Dialog` primitive).
  Name, description, optional category (including "Uncategorized"), the IP
  allowlist and the grants are all queued in the dialog and submitted as one
  atomic `POST /api/service-accounts` (`{ name, description?, category_id?,
  ip_ranges?, grants[] }`). Queued grant/IP rows render as list rows with a
  remove button, and each list keeps a trailing "implicit" add row; the target
  still typed in that trailing row is included on submit. A failing grant fails
  the whole creation, which surfaces as a `Flash` inside the dialog. On success
  the dialog closes, the list is re-fetched, every other account collapses, the
  new one expands and the page scrolls it to the vertical centre — the one-time
  token (`OneTimeToken`) renders *inside* that account's own expanded row, never
  above the list.
- **Rows** (`ServiceAccountCard`) are collapsed by default and one line tall:
  name, `token_prefix…token_suffix`, grant/IP summary, relative last use and a
  chevron. The expanded body holds the username, category, created date,
  description, the grants list and the IP allowlist (each ending in its implicit
  add row, with inline `Flash` errors) plus rotate/delete. Expanded state is
  panel-level (`expandedId`), so only one row is open at a time and it is
  deliberately not persisted.
- **Categories.** Every category section shows its name, a count (`n of m` while
  a search filters it) and a delete affordance that is only enabled when the
  category is empty — otherwise it renders as a disabled label with a title
  explaining it must be emptied first. A "New category" inline form at the foot
  of the list keeps freshly created empty categories visible, each with an
  "Add account" shortcut that prefills the dialog's category. Accounts with
  `category_id === null` appear in a trailing **Uncategorized** section, which is
  shown only when non-empty. The per-row category `<select>` PATCHes
  `/service-accounts/{id}` and reflects the result after reload.
- **Search** filters on account name, username, description, grant targets, IP
  ranges, category name and the literal word "uncategorized"; sections that
  still match stay visible, and an all-out filter shows
  `No service accounts match "<query>"`.

### App passwords

The app-passwords tab is structurally identical to the service-accounts tab and
shares its components' shape rather than its code: app passwords have no grants,
no IP allowlist, no description and no username, so a row only carries name,
`token_prefix…token_suffix`, category and the relative last-use time.

- **Toolbar.** The same `Box`/`BoxHeader` toolbar: a live search box
  (`type="search"`, no submit) and a green **New app password** button
  (`variant="success"`). The old always-visible "New app password" form is gone;
  creation happens in a modal dialog.
- **Create dialog** (`CreateAppPasswordDialog` over the `Dialog` primitive).
  Name (required, validated inline), an optional category select including
  "Uncategorized", and copy explaining that an app password lets `docker login`
  work without the account password or a two-factor code. It submits one
  `POST /api/app-passwords` (`{ name, category_id? }`); on success the dialog
  closes, the list is re-fetched, every other row collapses, the new one expands
  and the page scrolls it to the vertical centre.
- **Rows** (`AppPasswordCard`) are collapsed by default and one line tall:
  chevron, name, `token_prefix…token_suffix`, relative last use and a compact
  category `<select>`. The expanded body holds the category, created date and
  last use plus Regenerate/Delete (`ConfirmAction`) and inline `Flash` errors.
  Expansion is panel-level (`expandedId`), so only one row is open at a time.
- **Token in the row.** The one-time token (`OneTimeToken`) renders inside the
  expanded body of the row it belongs to, for both creation and regeneration;
  the panel keeps `scrollTargetRef` and scrolls via a `data-app-password="{id}"`
  attribute once the refreshed list has rendered (the same approach as
  `ServiceAccountsPanel`/`ServiceAccountCard`).
- **Categories.** Sections are headed by a `<h3>` with a `TagIcon` and a `Label`
  count pill (`n of m` while filtering), and each offers an "Add password"
  shortcut that prefills the dialog's category. A category's delete affordance is
  only enabled when it is empty — otherwise it is a disabled label with a `title`
  saying it must be emptied first. A "New category" inline form at the foot of
  the list creates categories (`409` reports a duplicate, `400` an empty or
  over-40-character name). App passwords with `category_id === null` appear in a
  trailing **Uncategorized** section shown only when non-empty. The per-row
  `<select>` PATCHes `/api/app-passwords/{id}` with `{ category_id }` and
  reflects the result after reload.
- **Search** filters live on name, token prefix/suffix, category name and the
  literal word "uncategorized"; sections that still match stay visible, and an
  all-out filter shows `No app passwords match "<query>"`.
- **Order.** Every section is sorted by name, case-insensitively
  (`localeCompare(..., { sensitivity: 'base' })`), matching service accounts.

Supporting components: `AnalyticsCharts`, `Heatmap`, `DelegationsPanel`,
`UserAutocomplete`, `MembersPanel`, `ServiceAccountCard`,
`CreateServiceAccountDialog`, `ServiceAccountRows`, `AppPasswordCard`,
`CreateAppPasswordDialog`, `TagSizeTable`,
`ConfirmAction`, `FormFields`, `Tabs`, `OneTimeToken`, `ProfileHeader`,
`ProfileSettingsForm`, `AvatarSettingsPanel`, `SessionsPanel`,
`LoginHistoryPanel`, `PasswordSettingsForm`, `FollowPanel`, `UserRepositories`,
`NamespaceGeneralPanel`, `RepositoryGeneralPanel`, `LibravatarAvatar`.

Primitives live in `src/components/primitives/`: `Box`, `Button` (`default`,
`primary`, `success`, `danger`), `Label`, `TextInput`, `Flash`, `Table`,
`Timeline`, `Avatar`, `CounterLabel`, `StateViews` and `Dialog` (portal modal:
`role="dialog"`/`aria-modal`, `aria-labelledby`, Escape and backdrop-to-close,
initial focus, Tab containment, body scroll lock). `src/lib/ui.ts` also exports
`compactInputClasses` for inline/list-row inputs — Tailwind orders same-property
utilities numerically, so `inputClasses('py-0')` silently loses to its own
`py-1.5`.

### Contract notes

- `src/api/endpoints.ts` and `src/api/schemas.ts` receive **append-only**
  additions: tolerant list bindings that accept either the documented page
  envelope or the bare array the shipped backend returns (`/users/search`,
  namespace members, namespace/repository permissions, service accounts,
  `/service-account-categories`, `/app-password-categories`), the
  session/login-history bindings, the single-grant service-account binding,
  `serviceAccountCategories` (list/create/remove),
  `serviceAccounts.updateCategory`, `appPasswordCategories` (list/create/remove)
  and `appPasswords.updateCategory`, the category fields on the service-account
  and app-password schemas and the wave-3 form schemas. No frozen binding is
  modified.
- `recharts` colours are read from the `--lh-*` tokens at runtime through a
  `MutationObserver` on the root class, so light and dark render without any
  hard-coded hex.
- Long repository names use a splat route (`/repositories/:namespace/*`); every
  segment is encoded individually with the shared path helpers.


---

## Administration pages (append-only)

The panel lives under `/admin` and reuses the standard primitives:

```
pages/admin/
├── AdminOverviewPage.tsx      counts, storage, recent tasks/audit
├── AdminUsersPage.tsx         directory, search/filter/pagination, create
├── AdminUserPage.tsx          detail tabs, password/2FA/session actions
├── AdminNamespacesPage.tsx    all namespaces + member/ownership dialog
├── AdminRepositoriesPage.tsx  all images + visibility/tag dialog
├── AdminCredentialsPage.tsx   global app-password/service-account inventory
├── AdminMaintenancePage.tsx   task cards, polling, history
├── AdminAuditPage.tsx         admin/sign-in/registry event tabs
└── AdminSystemPage.tsx        read-only effective configuration
components/admin/
├── AdminLayout.tsx            section nav + outlet
├── RequireAdmin.tsx           administrator route guard
├── AdminBits.tsx              task/account status labels
├── UserDialogs.tsx / UserTable.tsx
├── NamespaceAdminDialog.tsx / RepositoryAdminDialog.tsx
├── TaskPanels.tsx / AuditTables.tsx
```

Routes are declared before the `:namespace` catch-all in `App.tsx`.
`RequireAuth` redirects an account with `must_change_password` to
`/settings?tab=password&required=1` until the temporary password is replaced.
All admin responses are parsed through the schemas in `api/schemas.ts`; the
bindings live under the `admin` export in `api/endpoints.ts`.
