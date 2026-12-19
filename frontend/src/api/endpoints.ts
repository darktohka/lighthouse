/**
 * Typed bindings for every endpoint in `docs/API.md` and `docs/AUTH.md`.
 *
 * Pages call these instead of hand-writing paths, so encoding and schema
 * parsing stay in one place. Endpoints whose response shape is not described
 * by the contract are typed as opaque JSON and flagged in the doc comment.
 */
import * as v from 'valibot'

import { api, refreshSession, type RequestOptions } from './client'
import {
  activityEntrySchema,
  adminAuditEntrySchema,
  adminCredentialAppPasswordSchema,
  adminCredentialServiceAccountSchema,
  adminLoginEventSchema,
  adminNamespaceDetailSchema,
  adminNamespaceListItemSchema,
  adminOverviewSchema,
  adminPasswordResetResultSchema,
  adminRegistryEventSchema,
  adminRepositoryDetailSchema,
  adminRepositoryListItemSchema,
  adminResendVerificationResultSchema,
  adminSetPasswordResultSchema,
  adminSystemSchema,
  adminTaskListSchema,
  adminTaskSchema,
  adminUserDetailSchema,
  adminUserListItemSchema,
  adminUserResponseSchema,
  analyticsOverviewSchema,
  appPasswordCategorySchema,
  appPasswordSchema,
  authConfigSchema,
  backupCodesResponseSchema,
  batchDeleteResultSchema,
  captchaChallengeSchema,
  createdAppPasswordSchema,
  createdServiceAccountSchema,
  dashboardSchema,
  heatmapSchema,
  jsonObjectSchema,
  layerReferenceSchema,
  layerTreeSchema,
  loginResponseSchema,
  loginResultSchema,
  meResponseSchema,
  namespaceMemberSchema,
  namespaceSchema,
  pageSchema,
  publicPermissionSchema,
  registerResponseSchema,
  repositoryDetailSchema,
  repositorySummarySchema,
  resetPasswordResponseSchema,
  serviceAccountCategorySchema,
  serviceAccountIpRangeSchema,
  serviceAccountSchema,
  tagDetailSchema,
  tagSizeEntrySchema,
  tagSummarySchema,
  twoFactorEnabledSchema,
  twoFactorSetupSchema,
  twoFactorStatusSchema,
  twoFactorVerifiedSchema,
  userProfileSchema,
  userSummarySchema,
  verifyEmailResponseSchema,
  type CreateAppPassword,
  type CreateAppPasswordCategory,
  type CreateGrant,
  type CreateNamespace,
  type CreateRepository,
  type CreateServiceAccount,
  type CreateServiceAccountCategory,
  type CreateServiceAccountGrant,
  type CreateServiceAccountIpRange,
  type ForgotPasswordRequest,
  type AdminCreateUser,
  type AdminUpdateUser,
  type LoginRequest,
  type RegisterRequest,
  type ResetPasswordRequest,
  type UpdateAppPasswordCategory,
  type UpdateProfile,
  type UpdateRepository,
  type UpdateServiceAccountCategory,
} from './schemas'
import {
  blobApiPath,
  buildQuery,
  namespaceApiPath,
  repositoryApiPath,
  tagApiPath,
} from '../lib/paths'
import type { RepositoryOrder, RepositorySort } from '../lib/repositorySort'
import type { TagOrder, TagSort } from '../lib/tagSort'

const namespacePageSchema = pageSchema(namespaceSchema)
const repositoryPageSchema = pageSchema(repositorySummarySchema)
const tagPageSchema = pageSchema(tagSummarySchema)
const tagSizePageSchema = pageSchema(tagSizeEntrySchema)
const activityPageSchema = pageSchema(activityEntrySchema)
const userPageSchema = pageSchema(userSummarySchema)
const memberPageSchema = pageSchema(namespaceMemberSchema)
const permissionPageSchema = pageSchema(publicPermissionSchema)

// ---------------------------------------------------------------------------
// Auth (AUTH.md §4)
// ---------------------------------------------------------------------------

