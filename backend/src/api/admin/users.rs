//! Administrator user management.
//!
//! Users are addressed by id (not username, which is immutable here). Every
//! mutation is written to `admin_audit`; destructive operations require the
//! target name to be typed back and respect the last-administrator rule.

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::QueryBuilder;

use crate::api::{Pagination, avatar_hash, load_user};
use crate::auth::middleware::Admin;
use crate::auth::password;
use crate::error::{ApiError, ApiResult};
use crate::logging::ClientIp;
use crate::models::{Activity, AppPassword, LoginEvent, Session, User};
use crate::state::AppState;

use super::shared::{
    AuditEntry, SameOrigin, ensure_other_admin, issue_email_token, like_pattern,
    normalize_optional, random_password, record_audit, reject_self, require_confirm, user_agent,
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/admin/users", get(list).post(create))
        .route("/api/admin/users/export", get(export))
        .route(
            "/api/admin/users/{id}",
            get(detail).patch(update).delete(delete_user),
        )
        .route("/api/admin/users/{id}/disable", post(disable))
        .route("/api/admin/users/{id}/enable", post(enable))
        .route("/api/admin/users/{id}/password-reset", post(password_reset))
        .route("/api/admin/users/{id}/password", post(set_password))
        .route("/api/admin/users/{id}/email/verify", post(verify_email))
        .route(
            "/api/admin/users/{id}/email/resend",
            post(resend_verification),
        )
        .route(
            "/api/admin/users/{id}/two-factor/reset",
            post(reset_two_factor),
        )
        .route(
            "/api/admin/users/{id}/sessions/revoke",
            post(revoke_sessions),
        )
        .route(
            "/api/admin/users/{id}/sessions/{session_id}",
            delete(revoke_session),
        )
        .route(
            "/api/admin/users/{id}/app-passwords/{app_password_id}",
            delete(revoke_app_password),
        )
        .route(
            "/api/admin/users/{id}/service-accounts/{account_id}",
            delete(delete_service_account),
        )
        .route(
            "/api/admin/users/{id}/oidc-identities/{identity_id}",
            delete(unlink_identity),
        )
}

// ---------------------------------------------------------------------------
// Directory
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct ListQuery {
    #[serde(default)]
    q: Option<String>,
    #[serde(default)]
    filter: Option<String>,
    #[serde(default)]
    sort: Option<String>,
    #[serde(default)]
    page: Option<i64>,
    #[serde(default)]
    per_page: Option<i64>,
}

#[derive(Debug, Serialize)]
struct UserListItem {
    id: i64,
    username: String,
    email: String,
    first_name: Option<String>,
    last_name: Option<String>,
    email_verified: bool,
    is_admin: bool,
    has_password: bool,
    two_factor_enabled: bool,
    disabled: bool,
    disabled_at: Option<DateTime<Utc>>,
    disabled_reason: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    last_login_at: Option<DateTime<Utc>>,
    repository_count: i64,
    avatar_hash: String,
}

#[derive(sqlx::FromRow)]
struct UserListRow {
    id: i64,
    username: String,
    email: String,
    first_name: Option<String>,
    last_name: Option<String>,
    email_verified: bool,
    is_admin: bool,
    has_password: bool,
    two_factor_enabled: bool,
    disabled_at: Option<DateTime<Utc>>,
    disabled_reason: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    last_login_at: Option<DateTime<Utc>>,
    repository_count: i64,
}

impl From<UserListRow> for UserListItem {
    fn from(row: UserListRow) -> Self {
        let avatar = avatar_hash(&row.email);
        Self {
            id: row.id,
            username: row.username,
            email: row.email,
            first_name: row.first_name,
            last_name: row.last_name,
            email_verified: row.email_verified,
            is_admin: row.is_admin,
            has_password: row.has_password,
            two_factor_enabled: row.two_factor_enabled,
            disabled: row.disabled_at.is_some(),
            disabled_at: row.disabled_at,
            disabled_reason: row.disabled_reason,
            created_at: row.created_at,
            updated_at: row.updated_at,
            last_login_at: row.last_login_at,
            repository_count: row.repository_count,
            avatar_hash: avatar,
        }
    }
}

const USER_LIST_SELECT: &str = "SELECT u.id, u.username, u.email, u.first_name, u.last_name, \
    u.email_verified, u.is_admin, u.totp_enabled AS two_factor_enabled, \
    (u.password_hash LIKE '$argon2%') AS has_password, \
    u.disabled_at, u.disabled_reason, u.created_at, u.updated_at, \
    (SELECT MAX(le.created_at) FROM login_events le \
      WHERE le.user_id = u.id AND le.success = 1 AND le.kind != 'refresh') AS last_login_at, \
    (SELECT COUNT(*) FROM repositories r JOIN namespaces n ON n.id = r.namespace_id \
      WHERE n.owner_user_id = u.id AND n.kind = 'user') AS repository_count \
    FROM users u WHERE 1=1";

fn push_user_filters(
    builder: &mut QueryBuilder<sqlx::Sqlite>,
    query: Option<&str>,
    filter: Option<&str>,
) -> ApiResult<()> {
    if let Some(query) = query.map(str::trim).filter(|q| !q.is_empty()) {
        let pattern = like_pattern(query);
        builder
            .push(" AND (u.username LIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\' OR u.email LIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\' OR COALESCE(u.first_name, '') LIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\' OR COALESCE(u.last_name, '') LIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\' OR (COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) LIKE ")
            .push_bind(pattern)
            .push(" ESCAPE '\\')");
    }
    match filter.unwrap_or("").trim() {
        "" | "all" => {}
        "admin" => {
            builder.push(" AND u.is_admin = 1");
        }
        "unverified" => {
            builder.push(" AND u.email_verified = 0");
        }
        "passwordless" => {
            builder.push(" AND u.password_hash NOT LIKE '$argon2%'");
        }
        "two_factor" => {
            builder.push(" AND u.totp_enabled = 1");
        }
        "disabled" => {
            builder.push(" AND u.disabled_at IS NOT NULL");
        }
        "active" => {
            builder.push(" AND u.disabled_at IS NULL");
        }
        other => {
            return Err(ApiError::bad_request(format!("unknown filter `{other}`")));
        }
    }
    Ok(())
}

