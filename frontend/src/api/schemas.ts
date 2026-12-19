/**
 * Valibot schemas for every DTO exposed by the control-plane API.
 *
 * `docs/API.md` and `docs/AUTH.md` are the authoritative contract; these
 * schemas are the runtime enforcement of it. Responses are always parsed
 * through them (`src/api/client.ts`) so TypeScript types are *derived from*
 * verified data rather than asserted on top of raw JSON.
 */
import * as v from 'valibot'

// ---------------------------------------------------------------------------
// Shared building blocks
// ---------------------------------------------------------------------------

/** RFC 3339 UTC timestamp, e.g. `2026-09-17T10:30:00.000Z`. */
export const timestampSchema = v.string()
export type Timestamp = v.InferOutput<typeof timestampSchema>

/** Opaque JSON object (manifest, config, activity metadata). */
export const jsonObjectSchema = v.record(v.string(), v.unknown())
export type JsonObject = v.InferOutput<typeof jsonObjectSchema>

/** Pagination envelope used by every list endpoint. */
export function pageSchema<T>(item: v.GenericSchema<unknown, T>) {
  return v.object({
    items: v.array(item),
    total: v.number(),
    page: v.number(),
    per_page: v.number(),
  })
}
export type Page<T> = { items: T[]; total: number; page: number; per_page: number }

/** `{ "error": { "code", "message" } }` envelope. */
export const errorEnvelopeSchema = v.object({
  error: v.object({
    code: v.string(),
    message: v.string(),
  }),
})
export type ErrorEnvelope = v.InferOutput<typeof errorEnvelopeSchema>

// ---------------------------------------------------------------------------
// Users & social (API.md §1)
// ---------------------------------------------------------------------------

export const userSummarySchema = v.object({
  id: v.number(),
  username: v.string(),
  first_name: v.nullable(v.string()),
  last_name: v.nullable(v.string()),
  avatar_url: v.nullable(v.string()),
  avatar_hash: v.string(),
})
export type UserSummary = v.InferOutput<typeof userSummarySchema>

export const namespaceKindSchema = v.picklist(['user', 'workspace'])
export type NamespaceKind = v.InferOutput<typeof namespaceKindSchema>

export const userProfileSchema = v.object({
  id: v.number(),
  username: v.string(),
  first_name: v.nullable(v.string()),
  last_name: v.nullable(v.string()),
  bio: v.nullable(v.string()),
  company: v.nullable(v.string()),
  location: v.nullable(v.string()),
  website: v.nullable(v.string()),
  avatar_url: v.nullable(v.string()),
  /** Lowercase hex SHA-256 of the normalized profile e-mail (Libravatar key). */
  avatar_hash: v.string(),
  created_at: timestampSchema,
  namespace: v.nullable(v.string()),
  repository_count: v.number(),
  public_repository_count: v.number(),
  total_pulls: v.number(),
  follower_count: v.number(),
  following_count: v.number(),
  is_following: v.boolean(),
  is_self: v.boolean(),
})
export type UserProfile = v.InferOutput<typeof userProfileSchema>

export const updateProfileSchema = v.object({
  first_name: v.optional(v.string()),
  last_name: v.optional(v.string()),
  bio: v.optional(v.string()),
  company: v.optional(v.string()),
  location: v.optional(v.string()),
  website: v.optional(v.string()),
  theme: v.optional(v.picklist(['light', 'dark'])),
})
export type UpdateProfile = v.InferOutput<typeof updateProfileSchema>

export const heatmapDaySchema = v.object({
  date: v.string(),
  count: v.number(),
})
export type HeatmapDay = v.InferOutput<typeof heatmapDaySchema>

export const heatmapSchema = v.object({
  start: v.string(),
  end: v.string(),
  days: v.array(heatmapDaySchema),
  total: v.number(),
})
export type Heatmap = v.InferOutput<typeof heatmapSchema>

// ---------------------------------------------------------------------------
// Namespaces (API.md §2)
// ---------------------------------------------------------------------------