export const auth = {
  config(options?: RequestOptions) {
    return api.get('/auth/config', authConfigSchema, {
      ...options,
      retry: false,
    })
  },

  oidcComplete(ticket: string, options?: RequestOptions) {
    return api.post(
      '/auth/oidc/complete',
      loginResponseSchema,
      { ticket },
      { ...options, retry: false },
    )
  },

  login(body: LoginRequest, options?: RequestOptions) {
    return api.post('/auth/login', loginResultSchema, body, {
      ...options,
      retry: false,
    })
  },

  loginTwoFactor(mfaToken: string, code: string, options?: RequestOptions) {
    return api.post(
      '/auth/login/2fa',
      loginResponseSchema,
      { mfa_token: mfaToken, code },
      { ...options, retry: false },
    )
  },

  register(body: RegisterRequest, options?: RequestOptions) {
    return api.post('/auth/register', registerResponseSchema, body, {
      ...options,
      retry: false,
    })
  },

  logout(refreshToken?: string) {
    return api.postVoid(
      '/auth/logout',
      refreshToken ? { refresh_token: refreshToken } : {},
    )
  },

  refresh: refreshSession,

  me(options?: RequestOptions) {
    return api.get('/auth/me', meResponseSchema, options)
  },

  /**
   * Probes whether the proof-of-work captcha is enabled. `204` means disabled
   * (see `docs/AUTH.md` §5); anything else means the widget must solve a
   * challenge via `pow-captcha-react` before form submission.
   */
  async captchaEnabled(options?: RequestOptions): Promise<boolean> {
    const response = await api.raw('/auth/captcha', options)
    if (response.status === 204) return false
    // Parse the descriptor defensively; a malformed body still means "enabled".
    const parsed = v.safeParse(captchaChallengeSchema, await response.json())
    return Boolean(parsed)
  },

  verifyEmail(token: string) {
    return api.post(
      '/auth/verify-email',
      verifyEmailResponseSchema,
      { token },
      { retry: false },
    )
  },

  resendVerification(email: string) {
    return api.postVoid('/auth/resend-verification', { email }, { retry: false })
  },

  forgotPassword(body: ForgotPasswordRequest) {
    return api.postVoid('/auth/forgot-password', body, { retry: false })
  },

  resetPassword(body: ResetPasswordRequest) {
    return api.post(
      '/auth/reset-password',
      resetPasswordResponseSchema,
      body,
      { retry: false },
    )
  },

  changePassword(currentPassword: string, newPassword: string) {
    return api.postVoid('/auth/change-password', {
      current_password: currentPassword,
      new_password: newPassword,
    })
  },

  twoFactorStatus(options?: RequestOptions) {
    return api.get('/auth/2fa', twoFactorStatusSchema, options)
  },

  twoFactorSetup() {
    return api.post('/auth/2fa/setup', twoFactorSetupSchema)
  },

  twoFactorVerify(code: string) {
    return api.post('/auth/2fa/verify', twoFactorVerifiedSchema, { code })
  },

  twoFactorEnable() {
    return api.post('/auth/2fa/enable', twoFactorEnabledSchema)
  },

  twoFactorDisable(password: string, code: string) {
    return api.post(
      '/auth/2fa/disable',
      twoFactorEnabledSchema,
      { password, code },
      { retry: false },
    )
  },

  twoFactorBackupCodes(code: string) {
    return api.post(
      '/auth/2fa/backup-codes',
      backupCodesResponseSchema,
      { code },
      { retry: false },
    )
  },
}

// ---------------------------------------------------------------------------
// App passwords (AUTH.md §4)
// ---------------------------------------------------------------------------

export const appPasswords = {
  list(options?: RequestOptions) {
    return api.get('/app-passwords', v.array(appPasswordSchema), options)
  },

  create(body: CreateAppPassword) {
    return api.post('/app-passwords', createdAppPasswordSchema, body)
  },

  rotate(id: number) {
    return api.post(`/app-passwords/${id}/token`, createdAppPasswordSchema)
  },

  updateCategory(id: number, body: UpdateAppPasswordCategory) {
    return api.patch(`/app-passwords/${id}`, appPasswordSchema, body)
  },

  remove(id: number) {
    return api.deleteVoid(`/app-passwords/${id}`)
  },
}

/**
 * Categories group app passwords. `GET` answers either a bare array (what the
 * backend ships today) or the documented page envelope; both normalize to a
 * plain array, ordered by name. Mirrors `serviceAccountCategories`.
 */
const appPasswordCategoryListSchema = v.union([
  v.array(appPasswordCategorySchema),
  pageSchema(appPasswordCategorySchema),
])