async fn list(
    State(state): State<AppState>,
    Admin(_ctx): Admin,
    Query(query): Query<ListQuery>,
) -> ApiResult<Response> {
    let pagination = Pagination::from_parts(query.page, query.per_page);

    let mut count = QueryBuilder::<sqlx::Sqlite>::new("SELECT COUNT(*) FROM users u WHERE 1=1");
    push_user_filters(&mut count, query.q.as_deref(), query.filter.as_deref())?;
    let total: i64 = count.build_query_scalar().fetch_one(&state.db).await?;

    let mut rows = QueryBuilder::<sqlx::Sqlite>::new(USER_LIST_SELECT);
    push_user_filters(&mut rows, query.q.as_deref(), query.filter.as_deref())?;
    match query.sort.as_deref().unwrap_or("created").trim() {
        "created" => {
            rows.push(" ORDER BY u.created_at DESC, u.id DESC");
        }
        "username" => {
            rows.push(" ORDER BY u.username COLLATE NOCASE ASC");
        }
        "last_login" => {
            rows.push(
                " ORDER BY last_login_at IS NULL, last_login_at DESC, u.username COLLATE NOCASE",
            );
        }
        "repositories" => {
            rows.push(" ORDER BY repository_count DESC, u.username COLLATE NOCASE");
        }
        other => {
            return Err(ApiError::bad_request(format!("unknown sort `{other}`")));
        }
    }
    rows.push(" LIMIT ").push_bind(pagination.per_page);
    rows.push(" OFFSET ").push_bind(pagination.offset() as i64);
    let items: Vec<UserListItem> = rows
        .build_query_as::<UserListRow>()
        .fetch_all(&state.db)
        .await?
        .into_iter()
        .map(UserListItem::from)
        .collect();

    Ok(Json(pagination.envelope(items, total)).into_response())
}

/// CSV export of the filtered directory (no pagination; capped at 100k rows).
async fn export(
    State(state): State<AppState>,
    Admin(_ctx): Admin,
    Query(query): Query<ListQuery>,
) -> ApiResult<Response> {
    let mut rows = QueryBuilder::<sqlx::Sqlite>::new(USER_LIST_SELECT);
    push_user_filters(&mut rows, query.q.as_deref(), query.filter.as_deref())?;
    rows.push(" ORDER BY u.username COLLATE NOCASE ASC LIMIT 100000");
    let rows: Vec<UserListRow> = rows
        .build_query_as::<UserListRow>()
        .fetch_all(&state.db)
        .await?;

    fn quoted(value: &str) -> String {
        format!("\"{}\"", value.replace('"', "\"\""))
    }
    fn optional(value: Option<&str>) -> String {
        quoted(value.unwrap_or_default())
    }

    let mut csv = String::from(
        "id,username,email,first_name,last_name,email_verified,is_admin,has_password,\
         two_factor_enabled,disabled,created_at,last_login_at,repository_count\n",
    );
    for row in rows {
        csv.push_str(&format!(
            "{},{},{},{},{},{},{},{},{},{},{},{},{}\n",
            row.id,
            quoted(&row.username),
            quoted(&row.email),
            optional(row.first_name.as_deref()),
            optional(row.last_name.as_deref()),
            row.email_verified,
            row.is_admin,
            row.has_password,
            row.two_factor_enabled,
            row.disabled_at.is_some(),
            quoted(&row.created_at.to_rfc3339()),
            quoted(
                &row.last_login_at
                    .map(|value| value.to_rfc3339())
                    .unwrap_or_default()
            ),
            row.repository_count,
        ));
    }

    Ok((
        [
            (axum::http::header::CONTENT_TYPE, "text/csv; charset=utf-8"),
            (
                axum::http::header::CONTENT_DISPOSITION,
                "attachment; filename=\"lighthouse-users.csv\"",
            ),
        ],
        csv,
    )
        .into_response())
}