export const namespaceSchema = v.object({
  id: v.number(),
  name: v.string(),
  kind: namespaceKindSchema,
  owner: v.nullable(userSummarySchema),
  description: v.nullable(v.string()),
  is_public: v.boolean(),
  repository_count: v.number(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
})
export type Namespace = v.InferOutput<typeof namespaceSchema>

export const namespaceMemberRoleSchema = v.picklist(['admin', 'member'])
export type NamespaceMemberRole = v.InferOutput<typeof namespaceMemberRoleSchema>

export const namespaceMemberSchema = v.object({
  user: userSummarySchema,
  role: namespaceMemberRoleSchema,
  created_at: timestampSchema,
})
export type NamespaceMember = v.InferOutput<typeof namespaceMemberSchema>

export const createNamespaceSchema = v.object({
  name: v.string(),
  description: v.optional(v.string()),
  is_public: v.optional(v.boolean()),
})
export type CreateNamespace = v.InferOutput<typeof createNamespaceSchema>

// ---------------------------------------------------------------------------
// Repositories & tags (API.md §3)
// ---------------------------------------------------------------------------

export const repositorySummarySchema = v.object({
  id: v.number(),
  namespace: v.string(),
  path: v.string(),
  name: v.string(),
  description: v.nullable(v.string()),
  is_public: v.boolean(),
  is_hidden: v.boolean(),
  tag_count: v.number(),
  size: v.number(),
  pull_count: v.number(),
  updated_at: timestampSchema,
})
export type RepositorySummary = v.InferOutput<typeof repositorySummarySchema>

export const platformSchema = v.object({
  os: v.string(),
  architecture: v.string(),
  variant: v.nullable(v.string()),
  digest: v.string(),
  size: v.number(),
})
export type Platform = v.InferOutput<typeof platformSchema>

export const publicPermissionSubjectTypeSchema = v.picklist(['user', 'anonymous'])
export type PublicPermissionSubjectType = v.InferOutput<
  typeof publicPermissionSubjectTypeSchema
>

export const publicPermissionSchema = v.object({
  id: v.number(),
  subject_type: publicPermissionSubjectTypeSchema,
  subject: v.nullable(userSummarySchema),
  can_pull: v.boolean(),
  can_push: v.boolean(),
  created_at: timestampSchema,
})
export type PublicPermission = v.InferOutput<typeof publicPermissionSchema>

export const createGrantSchema = v.object({
  subject_type: publicPermissionSubjectTypeSchema,
  subject: v.optional(v.string()),
  can_push: v.boolean(),
})
export type CreateGrant = v.InferOutput<typeof createGrantSchema>

export const repositoryDetailSchema = v.object({
  id: v.number(),
  namespace: v.string(),
  path: v.string(),
  name: v.string(),
  description: v.nullable(v.string()),
  is_public: v.boolean(),
  is_hidden: v.boolean(),
  tag_count: v.number(),
  size: v.number(),
  pull_count: v.number(),
  updated_at: timestampSchema,
  manifest_count: v.number(),
  platform_count: v.number(),
  total_size: v.number(),
  unique_size: v.number(),
  shared_size: v.number(),
  created_at: timestampSchema,
  created_by: v.nullable(userSummarySchema),
  permissions: v.array(publicPermissionSchema),
  can_pull: v.boolean(),
  can_push: v.boolean(),
})
export type RepositoryDetail = v.InferOutput<typeof repositoryDetailSchema>

export const updateRepositorySchema = v.object({
  description: v.optional(v.string()),
  is_public: v.optional(v.boolean()),
  is_hidden: v.optional(v.boolean()),
})
export type UpdateRepository = v.InferOutput<typeof updateRepositorySchema>

export const createRepositorySchema = v.object({
  name: v.string(),
  description: v.optional(v.string()),
  is_public: v.optional(v.boolean()),
})
export type CreateRepository = v.InferOutput<typeof createRepositorySchema>

export const tagSummarySchema = v.object({
  name: v.string(),
  digest: v.string(),
  media_type: v.string(),
  size: v.number(),
  compressed_size: v.number(),
  platforms: v.array(platformSchema),
  pull_count: v.number(),
  updated_at: timestampSchema,
})
export type TagSummary = v.InferOutput<typeof tagSummarySchema>

export const layerRoleSchema = v.picklist(['config', 'layer'])
export type LayerRole = v.InferOutput<typeof layerRoleSchema>

export const layerInfoSchema = v.object({
  digest: v.string(),
  media_type: v.string(),
  size: v.number(),
  role: layerRoleSchema,
  created: v.nullable(v.string()),
  created_by: v.nullable(v.string()),
  comment: v.nullable(v.string()),
})
export type LayerInfo = v.InferOutput<typeof layerInfoSchema>

export const platformDetailSchema = v.object({
  os: v.string(),
  architecture: v.string(),
  variant: v.nullable(v.string()),
  digest: v.string(),
  media_type: v.string(),
  size: v.number(),
  manifest: jsonObjectSchema,
  config: v.nullable(jsonObjectSchema),
  layers: v.array(layerInfoSchema),
})
export type PlatformDetail = v.InferOutput<typeof platformDetailSchema>

/**
 * One in-toto statement carried by an attestation manifest (SLSA provenance,
 * SBOM, …). `predicate_type` is the full `https://slsa.dev/provenance/v1` URI;
 * `kind` is the short label the UI badges show ("provenance", "sbom", …).
 */
export const attestationPredicateSchema = v.object({
  predicate_type: v.nullable(v.string()),
  kind: v.string(),
  digest: v.string(),
  media_type: v.string(),
  size: v.number(),
})
export type AttestationPredicate = v.InferOutput<
  typeof attestationPredicateSchema
>

/** The image platform an attestation describes. */
export const attestationTargetSchema = v.object({
  digest: v.string(),
  os: v.string(),
  architecture: v.string(),
  variant: v.nullable(v.string()),
})
export type AttestationTarget = v.InferOutput<typeof attestationTargetSchema>

/**
 * An in-toto attestation attached to the tag, either as an extra
 * `unknown/unknown` entry of the image index or as an OCI 1.1 referrer.
 * `target` is null when the relationship to an image manifest is unknown.
 */
export const attestationSchema = v.object({
  digest: v.string(),
  media_type: v.string(),
  artifact_type: v.nullable(v.string()),
  size: v.number(),
  kinds: v.array(v.string()),
  predicates: v.array(attestationPredicateSchema),
  subject_digest: v.nullable(v.string()),
  referenced_digest: v.nullable(v.string()),
  target: v.nullable(attestationTargetSchema),
})
export type Attestation = v.InferOutput<typeof attestationSchema>

export const tagDetailSchema = v.object({
  name: v.string(),
  digest: v.string(),
  media_type: v.string(),
  size: v.number(),
  compressed_size: v.number(),
  platforms: v.array(platformSchema),
  pull_count: v.number(),
  updated_at: timestampSchema,
  manifest: jsonObjectSchema,
  config: v.nullable(jsonObjectSchema),
  layers: v.array(layerInfoSchema),
  platform_details: v.array(platformDetailSchema),
  /** Attestation manifests are reported here, never as image platforms. */
  attestations: v.array(attestationSchema),
  can_pull: v.boolean(),
  can_push: v.boolean(),
})
export type TagDetail = v.InferOutput<typeof tagDetailSchema>

export const tagSizeEntrySchema = v.object({
  repository: v.string(),
  namespace: v.string(),
  tag: v.string(),
  total_size: v.number(),
  unique_size: v.number(),
  shared_size: v.number(),
  platforms: v.array(platformSchema),
  updated_at: timestampSchema,
})
export type TagSizeEntry = v.InferOutput<typeof tagSizeEntrySchema>

export const batchDeleteResultSchema = v.object({ deleted: v.number() })
export type BatchDeleteResult = v.InferOutput<typeof batchDeleteResultSchema>

export const batchDeleteTagsRequestSchema = v.object({
  tags: v.array(v.string()),
})
export type BatchDeleteTagsRequest = v.InferOutput<
  typeof batchDeleteTagsRequestSchema
>

export const batchDeleteTagItemsRequestSchema = v.object({
  items: v.array(v.object({ repository: v.string(), tag: v.string() })),
})
export type BatchDeleteTagItemsRequest = v.InferOutput<
  typeof batchDeleteTagItemsRequestSchema
>

// ---------------------------------------------------------------------------
// Permission grants & service accounts (API.md §5–6)
// ---------------------------------------------------------------------------

export const serviceAccountGrantSchema = v.object({
  id: v.number(),
  namespace: v.nullable(v.string()),
  repository: v.nullable(v.string()),
  can_pull: v.boolean(),
  can_push: v.boolean(),
})
export type ServiceAccountGrant = v.InferOutput<typeof serviceAccountGrantSchema>

export const serviceAccountIpRangeSchema = v.object({
  id: v.number(),
  cidr: v.string(),
})
export type ServiceAccountIpRange = v.InferOutput<typeof serviceAccountIpRangeSchema>

export const serviceAccountSchema = v.object({
  id: v.number(),
  name: v.string(),
  username: v.string(),
  description: v.nullable(v.string()),
  /** `null` means the account is uncategorized. */
  category_id: v.nullable(v.number()),
  token_prefix: v.string(),
  token_suffix: v.string(),
  created_at: timestampSchema,
  last_used_at: v.nullable(timestampSchema),
  grants: v.array(serviceAccountGrantSchema),
  ip_ranges: v.array(serviceAccountIpRangeSchema),
})
export type ServiceAccount = v.InferOutput<typeof serviceAccountSchema>

export const serviceAccountCategorySchema = v.object({
  id: v.number(),
  name: v.string(),
  account_count: v.number(),
})
export type ServiceAccountCategory = v.InferOutput<
  typeof serviceAccountCategorySchema
>

export const createdServiceAccountSchema = v.object({
  account: serviceAccountSchema,
  token: v.string(),
})
export type CreatedServiceAccount = v.InferOutput<
  typeof createdServiceAccountSchema
>

export const createServiceAccountGrantSchema = v.object({
  namespace: v.optional(v.string()),
  repository: v.optional(v.string()),
  can_push: v.boolean(),
})
export type CreateServiceAccountGrant = v.InferOutput<
  typeof createServiceAccountGrantSchema
>

export const createServiceAccountSchema = v.object({
  name: v.string(),
  description: v.optional(v.string()),
  /** Omit or `null` for an uncategorized account. */
  category_id: v.optional(v.nullable(v.number())),
  ip_ranges: v.optional(v.array(v.string())),
  /**
   * Applied atomically with the account itself: if any grant is rejected the
   * whole creation fails and no account is created.
   */
  grants: v.optional(v.array(createServiceAccountGrantSchema)),
})
export type CreateServiceAccount = v.InferOutput<
  typeof createServiceAccountSchema
>

export const updateServiceAccountCategorySchema = v.object({
  category_id: v.nullable(v.number()),
})
export type UpdateServiceAccountCategory = v.InferOutput<
  typeof updateServiceAccountCategorySchema
>

export const createServiceAccountCategorySchema = v.object({
  name: v.pipe(
    v.string(),
    v.trim(),
    v.nonEmpty('Give the category a name'),
    v.maxLength(40, 'Category names are at most 40 characters'),
  ),
})
export type CreateServiceAccountCategory = v.InferOutput<
  typeof createServiceAccountCategorySchema
>

export const createServiceAccountIpRangeSchema = v.object({ cidr: v.string() })
export type CreateServiceAccountIpRange = v.InferOutput<
  typeof createServiceAccountIpRangeSchema
>

// ---------------------------------------------------------------------------
// Analytics (API.md §7)
// ---------------------------------------------------------------------------

export const diskUsageEntrySchema = v.object({
  repository: v.string(),
  size: v.number(),
  unique_size: v.number(),
})
export type DiskUsageEntry = v.InferOutput<typeof diskUsageEntrySchema>

export const pullsOverTimeSchema = v.object({
  date: v.string(),
  pulls: v.number(),
})
export type PullsOverTime = v.InferOutput<typeof pullsOverTimeSchema>

export const topRepositorySchema = v.object({
  repository: v.string(),
  pulls: v.number(),
})
export type TopRepository = v.InferOutput<typeof topRepositorySchema>

export const analyticsOverviewSchema = v.object({
  total_size: v.number(),
  unique_size: v.number(),
  shared_size: v.number(),
  shared_percentage: v.number(),
  blob_count: v.number(),
  manifest_count: v.number(),
  repository_count: v.number(),
  tag_count: v.number(),
  pull_count: v.number(),
  pull_count_30d: v.number(),
  largest_tags: v.array(tagSizeEntrySchema),
  disk_usage_by_repository: v.array(diskUsageEntrySchema),
  pulls_over_time: v.array(pullsOverTimeSchema),
  top_repositories: v.array(topRepositorySchema),
})
export type AnalyticsOverview = v.InferOutput<typeof analyticsOverviewSchema>

// ---------------------------------------------------------------------------
// Activity & dashboard (API.md §8)
// ---------------------------------------------------------------------------

export const activityEntrySchema = v.object({
  id: v.number(),
  kind: v.string(),
  summary: v.string(),
  actor: v.nullable(userSummarySchema),
  namespace: v.nullable(v.string()),
  repository: v.nullable(v.string()),
  metadata: v.unknown(),
  created_at: timestampSchema,
})
export type ActivityEntry = v.InferOutput<typeof activityEntrySchema>

export const dashboardStatsSchema = v.object({
  repository_count: v.number(),
  tag_count: v.number(),
  total_size: v.number(),
  pull_count_30d: v.number(),
})
export type DashboardStats = v.InferOutput<typeof dashboardStatsSchema>

export const dashboardSchema = v.object({
  repositories: v.array(repositorySummarySchema),
  activity: v.array(activityEntrySchema),
  stats: dashboardStatsSchema,
})
export type Dashboard = v.InferOutput<typeof dashboardSchema>

// ---------------------------------------------------------------------------
// Manifest & layer browsing (API.md §4)
// ---------------------------------------------------------------------------

export const layerTreeEntryKindSchema = v.picklist(['file', 'dir', 'symlink'])
export type LayerTreeEntryKind = v.InferOutput<typeof layerTreeEntryKindSchema>

/** Diff marker for an entry in the `diff` / `aggregate-diff` tree modes. */
export const layerChangeSchema = v.picklist(['new', 'modified', 'removed'])
export type LayerChange = v.InferOutput<typeof layerChangeSchema>

export const layerTreeEntrySchema = v.object({
  name: v.string(),
  path: v.string(),
  kind: layerTreeEntryKindSchema,
  /** Bytes for a file/symlink; recursive total of everything below it for a directory. */
  size: v.number(),
  /** Raw tar mode (e.g. `420` for `0644`); the backend serializes it as a number. */
  mode: v.number(),
  link_target: v.nullable(v.string()),
  /** Normalized layer path a symlink points at, after following chains. */
  link_resolved: v.nullable(v.string()),
  /** Kind of the resolved symlink target; null for a dangling/cyclic link. */
  link_kind: v.nullable(v.picklist(['file', 'dir'])),
  /**
   * How this entry differs from the layers below it. Null/absent in `single`
   * and `aggregate` modes; set by `diff` and `aggregate-diff`.
   */
  change: v.optional(v.nullable(layerChangeSchema), null),
  /**
   * Digest of the layer that provides this entry's bytes (the owning layer in
   * aggregate/diff modes). Null/absent in `single` mode.
   */
  source_digest: v.optional(v.nullable(v.string()), null),
})
export type LayerTreeEntry = v.InferOutput<typeof layerTreeEntrySchema>

/** `GET .../layers/{digest}/tree` returns a bare array of one directory level. */
export const layerTreeSchema = v.array(layerTreeEntrySchema)
export type LayerTree = v.InferOutput<typeof layerTreeSchema>

export const layerReferenceSchema = v.object({
  digest: v.string(),
  media_type: v.nullable(v.string()),
  size: v.number(),
  role: layerRoleSchema,
  created: v.nullable(v.string()),
  created_by: v.nullable(v.string()),
  comment: v.nullable(v.string()),
})
export type LayerReference = v.InferOutput<typeof layerReferenceSchema>

// ---------------------------------------------------------------------------
// Auth (AUTH.md §4)
// ---------------------------------------------------------------------------

/**
 * The authenticated user view returned by `/api/auth/*`. Distinct from
 * `UserProfile` (the public social profile in API.md §1).
 */
export const authUserSchema = v.object({
  id: v.number(),
  username: v.string(),
  email: v.string(),
  first_name: v.nullable(v.string()),
  last_name: v.nullable(v.string()),
  email_verified: v.boolean(),
  /** False for accounts provisioned through OpenID Connect (no password). */
  has_password: v.boolean(),
  is_admin: v.boolean(),
  /** True after an administrator assigns a temporary password. */
  must_change_password: v.boolean(),
  avatar_url: v.nullable(v.string()),
  avatar_hash: v.string(),
  theme: v.fallback(v.picklist(['light', 'dark']), 'light'),
  created_at: timestampSchema,
})
export type AuthUser = v.InferOutput<typeof authUserSchema>

export const loginResponseSchema = v.object({
  user: authUserSchema,
  refresh_token: v.string(),
})
export type LoginResponse = v.InferOutput<typeof loginResponseSchema>

/** One configured OpenID Connect provider, as shown on the sign-in page. */
export const authProviderSchema = v.object({
  id: v.string(),
  display_name: v.string(),
  login_url: v.string(),
})
export type AuthProvider = v.InferOutput<typeof authProviderSchema>

/** `GET /api/auth/config` — how the sign-in page should render itself. */
export const authConfigSchema = v.object({
  local_login_enabled: v.boolean(),
  registration_enabled: v.boolean(),
  /** False when the deployment requires sign-in for every page and API call. */
  anonymous_access_enabled: v.boolean(),
  /** False when `TWO_FACTOR_ENABLED=false`; hides and disables 2FA. */
  two_factor_enabled: v.boolean(),
  providers: v.array(authProviderSchema),
})
export type AuthConfig = v.InferOutput<typeof authConfigSchema>

export const registerResponseSchema = v.object({
  user: authUserSchema,
})
export type RegisterResponse = v.InferOutput<typeof registerResponseSchema>

export const meResponseSchema = v.object({
  user: authUserSchema,
  namespaces: v.array(namespaceSchema),
})
export type MeResponse = v.InferOutput<typeof meResponseSchema>

export const refreshResponseSchema = v.object({
  refresh_token: v.string(),
})
export type RefreshResponse = v.InferOutput<typeof refreshResponseSchema>

export const verifyEmailResponseSchema = v.object({
  verified: v.literal(true),
})
export type VerifyEmailResponse = v.InferOutput<typeof verifyEmailResponseSchema>

export const resetPasswordResponseSchema = v.object({
  reset: v.literal(true),
})
export type ResetPasswordResponse = v.InferOutput<
  typeof resetPasswordResponseSchema
>

export const captchaChallengeSchema = v.object({
  challenge: v.object({
    c: v.number(),
    s: v.number(),
    d: v.number(),
  }),
  token: v.string(),
  expires: v.number(),
})
export type CaptchaChallenge = v.InferOutput<typeof captchaChallengeSchema>

export const sessionSchema = v.object({
  id: v.string(),
  user_agent: v.nullable(v.string()),
  ip: v.nullable(v.string()),
  created_at: timestampSchema,
  last_seen_at: timestampSchema,
  expires_at: timestampSchema,
  revoked: v.boolean(),
})
export type Session = v.InferOutput<typeof sessionSchema>

export const sessionsResponseSchema = v.object({
  sessions: v.array(sessionSchema),
})
export type SessionsResponse = v.InferOutput<typeof sessionsResponseSchema>

export const loginEventSchema = v.object({
  id: v.number(),
  kind: v.string(),
  success: v.boolean(),
  ip: v.nullable(v.string()),
  user_agent: v.nullable(v.string()),
  username_attempted: v.nullable(v.string()),
  created_at: timestampSchema,
})
export type LoginEvent = v.InferOutput<typeof loginEventSchema>

export const loginHistoryResponseSchema = v.object({
  events: v.array(loginEventSchema),
  limit: v.number(),
  offset: v.number(),
})
export type LoginHistoryResponse = v.InferOutput<
  typeof loginHistoryResponseSchema
>

// ---------------------------------------------------------------------------
// Auth request payloads & form schemas
// ---------------------------------------------------------------------------

export const loginRequestSchema = v.object({
  identifier: v.string(),
  password: v.string(),
  captcha: v.optional(v.string()),
  code: v.optional(v.string()),
})
export type LoginRequest = v.InferOutput<typeof loginRequestSchema>

export const registerRequestSchema = v.object({
  email: v.string(),
  username: v.string(),
  first_name: v.optional(v.string()),
  last_name: v.optional(v.string()),
  password: v.string(),
  captcha: v.optional(v.string()),
})
export type RegisterRequest = v.InferOutput<typeof registerRequestSchema>

export const forgotPasswordRequestSchema = v.object({
  email: v.string(),
  captcha: v.optional(v.string()),
})
export type ForgotPasswordRequest = v.InferOutput<
  typeof forgotPasswordRequestSchema
>

export const resetPasswordRequestSchema = v.object({
  token: v.string(),
  password: v.string(),
})
export type ResetPasswordRequest = v.InferOutput<
  typeof resetPasswordRequestSchema
>

export const verifyEmailRequestSchema = v.object({ token: v.string() })
export type VerifyEmailRequest = v.InferOutput<
  typeof verifyEmailRequestSchema
>

// Form schemas add human-friendly validation messages on top of the request
// shapes. `v.flatten` turns their issues into per-field messages.

export const loginFormSchema = v.object({
  identifier: v.pipe(v.string(), v.nonEmpty('Enter your username or e-mail')),
  password: v.pipe(v.string(), v.nonEmpty('Enter your password')),
})
export type LoginForm = v.InferOutput<typeof loginFormSchema>

export const registerFormSchema = v.object({
  email: v.pipe(
    v.string(),
    v.nonEmpty('Enter your e-mail address'),
    v.email('Enter a valid e-mail address'),
  ),
  username: v.pipe(
    v.string(),
    v.nonEmpty('Choose a username'),
    v.minLength(3, 'Usernames are at least 3 characters'),
    v.maxLength(39, 'Usernames are at most 39 characters'),
    v.regex(
      /^[a-zA-Z0-9](?:[a-zA-Z0-9._-]*[a-zA-Z0-9])?$/,
      'Use letters, numbers, dots, dashes or underscores',
    ),
  ),
  first_name: v.optional(v.string()),
  last_name: v.optional(v.string()),
  password: v.pipe(
    v.string(),
    v.nonEmpty('Choose a password'),
    v.minLength(8, 'Passwords are at least 8 characters'),
  ),
})
export type RegisterForm = v.InferOutput<typeof registerFormSchema>

export const forgotPasswordFormSchema = v.object({
  email: v.pipe(
    v.string(),
    v.nonEmpty('Enter your e-mail address'),
    v.email('Enter a valid e-mail address'),
  ),
})
export type ForgotPasswordForm = v.InferOutput<
  typeof forgotPasswordFormSchema
>

export const resetPasswordFormSchema = v.object({
  password: v.pipe(
    v.string(),
    v.nonEmpty('Choose a new password'),
    v.minLength(8, 'Passwords are at least 8 characters'),
  ),
  confirm: v.string(),
})
export type ResetPasswordForm = v.InferOutput<typeof resetPasswordFormSchema>

// ---------------------------------------------------------------------------
// Wave 3 form schemas (append-only)
// ---------------------------------------------------------------------------

export const updateProfileFormSchema = v.object({
  first_name: v.optional(v.string()),
  last_name: v.optional(v.string()),
  bio: v.optional(
    v.pipe(v.string(), v.maxLength(160, 'Keep your bio under 160 characters')),
  ),
  company: v.optional(v.string()),
  location: v.optional(v.string()),
  website: v.optional(
    v.pipe(
      v.string(),
      v.check(
        (value) => value.length === 0 || /^https?:\/\/\S+$/.test(value),
        'Enter a URL starting with http:// or https://',
      ),
    ),
  ),
  theme: v.picklist(['light', 'dark']),
})
export type UpdateProfileForm = v.InferOutput<typeof updateProfileFormSchema>

export const changePasswordFormSchema = v.object({
  current_password: v.pipe(
    v.string(),
    v.nonEmpty('Enter your current password'),
  ),
  new_password: v.pipe(
    v.string(),
    v.nonEmpty('Choose a new password'),
    v.minLength(8, 'Passwords are at least 8 characters'),
  ),
  confirm: v.string(),
})
export type ChangePasswordForm = v.InferOutput<typeof changePasswordFormSchema>

export const createWorkspaceFormSchema = v.object({
  name: v.pipe(
    v.string(),
    v.nonEmpty('Choose a workspace name'),
    v.minLength(2, 'Names are at least 2 characters'),
    v.maxLength(39, 'Names are at most 39 characters'),
    v.regex(
      /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/,
      'Use lowercase letters, numbers, dots, dashes or underscores',
    ),
  ),
  description: v.optional(v.string()),
  is_public: v.boolean(),
})
export type CreateWorkspaceForm = v.InferOutput<
  typeof createWorkspaceFormSchema
>

export const createRepositoryFormSchema = v.object({
  namespace: v.pipe(v.string(), v.nonEmpty('Choose a namespace')),
  name: v.pipe(
    v.string(),
    v.nonEmpty('Choose a repository name'),
    v.maxLength(200, 'Names are at most 200 characters'),
    v.regex(
      /^[a-z0-9](?:[a-z0-9._/-]*[a-z0-9])?$/,
      'Use lowercase letters, numbers, dots, dashes, underscores or slashes',
    ),
    v.check(
      (value) => !value.includes('//'),
      'Remove repeated slashes',
    ),
  ),
  description: v.optional(v.string()),
  is_public: v.boolean(),
})
export type CreateRepositoryForm = v.InferOutput<
  typeof createRepositoryFormSchema
>

// ---------------------------------------------------------------------------
// Two-factor authentication & app passwords (append-only)
// ---------------------------------------------------------------------------

/**
 * `/api/auth/login` answers either a completed login or a challenge carrying a
 * short-lived `mfa_token` that `/api/auth/login/2fa` exchanges for a session.
 */
export const twoFactorRequiredSchema = v.object({
  two_factor_required: v.literal(true),
  mfa_token: v.string(),
})
export type TwoFactorRequired = v.InferOutput<typeof twoFactorRequiredSchema>

export const loginResultSchema = v.union([
  loginResponseSchema,
  twoFactorRequiredSchema,
])
export type LoginResult = v.InferOutput<typeof loginResultSchema>

export const loginTwoFactorRequestSchema = v.object({
  mfa_token: v.string(),
  code: v.string(),
})
export type LoginTwoFactorRequest = v.InferOutput<
  typeof loginTwoFactorRequestSchema
>

export const twoFactorStatusSchema = v.object({
  enabled: v.boolean(),
  backup_codes_remaining: v.number(),
})
export type TwoFactorStatus = v.InferOutput<typeof twoFactorStatusSchema>

export const twoFactorSetupSchema = v.object({
  secret: v.string(),
  otpauth_uri: v.string(),
  backup_codes: v.array(v.string()),
})
export type TwoFactorSetup = v.InferOutput<typeof twoFactorSetupSchema>

export const twoFactorEnabledSchema = v.object({
  enabled: v.boolean(),
})
export type TwoFactorEnabled = v.InferOutput<typeof twoFactorEnabledSchema>

export const twoFactorVerifiedSchema = v.object({
  verified: v.boolean(),
})
export type TwoFactorVerified = v.InferOutput<typeof twoFactorVerifiedSchema>

export const backupCodesResponseSchema = v.object({
  backup_codes: v.array(v.string()),
})
export type BackupCodesResponse = v.InferOutput<
  typeof backupCodesResponseSchema
>

export const twoFactorCodeRequestSchema = v.object({ code: v.string() })
export type TwoFactorCodeRequest = v.InferOutput<
  typeof twoFactorCodeRequestSchema
>

export const twoFactorDisableRequestSchema = v.object({
  password: v.string(),
  code: v.string(),
})
export type TwoFactorDisableRequest = v.InferOutput<
  typeof twoFactorDisableRequestSchema
>

export const appPasswordSchema = v.object({
  id: v.number(),
  name: v.string(),
  /** `null` means the app password is uncategorized. */
  category_id: v.nullable(v.number()),
  token_prefix: v.string(),
  token_suffix: v.string(),
  created_at: timestampSchema,
  last_used_at: v.nullable(timestampSchema),
})
export type AppPassword = v.InferOutput<typeof appPasswordSchema>

export const appPasswordCategorySchema = v.object({
  id: v.number(),
  name: v.string(),
  /** Number of app passwords filed under this category. */
  password_count: v.number(),
})
export type AppPasswordCategory = v.InferOutput<
  typeof appPasswordCategorySchema
>

export const createdAppPasswordSchema = v.object({
  app_password: appPasswordSchema,
  token: v.string(),
})
export type CreatedAppPassword = v.InferOutput<
  typeof createdAppPasswordSchema
>

export const createAppPasswordSchema = v.object({
  name: v.pipe(v.string(), v.nonEmpty('Give the app password a name')),
  /** Omit or `null` for an uncategorized app password. */
  category_id: v.optional(v.nullable(v.number())),
})
export type CreateAppPassword = v.InferOutput<typeof createAppPasswordSchema>

export const updateAppPasswordCategorySchema = v.object({
  category_id: v.nullable(v.number()),
})
export type UpdateAppPasswordCategory = v.InferOutput<
  typeof updateAppPasswordCategorySchema
>

export const createAppPasswordCategorySchema = v.object({
  name: v.pipe(
    v.string(),
    v.trim(),
    v.nonEmpty('Give the category a name'),
    v.maxLength(40, 'Category names are at most 40 characters'),
  ),
})
export type CreateAppPasswordCategory = v.InferOutput<
  typeof createAppPasswordCategorySchema
>

export const verifyCodeFormSchema = v.object({
  code: v.pipe(v.string(), v.nonEmpty('Enter the 6-digit code')),
})
export type VerifyCodeForm = v.InferOutput<typeof verifyCodeFormSchema>

export const appPasswordFormSchema = v.object({
  name: v.pipe(v.string(), v.nonEmpty('Give the app password a name')),
})
export type AppPasswordForm = v.InferOutput<typeof appPasswordFormSchema>

export const twoFactorDisableFormSchema = v.object({
  password: v.pipe(v.string(), v.nonEmpty('Enter your password')),
  code: v.pipe(v.string(), v.nonEmpty('Enter a code from your authenticator')),
})
export type TwoFactorDisableForm = v.InferOutput<
  typeof twoFactorDisableFormSchema
>

// ---------------------------------------------------------------------------
// Administration (API.md §14)
// ---------------------------------------------------------------------------

/** Minimal identity reference used by admin lists. */
export const adminUserRefSchema = v.object({
  id: v.number(),
  username: v.string(),
  avatar_hash: v.string(),
})
export type AdminUserRef = v.InferOutput<typeof adminUserRefSchema>

export const adminUserListItemSchema = v.object({
  id: v.number(),
  username: v.string(),
  email: v.string(),
  first_name: v.nullable(v.string()),
  last_name: v.nullable(v.string()),
  email_verified: v.boolean(),
  is_admin: v.boolean(),
  has_password: v.boolean(),
  two_factor_enabled: v.boolean(),
  disabled: v.boolean(),
  disabled_at: v.nullable(timestampSchema),
  disabled_reason: v.nullable(v.string()),
  created_at: timestampSchema,
  updated_at: timestampSchema,
  last_login_at: v.nullable(timestampSchema),
  repository_count: v.number(),
  avatar_hash: v.string(),
})
export type AdminUserListItem = v.InferOutput<typeof adminUserListItemSchema>

export const adminUserSchema = v.object({
  id: v.number(),
  username: v.string(),
  email: v.string(),
  first_name: v.nullable(v.string()),
  last_name: v.nullable(v.string()),
  email_verified: v.boolean(),
  is_admin: v.boolean(),
  has_password: v.boolean(),
  must_change_password: v.boolean(),
  disabled: v.boolean(),
  disabled_at: v.nullable(timestampSchema),
  disabled_reason: v.nullable(v.string()),
  disabled_by_user_id: v.nullable(v.number()),
  bio: v.nullable(v.string()),
  company: v.nullable(v.string()),
  location: v.nullable(v.string()),
  website: v.nullable(v.string()),
  avatar_url: v.nullable(v.string()),
  avatar_hash: v.string(),
  theme: v.picklist(['light', 'dark']),
  created_at: timestampSchema,
  updated_at: timestampSchema,
})
export type AdminUser = v.InferOutput<typeof adminUserSchema>

export const adminUserResponseSchema = v.object({ user: adminUserSchema })
export type AdminUserResponse = v.InferOutput<typeof adminUserResponseSchema>

export const adminOidcIdentitySchema = v.object({
  id: v.number(),
  provider: v.string(),
  subject: v.string(),
  email: v.nullable(v.string()),
  preferred_username: v.nullable(v.string()),
  groups: v.unknown(),
  last_login_at: v.nullable(timestampSchema),
  created_at: timestampSchema,
  updated_at: timestampSchema,
})
export type AdminOidcIdentity = v.InferOutput<typeof adminOidcIdentitySchema>

export const adminOidcGrantSchema = v.object({
  id: v.number(),
  provider: v.string(),
  group_name: v.string(),
  namespace_name: v.nullable(v.string()),
  repository_name: v.nullable(v.string()),
  access: v.picklist(['pull', 'push', 'manage']),
  created_at: timestampSchema,
})
export type AdminOidcGrant = v.InferOutput<typeof adminOidcGrantSchema>

export const adminOwnedNamespaceSchema = v.object({
  id: v.number(),
  name: v.string(),
  kind: namespaceKindSchema,
  is_public: v.boolean(),
  repository_count: v.number(),
  member_count: v.number(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
})
export type AdminOwnedNamespace = v.InferOutput<
  typeof adminOwnedNamespaceSchema
>

export const adminMembershipSchema = v.object({
  id: v.number(),
  name: v.string(),
  role: namespaceMemberRoleSchema,
  created_at: timestampSchema,
})
export type AdminMembership = v.InferOutput<typeof adminMembershipSchema>

/** Admin app-password metadata (never the secret). */
export const adminAppPasswordSchema = v.object({
  id: v.number(),
  name: v.string(),
  category_id: v.nullable(v.number()),
  token_prefix: v.string(),
  token_suffix: v.string(),
  created_at: timestampSchema,
  last_used_at: v.nullable(timestampSchema),
})
export type AdminAppPassword = v.InferOutput<typeof adminAppPasswordSchema>

export const adminServiceAccountSchema = v.object({
  id: v.number(),
  name: v.string(),
  username: v.string(),
  description: v.nullable(v.string()),
  category_id: v.nullable(v.number()),
  token_prefix: v.string(),
  token_suffix: v.string(),
  created_at: timestampSchema,
  last_used_at: v.nullable(timestampSchema),
  grant_count: v.number(),
  ip_range_count: v.number(),
})
export type AdminServiceAccount = v.InferOutput<
  typeof adminServiceAccountSchema
>

export const adminSessionSchema = v.object({
  id: v.string(),
  user_agent: v.nullable(v.string()),
  ip: v.nullable(v.string()),
  created_at: timestampSchema,
  last_seen_at: timestampSchema,
  expires_at: timestampSchema,
  revoked: v.boolean(),
  active: v.boolean(),
})
export type AdminSession = v.InferOutput<typeof adminSessionSchema>

export const adminActivitySchema = v.object({
  id: v.number(),
  kind: v.string(),
  summary: v.string(),
  metadata: v.unknown(),
  created_at: timestampSchema,
})
export type AdminActivity = v.InferOutput<typeof adminActivitySchema>

export const adminUserDetailSchema = v.object({
  user: adminUserSchema,
  security: v.object({
    two_factor_enabled: v.boolean(),
    backup_codes_remaining: v.number(),
    active_sessions: v.number(),
    active_registry_refresh_tokens: v.number(),
  }),
  oidc_identities: v.array(adminOidcIdentitySchema),
  oidc_grants: v.array(adminOidcGrantSchema),
  namespaces_owned: v.array(adminOwnedNamespaceSchema),
  namespace_memberships: v.array(adminMembershipSchema),
  app_passwords: v.array(adminAppPasswordSchema),
  service_accounts: v.array(adminServiceAccountSchema),
  sessions: v.array(adminSessionSchema),
  stats: v.object({
    repository_count: v.number(),
    tag_count: v.number(),
    blob_bytes: v.number(),
    pull_count: v.number(),
    pull_events: v.number(),
  }),
  recent_login_events: v.array(loginEventSchema),
  recent_activity: v.array(adminActivitySchema),
})
export type AdminUserDetail = v.InferOutput<typeof adminUserDetailSchema>

export const adminTaskSchema = v.object({
  id: v.string(),
  kind: v.string(),
  status: v.picklist(['queued', 'running', 'succeeded', 'failed']),
  params: v.unknown(),
  result: v.nullable(v.unknown()),
  error: v.nullable(v.string()),
  actor_user_id: v.nullable(v.number()),
  actor_username: v.nullable(v.string()),
  created_at: timestampSchema,
  started_at: v.nullable(timestampSchema),
  finished_at: v.nullable(timestampSchema),
})
export type AdminTask = v.InferOutput<typeof adminTaskSchema>

export const adminTaskListSchema = v.object({
  items: v.array(adminTaskSchema),
})
export type AdminTaskList = v.InferOutput<typeof adminTaskListSchema>

export const adminAuditEntrySchema = v.object({
  id: v.number(),
  actor_user_id: v.nullable(v.number()),
  actor_username: v.string(),
  action: v.string(),
  target_kind: v.string(),
  target_id: v.nullable(v.number()),
  target_label: v.string(),
  summary: v.string(),
  metadata: v.unknown(),
  ip: v.nullable(v.string()),
  user_agent: v.nullable(v.string()),
  success: v.boolean(),
  error: v.nullable(v.string()),
  created_at: timestampSchema,
})
export type AdminAuditEntry = v.InferOutput<typeof adminAuditEntrySchema>

export const adminOverviewSchema = v.object({
  counts: v.object({
    users: v.number(),
    verified_users: v.number(),
    admin_users: v.number(),
    passwordless_users: v.number(),
    two_factor_users: v.number(),
    disabled_users: v.number(),
    namespaces: v.number(),
    user_namespaces: v.number(),
    workspaces: v.number(),
    repositories: v.number(),
    public_repositories: v.number(),
    hidden_repositories: v.number(),
    tags: v.number(),
    manifests: v.number(),
    blobs: v.number(),
    active_sessions: v.number(),
    uploads: v.number(),
    upload_bytes: v.number(),
    pulls_24h: v.number(),
    pushes_24h: v.number(),
    logins_24h: v.number(),
    failed_logins_24h: v.number(),
  }),
  storage: v.object({
    blob_bytes: v.number(),
    database_bytes: v.number(),
    database_wal_bytes: v.number(),
    top_repositories: v.array(
      v.object({ name: v.string(), size: v.number() }),
    ),
  }),
  runtime: v.object({
    version: v.string(),
    started_at: timestampSchema,
    uptime_seconds: v.number(),
    public_host: v.string(),
    base_url: v.string(),
    janitor_next_run: timestampSchema,
  }),
  series: v.object({
    signups: v.array(v.object({ day: v.string(), count: v.number() })),
    pulls: v.array(v.object({ day: v.string(), count: v.number() })),
    pushes: v.array(v.object({ day: v.string(), count: v.number() })),
  }),
  last_gc: v.nullable(adminTaskSchema),
  recent_tasks: v.array(adminTaskSchema),
  recent_audit: v.array(adminAuditEntrySchema),
})
export type AdminOverview = v.InferOutput<typeof adminOverviewSchema>

export const adminSystemSchema = v.object({
  version: v.string(),
  started_at: timestampSchema,
  uptime_seconds: v.number(),
  database: v.object({
    path: v.nullable(v.string()),
    bytes: v.number(),
    wal_bytes: v.number(),
  }),
  security: v.object({
    jwt_secret_configured: v.boolean(),
    brevo_key_configured: v.boolean(),
  }),
  config: v.object({
    public_host: v.string(),
    base_url: v.string(),
    registration_enabled: v.boolean(),
    local_login_enabled: v.boolean(),
    anonymous_access_enabled: v.boolean(),
    two_factor_enabled: v.boolean(),
    email_enabled: v.boolean(),
    email_sender: v.string(),
    captcha_enabled: v.boolean(),
    captcha_difficulty: v.number(),
    trust_proxy: v.boolean(),
    trusted_proxy_cidrs: v.array(v.string()),
    cookie_secure: v.boolean(),
    max_blob_size: v.nullable(v.number()),
    ttl: v.object({
      access_token_secs: v.number(),
      refresh_token_secs: v.number(),
      email_verification_secs: v.number(),
      password_reset_secs: v.number(),
      upload_session_secs: v.number(),
      registry_token_secs: v.number(),
      mfa_token_secs: v.number(),
      registry_refresh_token_secs: v.number(),
    }),
    gc_grace_secs: v.number(),
    rate_limits: v.object({
      login_per_minute: v.number(),
      register_per_hour: v.number(),
    }),
    caches: v.object({
      layer_max_bytes: v.number(),
      composed_bytes: v.number(),
      changes_bytes: v.number(),
      listing_bytes: v.number(),
      ttl_secs: v.number(),
      layer_max_scan_bytes: v.number(),
      layer_max_entries: v.number(),
    }),
  }),
  oidc_providers: v.array(
    v.object({
      id: v.string(),
      display_name: v.string(),
      issuer: v.string(),
      scopes: v.array(v.string()),
      groups_claim: v.string(),
      allow_signup: v.boolean(),
      callback_url: v.string(),
      mapping_count: v.number(),
      client_secret_configured: v.boolean(),
    }),
  ),
})
export type AdminSystem = v.InferOutput<typeof adminSystemSchema>

export const adminLoginEventSchema = v.object({
  id: v.number(),
  user_id: v.nullable(v.number()),
  username: v.nullable(v.string()),
  service_account_id: v.nullable(v.number()),
  service_account_username: v.nullable(v.string()),
  username_attempted: v.nullable(v.string()),
  success: v.boolean(),
  kind: v.string(),
  ip: v.nullable(v.string()),
  user_agent: v.nullable(v.string()),
  created_at: timestampSchema,
})
export type AdminLoginEvent = v.InferOutput<typeof adminLoginEventSchema>

export const adminRegistryEventSchema = v.object({
  id: v.number(),
  action: v.string(),
  repository_id: v.nullable(v.number()),
  repository_name: v.nullable(v.string()),
  reference: v.nullable(v.string()),
  digest: v.nullable(v.string()),
  media_type: v.nullable(v.string()),
  user_id: v.nullable(v.number()),
  username: v.nullable(v.string()),
  service_account_id: v.nullable(v.number()),
  service_account_username: v.nullable(v.string()),
  is_anonymous: v.boolean(),
  ip: v.nullable(v.string()),
  user_agent: v.nullable(v.string()),
  status: v.nullable(v.number()),
  created_at: timestampSchema,
})
export type AdminRegistryEvent = v.InferOutput<
  typeof adminRegistryEventSchema
>

export const adminNamespaceListItemSchema = v.object({
  id: v.number(),
  name: v.string(),
  kind: namespaceKindSchema,
  owner: v.nullable(adminUserRefSchema),
  description: v.nullable(v.string()),
  is_public: v.boolean(),
  repository_count: v.number(),
  member_count: v.number(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
})
export type AdminNamespaceListItem = v.InferOutput<
  typeof adminNamespaceListItemSchema
>

export const adminNamespaceMemberSchema = v.object({
  user: adminUserRefSchema,
  role: namespaceMemberRoleSchema,
  created_at: timestampSchema,
})
export type AdminNamespaceMember = v.InferOutput<
  typeof adminNamespaceMemberSchema
>

export const adminNamespaceRepositorySchema = v.object({
  id: v.number(),
  name: v.string(),
  path: v.string(),
  is_public: v.boolean(),
  description: v.nullable(v.string()),
  is_hidden: v.boolean(),
  tag_count: v.number(),
  size: v.number(),
  updated_at: timestampSchema,
})
export type AdminNamespaceRepository = v.InferOutput<
  typeof adminNamespaceRepositorySchema
>

export const adminNamespaceDetailSchema = v.object({
  namespace: adminNamespaceListItemSchema,
  members: v.array(adminNamespaceMemberSchema),
  repositories: v.array(adminNamespaceRepositorySchema),
})
export type AdminNamespaceDetail = v.InferOutput<
  typeof adminNamespaceDetailSchema
>

export const adminRepositoryListItemSchema = v.object({
  id: v.number(),
  namespace: v.string(),
  name: v.string(),
  path: v.string(),
  description: v.nullable(v.string()),
  is_public: v.boolean(),
  is_hidden: v.boolean(),
  tag_count: v.number(),
  size: v.number(),
  updated_at: timestampSchema,
  created_at: timestampSchema,
})
export type AdminRepositoryListItem = v.InferOutput<
  typeof adminRepositoryListItemSchema
>

export const adminRepositoryTagSchema = v.object({
  name: v.string(),
  digest: v.string(),
  size: v.number(),
  updated_at: timestampSchema,
})
export type AdminRepositoryTag = v.InferOutput<
  typeof adminRepositoryTagSchema
>

export const adminRepositoryDetailSchema = v.object({
  repository: v.object({
    id: v.number(),
    namespace: v.string(),
    name: v.string(),
    path: v.string(),
    description: v.nullable(v.string()),
    is_public: v.boolean(),
    is_hidden: v.boolean(),
    tag_count: v.number(),
    size: v.number(),
    updated_at: timestampSchema,
    created_at: timestampSchema,
    pull_count: v.number(),
    manifest_count: v.number(),
    created_by: v.nullable(adminUserRefSchema),
  }),
  tags: v.array(adminRepositoryTagSchema),
})
export type AdminRepositoryDetail = v.InferOutput<
  typeof adminRepositoryDetailSchema
>

export const adminCredentialAppPasswordSchema = v.object({
  id: v.number(),
  user_id: v.number(),
  username: v.string(),
  name: v.string(),
  category_id: v.nullable(v.number()),
  token_prefix: v.string(),
  token_suffix: v.string(),
  created_at: timestampSchema,
  last_used_at: v.nullable(timestampSchema),
})
export type AdminCredentialAppPassword = v.InferOutput<
  typeof adminCredentialAppPasswordSchema
>

export const adminCredentialServiceAccountSchema = v.object({
  id: v.number(),
  owner_user_id: v.number(),
  owner_username: v.string(),
  name: v.string(),
  username: v.string(),
  description: v.nullable(v.string()),
  category_id: v.nullable(v.number()),
  token_prefix: v.string(),
  token_suffix: v.string(),
  created_at: timestampSchema,
  last_used_at: v.nullable(timestampSchema),
  grant_count: v.number(),
  ip_range_count: v.number(),
})
export type AdminCredentialServiceAccount = v.InferOutput<
  typeof adminCredentialServiceAccountSchema
>

// Admin request payloads.

export const adminCreateUserSchema = v.object({
  username: v.string(),
  email: v.string(),
  password: v.optional(v.string()),
  first_name: v.optional(v.string()),
  last_name: v.optional(v.string()),
  email_verified: v.boolean(),
  is_admin: v.boolean(),
})
export type AdminCreateUser = v.InferOutput<typeof adminCreateUserSchema>

export const adminUpdateUserSchema = v.object({
  email: v.optional(v.string()),
  email_verified: v.optional(v.boolean()),
  first_name: v.optional(v.nullable(v.string())),
  last_name: v.optional(v.nullable(v.string())),
  bio: v.optional(v.nullable(v.string())),
  company: v.optional(v.nullable(v.string())),
  location: v.optional(v.nullable(v.string())),
  website: v.optional(v.nullable(v.string())),
  avatar_url: v.optional(v.nullable(v.string())),
  theme: v.optional(v.picklist(['light', 'dark'])),
  is_admin: v.optional(v.boolean()),
})
export type AdminUpdateUser = v.InferOutput<typeof adminUpdateUserSchema>

export const adminPasswordResetResultSchema = v.union([
  v.object({
    reset_url: v.string(),
    expires_at: timestampSchema,
    emailed: v.boolean(),
    email_delivery_enabled: v.boolean(),
  }),
  v.object({
    password: v.string(),
    generated: v.boolean(),
    must_change_password: v.boolean(),
  }),
])
export type AdminPasswordResetResult = v.InferOutput<
  typeof adminPasswordResetResultSchema
>

export const adminSetPasswordResultSchema = v.object({
  password_set: v.boolean(),
  must_change_password: v.boolean(),
})
export type AdminSetPasswordResult = v.InferOutput<
  typeof adminSetPasswordResultSchema
>

export const adminResendVerificationResultSchema = v.object({
  sent: v.boolean(),
  verify_url: v.string(),
  email_delivery_enabled: v.boolean(),
})
export type AdminResendVerificationResult = v.InferOutput<
  typeof adminResendVerificationResultSchema
>