export const appPasswordCategories = {
  list(options?: RequestOptions) {
    return api
      .get('/app-password-categories', appPasswordCategoryListSchema, options)
      .then((value) => (Array.isArray(value) ? value : value.items))
  },

  create(body: CreateAppPasswordCategory) {
    return api.post(
      '/app-password-categories',
      appPasswordCategorySchema,
      body,
    )
  },

  remove(id: number) {
    return api.deleteVoid(`/app-password-categories/${id}`)
  },
}

// ---------------------------------------------------------------------------
// Users & social (API.md §1)
// ---------------------------------------------------------------------------

export const users = {
  profile(username: string, options?: RequestOptions) {
    return api.get(`/users/${encodeURIComponent(username)}`, userProfileSchema, options)
  },

  updateMe(body: UpdateProfile) {
    return api.patch('/users/me', userProfileSchema, body)
  },

  heatmap(username: string, end?: string, options?: RequestOptions) {
    return api.get(
      `/users/${encodeURIComponent(username)}/heatmap${buildQuery({ end })}`,
      heatmapSchema,
      options,
    )
  },

  followers(username: string, page = 1, perPage = 25, options?: RequestOptions) {
    return api.get(
      `/users/${encodeURIComponent(username)}/followers${buildQuery({ page, per_page: perPage })}`,
      userPageSchema,
      options,
    )
  },

  following(username: string, page = 1, perPage = 25, options?: RequestOptions) {
    return api.get(
      `/users/${encodeURIComponent(username)}/following${buildQuery({ page, per_page: perPage })}`,
      userPageSchema,
      options,
    )
  },

  follow(username: string) {
    return api.postVoid(`/users/${encodeURIComponent(username)}/follow`)
  },

  unfollow(username: string) {
    return api.deleteVoid(`/users/${encodeURIComponent(username)}/follow`)
  },

  search(query: string, limit = 8, options?: RequestOptions) {
    return api.get(
      `/users/search${buildQuery({ q: query, limit })}`,
      userPageSchema,
      options,
    )
  },
}

// ---------------------------------------------------------------------------
// Namespaces (API.md §2)
// ---------------------------------------------------------------------------

export const namespaces = {
  list(page = 1, perPage = 25, options?: RequestOptions) {
    return api.get(
      `/namespaces${buildQuery({ page, per_page: perPage })}`,
      namespacePageSchema,
      options,
    )
  },

  create(body: CreateNamespace) {
    return api.post('/namespaces', namespaceSchema, body)
  },

  detail(name: string, options?: RequestOptions) {
    return api.get(namespaceApiPath(name), namespaceSchema, options)
  },

  update(name: string, body: { description?: string; is_public?: boolean }) {
    return api.patch(namespaceApiPath(name), namespaceSchema, body)
  },

  remove(name: string) {
    return api.deleteVoid(namespaceApiPath(name))
  },

  members(name: string, page = 1, perPage = 25, options?: RequestOptions) {
    return api.get(
      `${namespaceApiPath(name)}/members${buildQuery({ page, per_page: perPage })}`,
      memberPageSchema,
      options,
    )
  },

  addMember(name: string, username: string, role: 'admin' | 'member') {
    return api.post(`${namespaceApiPath(name)}/members`, namespaceMemberSchema, {
      username,
      role,
    })
  },

  removeMember(name: string, username: string) {
    return api.deleteVoid(
      `${namespaceApiPath(name)}/members/${encodeURIComponent(username)}`,
    )
  },
}

// ---------------------------------------------------------------------------
// Repositories & tags (API.md §3)
// ---------------------------------------------------------------------------