#[derive(Debug, Serialize)]
struct AdminUserView {
    id: i64,
    username: String,
    email: String,
    first_name: Option<String>,
    last_name: Option<String>,
    email_verified: bool,
    is_admin: bool,
    has_password: bool,
    must_change_password: bool,
    disabled: bool,
    disabled_at: Option<DateTime<Utc>>,
    disabled_reason: Option<String>,
    disabled_by_user_id: Option<i64>,
    bio: Option<String>,
    company: Option<String>,
    location: Option<String>,
    website: Option<String>,
    avatar_url: Option<String>,
    avatar_hash: String,
    theme: String,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl From<&User> for AdminUserView {
    fn from(user: &User) -> Self {
        Self {
            id: user.id,
            username: user.username.clone(),
            email: user.email.clone(),
            first_name: user.first_name.clone(),
            last_name: user.last_name.clone(),
            email_verified: user.email_verified,
            is_admin: user.is_admin,
            has_password: password::has_password(&user.password_hash),
            must_change_password: user.must_change_password,
            disabled: user.disabled_at.is_some(),
            disabled_at: user.disabled_at,
            disabled_reason: user.disabled_reason.clone(),
            disabled_by_user_id: user.disabled_by_user_id,
            bio: user.bio.clone(),
            company: user.company.clone(),
            location: user.location.clone(),
            website: user.website.clone(),
            avatar_url: user.avatar_url.clone(),
            avatar_hash: avatar_hash(&user.email),
            theme: user.theme.clone(),
            created_at: user.created_at,
            updated_at: user.updated_at,
        }
    }
}

#[derive(sqlx::FromRow)]
struct OidcIdentityRow {
    id: i64,
    provider: String,
    subject: String,
    email: Option<String>,
    preferred_username: Option<String>,
    groups: String,
    last_login_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
struct OidcIdentityView {
    id: i64,
    provider: String,
    subject: String,
    email: Option<String>,
    preferred_username: Option<String>,
    groups: Value,
    last_login_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl From<OidcIdentityRow> for OidcIdentityView {
    fn from(row: OidcIdentityRow) -> Self {
        Self {
            id: row.id,
            provider: row.provider,
            subject: row.subject,
            email: row.email,
            preferred_username: row.preferred_username,
            groups: serde_json::from_str(&row.groups).unwrap_or_else(|_| json!([])),
            last_login_at: row.last_login_at,
            created_at: row.created_at,
            updated_at: row.updated_at,
        }
    }
}

#[derive(Debug, Serialize, sqlx::FromRow)]
struct OidcGrantView {
    id: i64,
    provider: String,
    group_name: String,
    namespace_name: Option<String>,
    repository_name: Option<String>,
    access: String,
    created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
struct OwnedNamespaceView {
    id: i64,
    name: String,
    kind: String,
    is_public: bool,
    repository_count: i64,
    member_count: i64,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
struct MembershipView {
    id: i64,
    name: String,
    role: String,
    created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
struct AppPasswordView {
    id: i64,
    name: String,
    category_id: Option<i64>,
    token_prefix: String,
    token_suffix: String,
    created_at: DateTime<Utc>,
    last_used_at: Option<DateTime<Utc>>,
}

impl From<&AppPassword> for AppPasswordView {
    fn from(row: &AppPassword) -> Self {
        Self {
            id: row.id,
            name: row.name.clone(),
            category_id: row.category_id,
            token_prefix: row.token_prefix.clone(),
            token_suffix: row.token_suffix.clone(),
            created_at: row.created_at,
            last_used_at: row.last_used_at,
        }
    }
}

#[derive(Debug, Serialize, sqlx::FromRow)]
struct ServiceAccountView {
    id: i64,
    name: String,
    username: String,
    description: Option<String>,
    category_id: Option<i64>,
    token_prefix: String,
    token_suffix: String,
    created_at: DateTime<Utc>,
    last_used_at: Option<DateTime<Utc>>,
    grant_count: i64,
    ip_range_count: i64,
}

#[derive(Debug, Serialize)]
struct SessionView {
    id: String,
    user_agent: Option<String>,
    ip: Option<String>,
    created_at: DateTime<Utc>,
    last_seen_at: DateTime<Utc>,
    expires_at: DateTime<Utc>,
    revoked: bool,
    active: bool,
}

impl From<&Session> for SessionView {
    fn from(row: &Session) -> Self {
        Self {
            id: row.id.clone(),
            user_agent: row.user_agent.clone(),
            ip: row.ip.clone(),
            created_at: row.created_at,
            last_seen_at: row.last_seen_at,
            expires_at: row.expires_at,
            revoked: row.revoked_at.is_some(),
            active: row.revoked_at.is_none() && row.expires_at > Utc::now(),
        }
    }
}

#[derive(Debug, Serialize)]
struct ActivityView {
    id: i64,
    kind: String,
    summary: String,
    metadata: Value,
    created_at: DateTime<Utc>,
}

async fn detail(
    State(state): State<AppState>,
    Admin(_ctx): Admin,
    Path(id): Path<i64>,
) -> ApiResult<Response> {
    let user = load_user(&state.db, id).await?;
    let two_factor = crate::auth::two_factor::status(&state.db, id).await?;

    let identities: Vec<OidcIdentityView> = sqlx::query_as::<_, OidcIdentityRow>(
        "SELECT id, provider, subject, email, preferred_username, groups, last_login_at, \
                created_at, updated_at FROM oidc_identities WHERE user_id = ? \
         ORDER BY provider, id",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .map(OidcIdentityView::from)
    .collect();

    let grants = sqlx::query_as::<_, OidcGrantView>(
        "SELECT id, provider, group_name, namespace_name, repository_name, access, created_at \
         FROM oidc_grants WHERE user_id = ? ORDER BY namespace_name, repository_name, id",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;

    let namespaces_owned = sqlx::query_as::<_, OwnedNamespaceView>(
        "SELECT n.id, n.name, n.kind, n.is_public, n.created_at, n.updated_at, \
                (SELECT COUNT(*) FROM repositories r WHERE r.namespace_id = n.id) AS repository_count, \
                (SELECT COUNT(*) FROM namespace_members m WHERE m.namespace_id = n.id) AS member_count \
         FROM namespaces n WHERE n.owner_user_id = ? ORDER BY n.name COLLATE NOCASE",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;

    let memberships = sqlx::query_as::<_, MembershipView>(
        "SELECT n.id, n.name, m.role, m.created_at \
         FROM namespace_members m JOIN namespaces n ON n.id = m.namespace_id \
         WHERE m.user_id = ? ORDER BY n.name COLLATE NOCASE",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;

    let app_passwords: Vec<AppPasswordView> = sqlx::query_as::<_, AppPassword>(
        "SELECT * FROM app_passwords WHERE user_id = ? ORDER BY created_at, id",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?
    .iter()
    .map(AppPasswordView::from)
    .collect();

    let service_accounts = sqlx::query_as::<_, ServiceAccountView>(
        "SELECT a.id, a.name, a.username, a.description, a.category_id, a.token_prefix, \
                a.token_suffix, a.created_at, a.last_used_at, \
                (SELECT COUNT(*) FROM service_account_grants g WHERE g.service_account_id = a.id) AS grant_count, \
                (SELECT COUNT(*) FROM service_account_ip_ranges i WHERE i.service_account_id = a.id) AS ip_range_count \
         FROM service_accounts a WHERE a.owner_user_id = ? ORDER BY a.created_at, a.id",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;

    let sessions: Vec<SessionView> = sqlx::query_as::<_, Session>(
        "SELECT * FROM sessions WHERE user_id = ? ORDER BY created_at DESC",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?
    .iter()
    .map(SessionView::from)
    .collect();

    let recent_login_events = sqlx::query_as::<_, LoginEvent>(
        "SELECT * FROM login_events WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 20",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;

    let recent_activity: Vec<ActivityView> = sqlx::query_as::<_, Activity>(
        "SELECT * FROM activity WHERE actor_user_id = ? ORDER BY created_at DESC, id DESC LIMIT 20",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .map(|row| ActivityView {
        id: row.id,
        kind: row.kind,
        summary: row.summary,
        metadata: super::shared::parse_metadata(row.metadata),
        created_at: row.created_at,
    })
    .collect();

    let repository_ids: Vec<i64> = namespaces_owned
        .iter()
        .filter(|namespace| namespace.kind == "user")
        .flat_map(|namespace| {
            // The query below needs ids, not names; resolved separately.
            std::iter::once(namespace.id)
        })
        .collect();
    let mut personal_repository_ids: Vec<i64> = Vec::new();
    if !repository_ids.is_empty() {
        let placeholders = vec!["?"; repository_ids.len()].join(",");
        let sql = format!("SELECT id FROM repositories WHERE namespace_id IN ({placeholders})");
        let mut query = sqlx::query_scalar::<_, i64>(sqlx::AssertSqlSafe(sql));
        for namespace_id in &repository_ids {
            query = query.bind(*namespace_id);
        }
        personal_repository_ids = query.fetch_all(&state.db).await?;
    }
    let mut blob_bytes = 0i64;
    if !personal_repository_ids.is_empty() {
        let rows = crate::api::load_tag_blob_rows(&state).await?;
        let sizes = crate::api::repository_size_map(&rows);
        for repository_id in &personal_repository_ids {
            if let Some((total, _)) = sizes.get(repository_id) {
                blob_bytes += total;
            }
        }
    }
    let tag_count: i64 = if personal_repository_ids.is_empty() {
        0
    } else {
        let placeholders = vec!["?"; personal_repository_ids.len()].join(",");
        let sql = format!("SELECT COUNT(*) FROM tags WHERE repository_id IN ({placeholders})");
        let mut query = sqlx::query_scalar::<_, i64>(sqlx::AssertSqlSafe(sql));
        for repository_id in &personal_repository_ids {
            query = query.bind(*repository_id);
        }
        query.fetch_one(&state.db).await?
    };
    let pull_count: i64 = if personal_repository_ids.is_empty() {
        0
    } else {
        let placeholders = vec!["?"; personal_repository_ids.len()].join(",");
        let sql = format!(
            "SELECT COALESCE(SUM(pulls), 0) FROM pull_stats WHERE repository_id IN ({placeholders})"
        );
        let mut query = sqlx::query_scalar::<_, i64>(sqlx::AssertSqlSafe(sql));
        for repository_id in &personal_repository_ids {
            query = query.bind(*repository_id);
        }
        query.fetch_one(&state.db).await?
    };
    let pull_events: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM pull_events WHERE user_id = ?")
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    let active_refresh_tokens: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM registry_refresh_tokens \
         WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?",
    )
    .bind(id)
    .bind(Utc::now())
    .fetch_one(&state.db)
    .await?;

    let body = json!({
        "user": AdminUserView::from(&user),
        "security": {
            "two_factor_enabled": two_factor.enabled,
            "backup_codes_remaining": two_factor.backup_codes_remaining,
            "active_sessions": sessions.iter().filter(|session| session.active).count(),
            "active_registry_refresh_tokens": active_refresh_tokens,
        },
        "oidc_identities": identities,
        "oidc_grants": grants,
        "namespaces_owned": namespaces_owned,
        "namespace_memberships": memberships,
        "app_passwords": app_passwords,
        "service_accounts": service_accounts,
        "sessions": sessions,
        "stats": {
            "repository_count": personal_repository_ids.len(),
            "tag_count": tag_count,
            "blob_bytes": blob_bytes,
            "pull_count": pull_count,
            "pull_events": pull_events,
        },
        "recent_login_events": recent_login_events,
        "recent_activity": recent_activity,
    });
    Ok(Json(body).into_response())
}

// ---------------------------------------------------------------------------
// Create / update
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct CreateUser {
    username: String,
    email: String,
    #[serde(default)]
    password: Option<String>,
    #[serde(default)]
    first_name: Option<String>,
    #[serde(default)]
    last_name: Option<String>,
    #[serde(default = "default_true")]
    email_verified: bool,
    #[serde(default)]
    is_admin: bool,
}

fn default_true() -> bool {
    true
}

async fn create(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    headers: HeaderMap,
    client_ip: ClientIp,
    Json(request): Json<CreateUser>,
) -> ApiResult<Response> {
    let username = crate::auth::handlers::validate_username(&request.username)?;
    let email = crate::auth::handlers::validate_email(&request.email)?;
    let password_hash = match request
        .password
        .as_deref()
        .filter(|value| !value.is_empty())
    {
        Some(value) => {
            crate::auth::handlers::validate_password(value)?;
            password::hash_password(value)?
        }
        // SSO-only account: a sentinel that can never verify as a password.
        None => format!("!oidc-{}", random_password()),
    };
    let namespace_taken: Option<i64> =
        sqlx::query_scalar("SELECT id FROM namespaces WHERE name = ? COLLATE NOCASE LIMIT 1")
            .bind(&username)
            .fetch_optional(&state.db)
            .await?;
    if namespace_taken.is_some() {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "namespace_taken",
            "that namespace is not available",
        ));
    }

    let now = Utc::now();
    let mut tx = state.db.begin().await?;
    let inserted = sqlx::query(
        "INSERT INTO users \
         (username, email, first_name, last_name, password_hash, email_verified, is_admin, \
          theme, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, 'light', ?, ?)",
    )
    .bind(&username)
    .bind(&email)
    .bind(normalize_optional(request.first_name))
    .bind(normalize_optional(request.last_name))
    .bind(&password_hash)
    .bind(request.email_verified)
    .bind(request.is_admin)
    .bind(now)
    .bind(now)
    .execute(&mut *tx)
    .await;
    let inserted = match inserted {
        Ok(result) => result,
        Err(err) => {
            tx.rollback().await.ok();
            if crate::auth::handlers::is_unique_violation(&err) {
                return Err(ApiError::new(
                    StatusCode::CONFLICT,
                    "conflict",
                    "username or e-mail already registered",
                ));
            }
            return Err(err.into());
        }
    };
    let id = inserted.last_insert_rowid();
    sqlx::query(
        "INSERT INTO namespaces (name, kind, owner_user_id, description, is_public, created_at, updated_at) \
         VALUES (?, 'user', ?, NULL, 1, ?, ?)",
    )
    .bind(&username)
    .bind(id)
    .bind(now)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    let user = load_user(&state.db, id).await?;
    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "user.create",
            target_kind: "user",
            target_id: Some(id),
            target_label: &username,
            summary: format!("created user {username}"),
            metadata: Some(json!({
                "email_verified": request.email_verified,
                "is_admin": request.is_admin,
                "has_password": request.password.is_some(),
            })),
            success: true,
            error: None,
            ip: client_ip.0.as_deref(),
            user_agent: user_agent(&headers).as_deref(),
        },
    )
    .await;

    Ok((
        StatusCode::CREATED,
        Json(json!({ "user": AdminUserView::from(&user) })),
    )
        .into_response())
}

#[derive(Debug, Deserialize)]
struct UpdateUser {
    #[serde(default)]
    email: Option<String>,
    #[serde(default)]
    email_verified: Option<bool>,
    #[serde(
        default,
        deserialize_with = "super::shared::deserialize_present_option"
    )]
    first_name: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "super::shared::deserialize_present_option"
    )]
    last_name: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "super::shared::deserialize_present_option"
    )]
    bio: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "super::shared::deserialize_present_option"
    )]
    company: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "super::shared::deserialize_present_option"
    )]
    location: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "super::shared::deserialize_present_option"
    )]
    website: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "super::shared::deserialize_present_option"
    )]
    avatar_url: Option<Option<String>>,
    #[serde(default)]
    theme: Option<String>,
    #[serde(default)]
    is_admin: Option<bool>,
    /// Present so a client sending an edit form built around a username gets a
    /// clear rejection instead of a silent no-op.
    #[serde(default)]
    username: Option<String>,
}