export const repositories = {
  list(
    namespace: string,
    page = 1,
    perPage = 25,
    params?: { sort?: RepositorySort; order?: RepositoryOrder },
    options?: RequestOptions,
  ) {
    return api.get(
      `${namespaceApiPath(namespace)}/repositories${buildQuery({
        page,
        per_page: perPage,
        sort: params?.sort,
        order: params?.order,
      })}`,
      repositoryPageSchema,
      options,
    )
  },

  detail(namespace: string, repo: string, options?: RequestOptions) {
    return api.get(repositoryApiPath(namespace, repo), repositoryDetailSchema, options)
  },

  create(namespace: string, body: CreateRepository) {
    return api.post(
      `${namespaceApiPath(namespace)}/repositories`,
      repositoryDetailSchema,
      body,
    )
  },

  update(namespace: string, repo: string, body: UpdateRepository) {
    return api.patch(repositoryApiPath(namespace, repo), repositoryDetailSchema, body)
  },

  remove(namespace: string, repo: string) {
    return api.deleteVoid(repositoryApiPath(namespace, repo))
  },

  tags(
    namespace: string,
    repo: string,
    page = 1,
    perPage = 25,
    params?: {
      sort?: TagSort
      order?: TagOrder
      /** Regular expression the tag name must match. */
      regex?: string
      /** Invert `regex`: return tags whose name does *not* match. */
      exclude?: boolean
    },
    options?: RequestOptions,
  ) {
    return api.get(
      `${repositoryApiPath(namespace, repo)}/tags${buildQuery({
        page,
        per_page: perPage,
        sort: params?.sort,
        order: params?.order,
        regex: params?.regex,
        exclude: params?.exclude || undefined,
      })}`,
      tagPageSchema,
      options,
    )
  },

  tag(namespace: string, repo: string, tag: string, options?: RequestOptions) {
    return api.get(tagApiPath(namespace, repo, tag), tagDetailSchema, options)
  },

  deleteTag(namespace: string, repo: string, tag: string) {
    return api.deleteVoid(tagApiPath(namespace, repo, tag))
  },

  batchDeleteTags(namespace: string, repo: string, tags: string[]) {
    return api.post(
      `${repositoryApiPath(namespace, repo)}/tags/batch-delete`,
      batchDeleteResultSchema,
      { tags },
    )
  },

  /**
   * `GET /repositories/{namespace}/{*repo}/pulls?days=` - API.md describes the
   * endpoint but not its response body, so it is bound as opaque JSON until the
   * contract is firmed up. The pull-statistics UI is deferred to the next wave.
   */
  pulls(namespace: string, repo: string, days = 30, options?: RequestOptions) {
    return api.get(
      `${repositoryApiPath(namespace, repo)}/pulls${buildQuery({ days })}`,
      jsonObjectSchema,
      options,
    )
  },
}

export const tags = {
  ranked(
    sort: 'total_size' | 'unique_size',
    order: 'asc' | 'desc',
    namespace: string | undefined,
    page = 1,
    perPage = 25,
    options?: RequestOptions,
  ) {
    return api.get(
      `/tags${buildQuery({ sort, order, namespace, page, per_page: perPage })}`,
      tagSizePageSchema,
      options,
    )
  },

  batchDelete(items: Array<{ repository: string; tag: string }>) {
    return api.post('/tags/batch-delete', batchDeleteResultSchema, { items })
  },
}

// ---------------------------------------------------------------------------
// Manifest & layer browsing (API.md §4)
// ---------------------------------------------------------------------------

export const manifests = {
  raw(namespace: string, repo: string, digest: string, options?: RequestOptions) {
    return api.get(
      `${repositoryApiPath(namespace, repo)}/manifests/${encodeURIComponent(digest)}`,
      jsonObjectSchema,
      options,
    )
  },

  references(namespace: string, repo: string, digest: string, options?: RequestOptions) {
    return api.get(
      `${repositoryApiPath(namespace, repo)}/manifests/${encodeURIComponent(digest)}/references`,
      v.array(layerReferenceSchema),
      options,
    )
  },
}

export const blobs = {
  json(digest: string, options?: RequestOptions) {
    return api.get(blobApiPath(digest, '/json'), jsonObjectSchema, options)
  },

  /** Raw bytes as a `Response` (used for text previews and downloads). */
  raw(digest: string, options?: RequestOptions) {
    return api.raw(blobApiPath(digest), options)
  },
}

export type LayerTreeMode = 'single' | 'aggregate' | 'diff' | 'aggregate-diff'

export type LayerTreeQuery = {
  path?: string
  mode?: LayerTreeMode
  /** Image manifest digest; required by every mode other than `single`. */
  manifest?: string
}

export const layers = {
  tree(
    namespace: string,
    repo: string,
    digest: string,
    query: LayerTreeQuery,
    options?: RequestOptions,
  ) {
    return api.get(
      `${repositoryApiPath(namespace, repo)}/layers/${encodeURIComponent(digest)}/tree${buildQuery({
        path: query.path,
        mode: query.mode,
        manifest: query.manifest,
      })}`,
      layerTreeSchema,
      options,
    )
  },

  layerFilePath(namespace: string, repo: string, digest: string, path: string) {
    return `${repositoryApiPath(namespace, repo)}/layers/${encodeURIComponent(digest)}/file${buildQuery({ path })}`
  },

  layerDownloadPath(namespace: string, repo: string, digest: string) {
    return `${repositoryApiPath(namespace, repo)}/layers/${encodeURIComponent(digest)}/download`
  },

  file(
    namespace: string,
    repo: string,
    digest: string,
    path: string,
    options?: RequestOptions,
  ) {
    return api.raw(layers.layerFilePath(namespace, repo, digest, path), options)
  },
}

// ---------------------------------------------------------------------------
// Permissions (API.md §5)
// ---------------------------------------------------------------------------

export const permissions = {
  onNamespace(name: string, options?: RequestOptions) {
    return api.get(
      `${namespaceApiPath(name)}/permissions`,
      permissionPageSchema,
      options,
    )
  },

  addToNamespace(name: string, body: CreateGrant) {
    return api.post(
      `${namespaceApiPath(name)}/permissions`,
      publicPermissionSchema,
      body,
    )
  },

  revokeOnNamespace(name: string, id: number) {
    return api.deleteVoid(`${namespaceApiPath(name)}/permissions/${id}`)
  },

  onRepository(namespace: string, repo: string, options?: RequestOptions) {
    return api.get(
      `${repositoryApiPath(namespace, repo)}/permissions`,
      permissionPageSchema,
      options,
    )
  },

  addToRepository(namespace: string, repo: string, body: CreateGrant) {
    return api.post(
      `${repositoryApiPath(namespace, repo)}/permissions`,
      publicPermissionSchema,
      body,
    )
  },

  revokeOnRepository(namespace: string, repo: string, id: number) {
    return api.deleteVoid(`${repositoryApiPath(namespace, repo)}/permissions/${id}`)
  },
}

// ---------------------------------------------------------------------------
// Service accounts (API.md §6)
// ---------------------------------------------------------------------------

export const serviceAccounts = {
  list(options?: RequestOptions) {
    return api.get('/service-accounts', pageSchema(serviceAccountSchema), options)
  },

  create(body: CreateServiceAccount) {
    return api.post('/service-accounts', createdServiceAccountSchema, body)
  },

  detail(id: number, options?: RequestOptions) {
    return api.get(`/service-accounts/${id}`, serviceAccountSchema, options)
  },

  remove(id: number) {
    return api.deleteVoid(`/service-accounts/${id}`)
  },

  rotate(id: number) {
    return api.post(`/service-accounts/${id}/token`, createdServiceAccountSchema)
  },

  addGrant(id: number, body: CreateServiceAccountGrant) {
    return api.post(`/service-accounts/${id}/grants`, serviceAccountSchema, body)
  },

  removeGrant(id: number, grantId: number) {
    return api.deleteVoid(`/service-accounts/${id}/grants/${grantId}`)
  },

  addIpRange(id: number, body: CreateServiceAccountIpRange) {
    return api.post(`/service-accounts/${id}/ip-ranges`, serviceAccountIpRangeSchema, body)
  },

  removeIpRange(id: number, rangeId: number) {
    return api.deleteVoid(`/service-accounts/${id}/ip-ranges/${rangeId}`)
  },

  /** Reassign the account to a category, or clear it with `category_id: null`. */
  updateCategory(id: number, body: UpdateServiceAccountCategory) {
    return api.patch(`/service-accounts/${id}`, serviceAccountSchema, body)
  },
}

// ---------------------------------------------------------------------------
// Analytics, activity & dashboard (API.md §7–8)
// ---------------------------------------------------------------------------

export const analytics = {
  overview(namespace?: string, options?: RequestOptions) {
    return api.get(
      `/analytics/overview${buildQuery({ namespace })}`,
      analyticsOverviewSchema,
      options,
    )
  },
}

export const activity = {
  feed(page = 1, perPage = 25, options?: RequestOptions) {
    return api.get(
      `/activity${buildQuery({ page, per_page: perPage })}`,
      activityPageSchema,
      options,
    )
  },

  mine(page = 1, perPage = 25, options?: RequestOptions) {
    return api.get(
      `/activity/me${buildQuery({ page, per_page: perPage })}`,
      activityPageSchema,
      options,
    )
  },
}

export const dashboard = {
  load(options?: RequestOptions) {
    return api.get('/dashboard', dashboardSchema, options)
  },
}

// ---------------------------------------------------------------------------
// Wave 3 bindings
//
// Several list endpoints return a bare JSON array in the shipped backend even
// though `docs/API.md` documents the paginated envelope (`/users/search`,
// namespace members, namespace/repository permissions, service accounts).
// These wrappers accept either shape and normalize to a plain array so pages
// depend on one verified contract regardless of which form the server sends.
// They only ever *append* to the frozen endpoint layer.
// ---------------------------------------------------------------------------