async fn update(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path(id): Path<i64>,
    headers: HeaderMap,
    client_ip: ClientIp,
    Json(request): Json<UpdateUser>,
) -> ApiResult<Response> {
    if request.username.is_some() {
        return Err(ApiError::bad_request(
            "usernames are immutable; rename is not supported",
        ));
    }
    let user = load_user(&state.db, id).await?;
    let mut changed: Vec<&str> = Vec::new();

    if let Some(is_admin) = request.is_admin
        && is_admin != user.is_admin
    {
        if !is_admin {
            reject_self(&ctx, id, "remove administrator access from")?;
            ensure_other_admin(&state.db, id).await?;
        }
        sqlx::query("UPDATE users SET is_admin = ?, updated_at = ? WHERE id = ?")
            .bind(is_admin)
            .bind(Utc::now())
            .bind(id)
            .execute(&state.db)
            .await?;
        changed.push("is_admin");
    }

    let mut email_changed = false;
    if let Some(email) = request.email.as_deref() {
        let email = crate::auth::handlers::validate_email(email)?;
        if !email.eq_ignore_ascii_case(&user.email) {
            let taken: Option<i64> = sqlx::query_scalar(
                "SELECT id FROM users WHERE email = ? COLLATE NOCASE AND id != ? LIMIT 1",
            )
            .bind(&email)
            .bind(id)
            .fetch_optional(&state.db)
            .await?;
            if taken.is_some() {
                return Err(ApiError::new(
                    StatusCode::CONFLICT,
                    "email_taken",
                    "that e-mail address is already registered",
                ));
            }
            let verified = request.email_verified.unwrap_or(false);
            sqlx::query(
                "UPDATE users SET email = ?, email_verified = ?, updated_at = ? WHERE id = ?",
            )
            .bind(&email)
            .bind(verified)
            .bind(Utc::now())
            .bind(id)
            .execute(&state.db)
            .await?;
            changed.push("email");
            changed.push("email_verified");
            email_changed = true;
        }
    }
    if let Some(verified) = request.email_verified
        && !email_changed
        && verified != user.email_verified
    {
        sqlx::query("UPDATE users SET email_verified = ?, updated_at = ? WHERE id = ?")
            .bind(verified)
            .bind(Utc::now())
            .bind(id)
            .execute(&state.db)
            .await?;
        changed.push("email_verified");
    }

    let now = Utc::now();
    let set_profile = |column: &'static str, value: Option<String>| {
        // Values are fixed column names from this function only.
        let sql = format!("UPDATE users SET {column} = ?, updated_at = ? WHERE id = ?");
        sqlx::query(sqlx::AssertSqlSafe(sql))
            .bind(value)
            .bind(now)
            .bind(id)
    };
    let mut profile_changed: Vec<&str> = Vec::new();
    if let Some(value) = request.first_name {
        set_profile("first_name", normalize_optional(value))
            .execute(&state.db)
            .await?;
        profile_changed.push("first_name");
    }
    if let Some(value) = request.last_name {
        set_profile("last_name", normalize_optional(value))
            .execute(&state.db)
            .await?;
        profile_changed.push("last_name");
    }
    if let Some(value) = request.bio {
        set_profile("bio", normalize_optional(value))
            .execute(&state.db)
            .await?;
        profile_changed.push("bio");
    }
    if let Some(value) = request.company {
        set_profile("company", normalize_optional(value))
            .execute(&state.db)
            .await?;
        profile_changed.push("company");
    }
    if let Some(value) = request.location {
        set_profile("location", normalize_optional(value))
            .execute(&state.db)
            .await?;
        profile_changed.push("location");
    }
    if let Some(value) = request.website {
        set_profile("website", normalize_optional(value))
            .execute(&state.db)
            .await?;
        profile_changed.push("website");
    }
    if let Some(value) = request.avatar_url {
        set_profile("avatar_url", normalize_optional(value))
            .execute(&state.db)
            .await?;
        profile_changed.push("avatar_url");
    }
    if let Some(theme) = request.theme.as_deref() {
        if theme != "light" && theme != "dark" {
            return Err(ApiError::bad_request("theme must be `light` or `dark`"));
        }
        sqlx::query("UPDATE users SET theme = ?, updated_at = ? WHERE id = ?")
            .bind(theme)
            .bind(now)
            .bind(id)
            .execute(&state.db)
            .await?;
        profile_changed.push("theme");
    }
    changed.extend(profile_changed);

    if changed.is_empty() {
        return Err(ApiError::bad_request("no changes supplied"));
    }

    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "user.update",
            target_kind: "user",
            target_id: Some(id),
            target_label: &user.username,
            summary: format!("updated user {}", user.username),
            metadata: Some(json!({ "fields": changed })),
            success: true,
            error: None,
            ip: client_ip.0.as_deref(),
            user_agent: user_agent(&headers).as_deref(),
        },
    )
    .await;

    let user = load_user(&state.db, id).await?;
    Ok(Json(json!({ "user": AdminUserView::from(&user) })).into_response())
}