import {
  loginHistoryResponseSchema,
  serviceAccountGrantSchema,
  sessionsResponseSchema,
} from './schemas'

const userSearchResponseSchema = v.union([
  v.array(userSummarySchema),
  pageSchema(userSummarySchema),
])
const memberListResponseSchema = v.union([
  v.array(namespaceMemberSchema),
  pageSchema(namespaceMemberSchema),
])
const permissionListResponseSchema = v.union([
  v.array(publicPermissionSchema),
  pageSchema(publicPermissionSchema),
])
const serviceAccountListResponseSchema = v.union([
  v.array(serviceAccountSchema),
  pageSchema(serviceAccountSchema),
])

/** Username autocomplete for delegation forms. */
export const directory = {
  searchUsers(query: string, limit = 8, options?: RequestOptions) {
    return api
      .get(
        `/users/search${buildQuery({ q: query, limit })}`,
        userSearchResponseSchema,
        options,
      )
      .then((value) => (Array.isArray(value) ? value : value.items))
  },
}

/** Namespace membership with a tolerant list shape. */
export const namespaceMembers = {
  list(name: string, options?: RequestOptions) {
    return api
      .get(`${namespaceApiPath(name)}/members`, memberListResponseSchema, options)
      .then((value) => (Array.isArray(value) ? value : value.items))
  },
}

/** Permission grants with a tolerant list shape. */
export const grants = {
  onNamespace(name: string, options?: RequestOptions) {
    return api
      .get(
        `${namespaceApiPath(name)}/permissions`,
        permissionListResponseSchema,
        options,
      )
      .then((value) => (Array.isArray(value) ? value : value.items))
  },

  onRepository(namespace: string, repo: string, options?: RequestOptions) {
    return api
      .get(
        `${repositoryApiPath(namespace, repo)}/permissions`,
        permissionListResponseSchema,
        options,
      )
      .then((value) => (Array.isArray(value) ? value : value.items))
  },
}

/** Service accounts with a tolerant list shape. */
export const serviceAccountList = {
  list(options?: RequestOptions) {
    return api
      .get('/service-accounts', serviceAccountListResponseSchema, options)
      .then((value) => (Array.isArray(value) ? value : value.items))
  },
}

/** Adding a grant returns the new grant, not the whole account. */
export const serviceAccountGrants = {
  add(id: number, body: CreateServiceAccountGrant) {
    return api.post(
      `/service-accounts/${id}/grants`,
      serviceAccountGrantSchema,
      body,
    )
  },
}

/**
 * Categories group service accounts. `GET` answers either a bare array (what
 * the backend ships today) or the documented page envelope; both normalize to
 * a plain array, ordered by name.
 */
const serviceAccountCategoryListSchema = v.union([
  v.array(serviceAccountCategorySchema),
  pageSchema(serviceAccountCategorySchema),
])

export const serviceAccountCategories = {
  list(options?: RequestOptions) {
    return api
      .get(
        '/service-account-categories',
        serviceAccountCategoryListSchema,
        options,
      )
      .then((value) => (Array.isArray(value) ? value : value.items))
  },

  create(body: CreateServiceAccountCategory) {
    return api.post(
      '/service-account-categories',
      serviceAccountCategorySchema,
      body,
    )
  },

  remove(id: number) {
    return api.deleteVoid(`/service-account-categories/${id}`)
  },
}

/** Web sessions and login history (docs/AUTH.md §4). */
export const authSessions = {
  list(options?: RequestOptions) {
    return api.get('/auth/sessions', sessionsResponseSchema, options)
  },

  revoke(id: string) {
    return api.deleteVoid(`/auth/sessions/${encodeURIComponent(id)}`)
  },

  loginHistory(limit = 50, offset = 0, options?: RequestOptions) {
    return api.get(
      `/auth/login-history${buildQuery({ limit, offset })}`,
      loginHistoryResponseSchema,
      options,
    )
  },
}

// ---------------------------------------------------------------------------
// Administration (API.md §14)
// ---------------------------------------------------------------------------

const adminUserPageSchema = pageSchema(adminUserListItemSchema)
const adminNamespacePageSchema = pageSchema(adminNamespaceListItemSchema)
const adminRepositoryPageSchema = pageSchema(adminRepositoryListItemSchema)
const adminAuditPageSchema = pageSchema(adminAuditEntrySchema)
const adminLoginEventPageSchema = pageSchema(adminLoginEventSchema)
const adminRegistryEventPageSchema = pageSchema(adminRegistryEventSchema)
const adminCredentialAppPasswordPageSchema = pageSchema(
  adminCredentialAppPasswordSchema,
)
const adminCredentialServiceAccountPageSchema = pageSchema(
  adminCredentialServiceAccountSchema,
)

export type AdminUserListParams = {
  q?: string
  filter?: string
  sort?: string
  page?: number
  per_page?: number
}

export type AdminNamespaceListParams = {
  q?: string
  kind?: string
  page?: number
  per_page?: number
}

export type AdminRepositoryListParams = {
  q?: string
  namespace?: string
  visibility?: string
  hidden?: boolean
  sort?: string
  page?: number
  per_page?: number
}

export type AdminAuditParams = {
  q?: string
  action?: string
  target_kind?: string
  actor_user_id?: number
  success?: boolean
  page?: number
  per_page?: number
}

export type AdminLoginEventParams = {
  q?: string
  user_id?: number
  kind?: string
  success?: boolean
  page?: number
  per_page?: number
}

export type AdminRegistryEventParams = {
  q?: string
  action?: string
  user_id?: number
  repository_id?: number
  page?: number
  per_page?: number
}

export type AdminCredentialListParams = {
  q?: string
  page?: number
  per_page?: number
}