// ---------------------------------------------------------------------------
// Suspension
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct DisableUser {
    #[serde(default)]
    reason: Option<String>,
    confirm: String,
}

async fn disable(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path(id): Path<i64>,
    headers: HeaderMap,
    client_ip: ClientIp,
    Json(request): Json<DisableUser>,
) -> ApiResult<Response> {
    let user = load_user(&state.db, id).await?;
    require_confirm(&user.username, &request.confirm)?;
    reject_self(&ctx, id, "suspend")?;
    ensure_other_admin(&state.db, id).await?;
    if user.disabled_at.is_some() {
        return Err(ApiError::conflict("account is already suspended"));
    }

    sqlx::query(
        "UPDATE users SET disabled_at = ?, disabled_reason = ?, disabled_by_user_id = ?, \
         updated_at = ? WHERE id = ?",
    )
    .bind(Utc::now())
    .bind(normalize_optional(request.reason))
    .bind(ctx.user_id)
    .bind(Utc::now())
    .bind(id)
    .execute(&state.db)
    .await?;
    let revoked = crate::auth::sessions::revoke_all_for_user(&state, id).await?;
    crate::auth::registry_refresh::revoke_for_user(&state, id).await?;

    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "user.disable",
            target_kind: "user",
            target_id: Some(id),
            target_label: &user.username,
            summary: format!("suspended user {}", user.username),
            metadata: Some(json!({ "revoked_sessions": revoked })),
            success: true,
            error: None,
            ip: client_ip.0.as_deref(),
            user_agent: user_agent(&headers).as_deref(),
        },
    )
    .await;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn enable(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path(id): Path<i64>,
    headers: HeaderMap,
    client_ip: ClientIp,
) -> ApiResult<Response> {
    let user = load_user(&state.db, id).await?;
    if user.disabled_at.is_none() {
        return Err(ApiError::conflict("account is not suspended"));
    }
    sqlx::query(
        "UPDATE users SET disabled_at = NULL, disabled_reason = NULL, \
         disabled_by_user_id = NULL, updated_at = ? WHERE id = ?",
    )
    .bind(Utc::now())
    .bind(id)
    .execute(&state.db)
    .await?;
    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "user.enable",
            target_kind: "user",
            target_id: Some(id),
            target_label: &user.username,
            summary: format!("reinstated user {}", user.username),
            metadata: None,
            success: true,
            error: None,
            ip: client_ip.0.as_deref(),
            user_agent: user_agent(&headers).as_deref(),
        },
    )
    .await;
    Ok(StatusCode::NO_CONTENT.into_response())
}