export const admin = {
  overview(options?: RequestOptions) {
    return api.get('/admin/overview', adminOverviewSchema, options)
  },

  system(options?: RequestOptions) {
    return api.get('/admin/system', adminSystemSchema, options)
  },

  tasks: {
    list(limit = 25, options?: RequestOptions) {
      return api.get(
        `/admin/tasks${buildQuery({ limit })}`,
        adminTaskListSchema,
        options,
      )
    },

    get(id: string, options?: RequestOptions) {
      return api.get(
        `/admin/tasks/${encodeURIComponent(id)}`,
        adminTaskSchema,
        options,
      )
    },

    start(kind: string, params: Record<string, unknown> = {}) {
      return api.post('/admin/tasks', adminTaskSchema, { kind, params })
    },
  },

  users: {
    list(params: AdminUserListParams = {}, options?: RequestOptions) {
      return api.get(
        `/admin/users${buildQuery({ ...params })}`,
        adminUserPageSchema,
        options,
      )
    },

    get(id: number, options?: RequestOptions) {
      return api.get(`/admin/users/${id}`, adminUserDetailSchema, options)
    },

    create(body: AdminCreateUser) {
      return api.post('/admin/users', adminUserResponseSchema, body)
    },

    update(id: number, body: AdminUpdateUser) {
      return api.patch(`/admin/users/${id}`, adminUserResponseSchema, body)
    },

    disable(id: number, confirm: string, reason?: string) {
      return api.postVoid(`/admin/users/${id}/disable`, { confirm, reason })
    },

    enable(id: number) {
      return api.postVoid(`/admin/users/${id}/enable`)
    },

    resetPassword(
      id: number,
      body: {
        mode: 'link' | 'email' | 'temporary'
        password?: string
        must_change?: boolean
      },
    ) {
      return api.post(
        `/admin/users/${id}/password-reset`,
        adminPasswordResetResultSchema,
        body,
      )
    },

    setPassword(
      id: number,
      body: { password: string | null; must_change?: boolean },
    ) {
      return api.post(
        `/admin/users/${id}/password`,
        adminSetPasswordResultSchema,
        body,
      )
    },

    verifyEmail(id: number) {
      return api.postVoid(`/admin/users/${id}/email/verify`)
    },

    resendVerification(id: number) {
      return api.post(
        `/admin/users/${id}/email/resend`,
        adminResendVerificationResultSchema,
      )
    },

    resetTwoFactor(id: number) {
      return api.postVoid(`/admin/users/${id}/two-factor/reset`)
    },

    revokeSessions(id: number) {
      return api.post(`/admin/users/${id}/sessions/revoke`, v.object({
        revoked: v.number(),
      }))
    },

    revokeSession(id: number, sessionId: string) {
      return api.deleteVoid(
        `/admin/users/${id}/sessions/${encodeURIComponent(sessionId)}`,
      )
    },

    revokeAppPassword(id: number, appPasswordId: number) {
      return api.deleteVoid(
        `/admin/users/${id}/app-passwords/${appPasswordId}`,
      )
    },

    deleteServiceAccount(id: number, accountId: number) {
      return api.deleteVoid(
        `/admin/users/${id}/service-accounts/${accountId}`,
      )
    },

    unlinkIdentity(id: number, identityId: number) {
      return api.deleteVoid(
        `/admin/users/${id}/oidc-identities/${identityId}`,
      )
    },

    remove(id: number, confirm: string) {
      return api.deleteVoidJson(`/admin/users/${id}`, { confirm })
    },
  },

  namespaces: {
    list(
      params: AdminNamespaceListParams = {},
      options?: RequestOptions,
    ) {
      return api.get(
        `/admin/namespaces${buildQuery({ ...params })}`,
        adminNamespacePageSchema,
        options,
      )
    },

    get(id: number, options?: RequestOptions) {
      return api.get(
        `/admin/namespaces/${id}`,
        adminNamespaceDetailSchema,
        options,
      )
    },

    update(
      id: number,
      body: { description?: string | null; is_public?: boolean },
    ) {
      return api.patch(
        `/admin/namespaces/${id}`,
        adminNamespaceListItemSchema,
        body,
      )
    },

    remove(id: number, confirm: string) {
      return api.deleteVoidJson(`/admin/namespaces/${id}`, { confirm })
    },

    addMember(id: number, username: string, role: 'admin' | 'member') {
      return api.postVoid(`/admin/namespaces/${id}/members`, {
        username,
        role,
      })
    },

    removeMember(id: number, userId: number) {
      return api.deleteVoid(`/admin/namespaces/${id}/members/${userId}`)
    },

    transfer(id: number, username: string) {
      return api.postVoid(`/admin/namespaces/${id}/transfer`, { username })
    },
  },

  repositories: {
    list(
      params: AdminRepositoryListParams = {},
      options?: RequestOptions,
    ) {
      return api.get(
        `/admin/repositories${buildQuery({ ...params })}`,
        adminRepositoryPageSchema,
        options,
      )
    },

    get(id: number, options?: RequestOptions) {
      return api.get(
        `/admin/repositories/${id}`,
        adminRepositoryDetailSchema,
        options,
      )
    },

    update(
      id: number,
      body: {
        description?: string | null
        is_public?: boolean
        is_hidden?: boolean
      },
    ) {
      return api.patch(
        `/admin/repositories/${id}`,
        adminRepositoryListItemSchema,
        body,
      )
    },

    remove(id: number, confirm: string) {
      return api.deleteVoidJson(`/admin/repositories/${id}`, { confirm })
    },

    deleteTags(id: number, tags: string[], confirm: string) {
      return api.postVoid(`/admin/repositories/${id}/tags/delete`, {
        tags,
        confirm,
      })
    },
  },

  credentials: {
    appPasswords(
      params: AdminCredentialListParams = {},
      options?: RequestOptions,
    ) {
      return api.get(
        `/admin/app-passwords${buildQuery({ ...params })}`,
        adminCredentialAppPasswordPageSchema,
        options,
      )
    },

    serviceAccounts(
      params: AdminCredentialListParams = {},
      options?: RequestOptions,
    ) {
      return api.get(
        `/admin/service-accounts${buildQuery({ ...params })}`,
        adminCredentialServiceAccountPageSchema,
        options,
      )
    },

    revokeAppPassword(id: number) {
      return api.deleteVoid(`/admin/app-passwords/${id}`)
    },

    deleteServiceAccount(id: number) {
      return api.deleteVoid(`/admin/service-accounts/${id}`)
    },
  },

  audit: {
    actions(params: AdminAuditParams = {}, options?: RequestOptions) {
      return api.get(
        `/admin/audit${buildQuery({ ...params })}`,
        adminAuditPageSchema,
        options,
      )
    },

    loginEvents(
      params: AdminLoginEventParams = {},
      options?: RequestOptions,
    ) {
      return api.get(
        `/admin/login-events${buildQuery({ ...params })}`,
        adminLoginEventPageSchema,
        options,
      )
    },

    registryEvents(
      params: AdminRegistryEventParams = {},
      options?: RequestOptions,
    ) {
      return api.get(
        `/admin/registry-events${buildQuery({ ...params })}`,
        adminRegistryEventPageSchema,
        options,
      )
    },
  },
}