// ---------------------------------------------------------------------------
// Password management
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct PasswordReset {
    /// `link`, `email` or `temporary`.
    mode: String,
    #[serde(default)]
    password: Option<String>,
    #[serde(default)]
    must_change: Option<bool>,
}

async fn password_reset(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path(id): Path<i64>,
    headers: HeaderMap,
    client_ip: ClientIp,
    Json(request): Json<PasswordReset>,
) -> ApiResult<Response> {
    let user = load_user(&state.db, id).await?;
    let mode = request.mode.trim().to_ascii_lowercase();

    if mode == "temporary" {
        let (plaintext, generated) = match request
            .password
            .as_deref()
            .filter(|value| !value.is_empty())
        {
            Some(value) => {
                crate::auth::handlers::validate_password(value)?;
                (value.to_string(), false)
            }
            None => (random_password(), true),
        };
        let must_change = request.must_change.unwrap_or(true);
        let hash = password::hash_password(&plaintext)?;
        sqlx::query(
            "UPDATE users SET password_hash = ?, must_change_password = ?, updated_at = ? WHERE id = ?",
        )
        .bind(&hash)
        .bind(must_change)
        .bind(Utc::now())
        .bind(id)
        .execute(&state.db)
        .await?;
        crate::auth::sessions::revoke_all_for_user(&state, id).await?;
        crate::auth::registry_refresh::revoke_for_user(&state, id).await?;

        record_audit(
            &state.db,
            AuditEntry {
                actor: &ctx,
                action: "user.password_reset",
                target_kind: "user",
                target_id: Some(id),
                target_label: &user.username,
                summary: format!("set a temporary password for {}", user.username),
                metadata: Some(
                    json!({ "mode": mode, "generated": generated, "must_change": must_change }),
                ),
                success: true,
                error: None,
                ip: client_ip.0.as_deref(),
                user_agent: user_agent(&headers).as_deref(),
            },
        )
        .await;

        return Ok(Json(json!({
            "password": plaintext,
            "generated": generated,
            "must_change_password": must_change,
        }))
        .into_response());
    }

    if !password::has_password(&user.password_hash) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "password_not_set",
            "this account signs in with OpenID Connect; set a temporary password instead",
        ));
    }
    if mode != "link" && mode != "email" {
        return Err(ApiError::bad_request(
            "mode must be `link`, `email` or `temporary`",
        ));
    }

    let token = issue_email_token(
        &state.db,
        id,
        crate::auth::tokens::EMAIL_KIND_RESET,
        state.config.password_reset_ttl_secs,
    )
    .await?;
    let reset_url = format!(
        "{}/reset-password?token={}",
        state.config.base_url.trim_end_matches('/'),
        token
    );
    let emailed = if mode == "email" {
        crate::email::send_password_reset_email(&state.config, &user.email, &user.username, &token)
            .await;
        true
    } else {
        false
    };

    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "user.password_reset",
            target_kind: "user",
            target_id: Some(id),
            target_label: &user.username,
            summary: format!("created a password reset link for {}", user.username),
            metadata: Some(json!({ "mode": mode })),
            success: true,
            error: None,
            ip: client_ip.0.as_deref(),
            user_agent: user_agent(&headers).as_deref(),
        },
    )
    .await;

    Ok(Json(json!({
        "reset_url": reset_url,
        "expires_at": Utc::now() + chrono::Duration::seconds(state.config.password_reset_ttl_secs),
        "emailed": emailed,
        "email_delivery_enabled": state.config.email_enabled,
    }))
    .into_response())
}

#[derive(Debug, Deserialize)]
struct SetPassword {
    /// Missing or `null` removes the password and leaves the account SSO-only.
    #[serde(default)]
    password: Option<String>,
    #[serde(default)]
    must_change: Option<bool>,
}

async fn set_password(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path(id): Path<i64>,
    headers: HeaderMap,
    client_ip: ClientIp,
    Json(request): Json<SetPassword>,
) -> ApiResult<Response> {
    let user = load_user(&state.db, id).await?;
    let now = Utc::now();
    let mut must_change_password = false;
    let password_set = match request
        .password
        .as_deref()
        .filter(|value| !value.is_empty())
    {
        Some(value) => {
            crate::auth::handlers::validate_password(value)?;
            let must_change = request.must_change.unwrap_or(true);
            must_change_password = must_change;
            let hash = password::hash_password(value)?;
            sqlx::query(
                "UPDATE users SET password_hash = ?, must_change_password = ?, updated_at = ? WHERE id = ?",
            )
            .bind(&hash)
            .bind(must_change)
            .bind(now)
            .bind(id)
            .execute(&state.db)
            .await?;
            true
        }
        None => {
            // Removing the password is only safe when an SSO identity remains.
            let identities: i64 =
                sqlx::query_scalar("SELECT COUNT(*) FROM oidc_identities WHERE user_id = ?")
                    .bind(id)
                    .fetch_one(&state.db)
                    .await?;
            if identities == 0 {
                return Err(ApiError::bad_request(
                    "cannot remove the only sign-in method; link an OpenID Connect identity first",
                ));
            }
            let sentinel = format!("!oidc-{}", random_password());
            sqlx::query(
                "UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?",
            )
            .bind(&sentinel)
            .bind(now)
            .bind(id)
            .execute(&state.db)
            .await?;
            false
        }
    };
    crate::auth::sessions::revoke_all_for_user(&state, id).await?;
    crate::auth::registry_refresh::revoke_for_user(&state, id).await?;

    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: if password_set {
                "user.password_set"
            } else {
                "user.password_clear"
            },
            target_kind: "user",
            target_id: Some(id),
            target_label: &user.username,
            summary: if password_set {
                format!("set a password for {}", user.username)
            } else {
                format!("removed the password for {}", user.username)
            },
            metadata: None,
            success: true,
            error: None,
            ip: client_ip.0.as_deref(),
            user_agent: user_agent(&headers).as_deref(),
        },
    )
    .await;

    Ok(Json(json!({
        "password_set": password_set,
        "must_change_password": must_change_password,
    }))
    .into_response())
}

// ---------------------------------------------------------------------------
// E-mail verification
// ---------------------------------------------------------------------------

async fn verify_email(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path(id): Path<i64>,
    headers: HeaderMap,
    client_ip: ClientIp,
) -> ApiResult<Response> {
    let user = load_user(&state.db, id).await?;
    sqlx::query("UPDATE users SET email_verified = 1, updated_at = ? WHERE id = ?")
        .bind(Utc::now())
        .bind(id)
        .execute(&state.db)
        .await?;
    sqlx::query(
        "UPDATE email_tokens SET used_at = ? WHERE user_id = ? AND kind = 'verify_email' AND used_at IS NULL",
    )
    .bind(Utc::now())
    .bind(id)
    .execute(&state.db)
    .await?;
    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "user.email_verify",
            target_kind: "user",
            target_id: Some(id),
            target_label: &user.username,
            summary: format!("marked {} as verified", user.email),
            metadata: None,
            success: true,
            error: None,
            ip: client_ip.0.as_deref(),
            user_agent: user_agent(&headers).as_deref(),
        },
    )
    .await;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn resend_verification(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path(id): Path<i64>,
    headers: HeaderMap,
    client_ip: ClientIp,
) -> ApiResult<Response> {
    let user = load_user(&state.db, id).await?;
    if user.email_verified {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "email_already_verified",
            "e-mail address is already verified",
        ));
    }
    let token = issue_email_token(
        &state.db,
        id,
        crate::auth::tokens::EMAIL_KIND_VERIFY,
        state.config.email_verification_ttl_secs,
    )
    .await?;
    crate::email::send_verification_email(&state.config, &user.email, &user.username, &token).await;
    let verify_url = format!(
        "{}/verify-email?token={}",
        state.config.base_url.trim_end_matches('/'),
        token
    );
    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "user.email_resend",
            target_kind: "user",
            target_id: Some(id),
            target_label: &user.username,
            summary: format!("resent the verification e-mail to {}", user.email),
            metadata: None,
            success: true,
            error: None,
            ip: client_ip.0.as_deref(),
            user_agent: user_agent(&headers).as_deref(),
        },
    )
    .await;
    Ok(Json(json!({
        "sent": true,
        "verify_url": verify_url,
        "email_delivery_enabled": state.config.email_enabled,
    }))
    .into_response())
}

// ---------------------------------------------------------------------------
// Two-factor reset
// ---------------------------------------------------------------------------

async fn reset_two_factor(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path(id): Path<i64>,
    headers: HeaderMap,
    client_ip: ClientIp,
) -> ApiResult<Response> {
    let user = load_user(&state.db, id).await?;
    sqlx::query(
        "UPDATE users SET totp_secret = NULL, totp_enabled = 0, totp_confirmed_at = NULL, \
         totp_verified_at = NULL, totp_last_used_step = NULL, updated_at = ? WHERE id = ?",
    )
    .bind(Utc::now())
    .bind(id)
    .execute(&state.db)
    .await?;
    sqlx::query("DELETE FROM totp_backup_codes WHERE user_id = ?")
        .bind(id)
        .execute(&state.db)
        .await?;
    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "user.two_factor_reset",
            target_kind: "user",
            target_id: Some(id),
            target_label: &user.username,
            summary: format!("reset two-factor authentication for {}", user.username),
            metadata: None,
            success: true,
            error: None,
            ip: client_ip.0.as_deref(),
            user_agent: user_agent(&headers).as_deref(),
        },
    )
    .await;
    Ok(StatusCode::NO_CONTENT.into_response())
}

// ---------------------------------------------------------------------------
// Credentials
// ---------------------------------------------------------------------------

async fn revoke_sessions(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path(id): Path<i64>,
    headers: HeaderMap,
    client_ip: ClientIp,
) -> ApiResult<Response> {
    let user = load_user(&state.db, id).await?;
    let revoked = crate::auth::sessions::revoke_all_for_user(&state, id).await?;
    crate::auth::registry_refresh::revoke_for_user(&state, id).await?;
    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "user.sessions_revoke",
            target_kind: "user",
            target_id: Some(id),
            target_label: &user.username,
            summary: format!("revoked all sessions for {}", user.username),
            metadata: Some(json!({ "revoked": revoked })),
            success: true,
            error: None,
            ip: client_ip.0.as_deref(),
            user_agent: user_agent(&headers).as_deref(),
        },
    )
    .await;
    Ok(Json(json!({ "revoked": revoked })).into_response())
}

async fn revoke_session(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path((id, session_id)): Path<(i64, String)>,
    headers: HeaderMap,
    client_ip: ClientIp,
) -> ApiResult<Response> {
    let user = load_user(&state.db, id).await?;
    let owned: Option<String> =
        sqlx::query_scalar("SELECT id FROM sessions WHERE id = ? AND user_id = ? LIMIT 1")
            .bind(&session_id)
            .bind(id)
            .fetch_optional(&state.db)
            .await?;
    if owned.is_none() {
        return Err(ApiError::not_found("session not found"));
    }
    crate::auth::sessions::revoke(&state, &session_id).await?;
    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "user.session_revoke",
            target_kind: "user",
            target_id: Some(id),
            target_label: &user.username,
            summary: format!("revoked a session for {}", user.username),
            metadata: Some(json!({ "session_id": session_id })),
            success: true,
            error: None,
            ip: client_ip.0.as_deref(),
            user_agent: user_agent(&headers).as_deref(),
        },
    )
    .await;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn revoke_app_password(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path((id, app_password_id)): Path<(i64, i64)>,
    headers: HeaderMap,
    client_ip: ClientIp,
) -> ApiResult<Response> {
    let user = load_user(&state.db, id).await?;
    let owned: Option<i64> =
        sqlx::query_scalar("SELECT id FROM app_passwords WHERE id = ? AND user_id = ? LIMIT 1")
            .bind(app_password_id)
            .bind(id)
            .fetch_optional(&state.db)
            .await?;
    if owned.is_none() {
        return Err(ApiError::not_found("app password not found"));
    }
    crate::auth::registry_refresh::revoke_for_app_password(&state, app_password_id).await?;
    sqlx::query("DELETE FROM app_passwords WHERE id = ?")
        .bind(app_password_id)
        .execute(&state.db)
        .await?;
    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "user.app_password_revoke",
            target_kind: "user",
            target_id: Some(id),
            target_label: &user.username,
            summary: format!("revoked an app password for {}", user.username),
            metadata: Some(json!({ "app_password_id": app_password_id })),
            success: true,
            error: None,
            ip: client_ip.0.as_deref(),
            user_agent: user_agent(&headers).as_deref(),
        },
    )
    .await;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn delete_service_account(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path((id, account_id)): Path<(i64, i64)>,
    headers: HeaderMap,
    client_ip: ClientIp,
) -> ApiResult<Response> {
    let user = load_user(&state.db, id).await?;
    let owned: Option<i64> = sqlx::query_scalar(
        "SELECT id FROM service_accounts WHERE id = ? AND owner_user_id = ? LIMIT 1",
    )
    .bind(account_id)
    .bind(id)
    .fetch_optional(&state.db)
    .await?;
    if owned.is_none() {
        return Err(ApiError::not_found("service account not found"));
    }
    crate::auth::registry_refresh::revoke_for_service_account(&state, account_id).await?;
    sqlx::query("DELETE FROM service_accounts WHERE id = ?")
        .bind(account_id)
        .execute(&state.db)
        .await?;
    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "user.service_account_delete",
            target_kind: "user",
            target_id: Some(id),
            target_label: &user.username,
            summary: format!("deleted a service account owned by {}", user.username),
            metadata: Some(json!({ "service_account_id": account_id })),
            success: true,
            error: None,
            ip: client_ip.0.as_deref(),
            user_agent: user_agent(&headers).as_deref(),
        },
    )
    .await;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn unlink_identity(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path((id, identity_id)): Path<(i64, i64)>,
    headers: HeaderMap,
    client_ip: ClientIp,
) -> ApiResult<Response> {
    let user = load_user(&state.db, id).await?;
    let identity: Option<(String, String)> = sqlx::query_as(
        "SELECT provider, subject FROM oidc_identities WHERE id = ? AND user_id = ? LIMIT 1",
    )
    .bind(identity_id)
    .bind(id)
    .fetch_optional(&state.db)
    .await?;
    let Some((provider, subject)) = identity else {
        return Err(ApiError::not_found("identity not found"));
    };
    let identities: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM oidc_identities WHERE user_id = ?")
            .bind(id)
            .fetch_one(&state.db)
            .await?;
    if identities <= 1 && !password::has_password(&user.password_hash) {
        return Err(ApiError::bad_request(
            "cannot unlink the only sign-in method; set a password first",
        ));
    }
    sqlx::query("DELETE FROM oidc_identities WHERE id = ?")
        .bind(identity_id)
        .execute(&state.db)
        .await?;
    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "user.oidc_unlink",
            target_kind: "user",
            target_id: Some(id),
            target_label: &user.username,
            summary: format!(
                "unlinked {} identity {subject} from {}",
                provider, user.username
            ),
            metadata: Some(json!({ "provider": provider, "subject": subject })),
            success: true,
            error: None,
            ip: client_ip.0.as_deref(),
            user_agent: user_agent(&headers).as_deref(),
        },
    )
    .await;
    Ok(StatusCode::NO_CONTENT.into_response())
}

// ---------------------------------------------------------------------------
// Deletion
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct DeleteUser {
    confirm: String,
}

async fn delete_user(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path(id): Path<i64>,
    headers: HeaderMap,
    client_ip: ClientIp,
    Json(request): Json<DeleteUser>,
) -> ApiResult<Response> {
    let user = load_user(&state.db, id).await?;
    require_confirm(&user.username, &request.confirm)?;
    reject_self(&ctx, id, "delete")?;
    ensure_other_admin(&state.db, id).await?;

    let owned_namespaces: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM namespaces WHERE owner_user_id = ?")
            .bind(id)
            .fetch_one(&state.db)
            .await?;
    let owned_repositories: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM repositories r JOIN namespaces n ON n.id = r.namespace_id \
         WHERE n.owner_user_id = ?",
    )
    .bind(id)
    .fetch_one(&state.db)
    .await?;

    // Deleting the user cascades sessions, credentials, identities, memberships
    // and every namespace it owns (which cascades repositories and tags).
    sqlx::query("DELETE FROM users WHERE id = ?")
        .bind(id)
        .execute(&state.db)
        .await?;

    if let Ok(report) = crate::storage::gc::collect(
        &state.registry,
        &state.storage,
        false,
        state.config.gc_grace_secs,
    )
    .await
    {
        for digest in &report.deleted_digests {
            state.layer_cache.invalidate(digest);
        }
        tracing::info!(blobs = report.blobs_deleted, "user delete gc");
    }

    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "user.delete",
            target_kind: "user",
            target_id: Some(id),
            target_label: &user.username,
            summary: format!("deleted user {}", user.username),
            metadata: Some(json!({
                "owned_namespaces": owned_namespaces,
                "owned_repositories": owned_repositories,
            })),
            success: true,
            error: None,
            ip: client_ip.0.as_deref(),
            user_agent: user_agent(&headers).as_deref(),
        },
    )
    .await;
    Ok(StatusCode::NO_CONTENT.into_response())
}
