//! Shared helpers for the administration API.

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use axum::http::{HeaderMap, header};
use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;
use serde_json::Value;

use crate::db::Db;
use crate::error::{ApiError, ApiResult};
use crate::state::{AppState, AuthContext};

/// Rejects cross-site browser mutations on top of the session cookie.
///
/// The session cookie is `SameSite=Lax`, which already keeps a cross-site form
/// POST from carrying it. This extractor adds a second, explicit check: a
/// request that says it is cross-site, or that carries an `Origin` for another
/// host, is refused. Non-browser clients send neither header and pass.
#[derive(Clone, Copy, Debug)]
pub struct SameOrigin;

impl FromRequestParts<AppState> for SameOrigin {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        if parts
            .headers
            .get("sec-fetch-site")
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| value.eq_ignore_ascii_case("cross-site"))
        {
            return Err(ApiError::forbidden("cross-site requests are not allowed"));
        }
        if let Some(origin) = parts
            .headers
            .get(header::ORIGIN)
            .and_then(|value| value.to_str().ok())
        {
            let host = state.config.public_host.trim_end_matches('/');
            let origin_host = origin
                .strip_prefix("https://")
                .or_else(|| origin.strip_prefix("http://"));
            let allowed = origin_host.is_some_and(|origin_host| {
                origin_host.eq_ignore_ascii_case(host)
                    // The Vite dev server runs on another localhost port and
                    // proxies `/api`; treat loopback-to-loopback as same-site.
                    || (is_loopback(origin_host) && is_loopback(host))
            });
            if !allowed {
                return Err(ApiError::forbidden("request origin is not allowed"));
            }
        }
        Ok(Self)
    }
}

fn is_loopback(host: &str) -> bool {
    let name = host
        .strip_prefix('[')
        .and_then(|rest| rest.split(']').next())
        .unwrap_or_else(|| host.split(':').next().unwrap_or(host));
    name.eq_ignore_ascii_case("localhost")
        || name == "127.0.0.1"
        || name == "::1"
        || name.ends_with(".localhost")
}

/// The audit fields of a mutation.
pub struct AuditEntry<'a> {
    pub actor: &'a AuthContext,
    pub action: &'a str,
    pub target_kind: &'a str,
    pub target_id: Option<i64>,
    pub target_label: &'a str,
    pub summary: String,
    pub metadata: Option<Value>,
    pub success: bool,
    pub error: Option<&'a str>,
    pub ip: Option<&'a str>,
    pub user_agent: Option<&'a str>,
}

/// Appends an administrator action to the audit trail.
///
/// Best-effort, like the activity log: a failed insert is logged and never
/// fails the operation the administrator already completed.
pub async fn record_audit(db: &Db, entry: AuditEntry<'_>) {
    let metadata = entry
        .metadata
        .and_then(|value| serde_json::to_string(&value).ok());
    let result = sqlx::query(
        "INSERT INTO admin_audit \
         (actor_user_id, actor_username, action, target_kind, target_id, target_label, \
          summary, metadata, ip, user_agent, success, error, created_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(entry.actor.user_id)
    .bind(entry.actor.username.clone().unwrap_or_default())
    .bind(entry.action)
    .bind(entry.target_kind)
    .bind(entry.target_id)
    .bind(entry.target_label)
    .bind(entry.summary)
    .bind(metadata)
    .bind(entry.ip)
    .bind(entry.user_agent)
    .bind(entry.success)
    .bind(entry.error)
    .bind(Utc::now())
    .execute(db)
    .await;
    if let Err(err) = result {
        tracing::warn!(error = %err, "failed to record administrator audit entry");
    }
}

/// `User-Agent` from the request headers.
pub fn user_agent(headers: &HeaderMap) -> Option<String> {
    headers
        .get(header::USER_AGENT)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

/// Requires the client to repeat the target's name.
pub fn require_confirm(expected: &str, provided: &str) -> ApiResult<()> {
    if expected == provided.trim() {
        Ok(())
    } else {
        Err(ApiError::new(
            axum::http::StatusCode::BAD_REQUEST,
            "confirmation_mismatch",
            "the confirmation text does not match the target name",
        ))
    }
}

/// Refuses an operation that would remove the last active administrator.
pub async fn ensure_other_admin(db: &Db, target_id: i64) -> ApiResult<()> {
    let target: Option<(bool, Option<DateTime<Utc>>)> =
        sqlx::query_as("SELECT is_admin, disabled_at FROM users WHERE id = ?")
            .bind(target_id)
            .fetch_optional(db)
            .await?;
    let Some((is_admin, disabled_at)) = target else {
        return Ok(());
    };
    if !is_admin || disabled_at.is_some() {
        return Ok(());
    }
    let others: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM users WHERE is_admin = 1 AND disabled_at IS NULL AND id != ?",
    )
    .bind(target_id)
    .fetch_one(db)
    .await?;
    if others == 0 {
        return Err(ApiError::bad_request(
            "the last active administrator cannot be removed",
        ));
    }
    Ok(())
}

/// Rejects a destructive change targeting the caller's own account.
pub fn reject_self(actor: &AuthContext, target_id: i64, action: &str) -> ApiResult<()> {
    if actor.user_id == Some(target_id) {
        return Err(ApiError::bad_request(format!(
            "you cannot {action} your own account"
        )));
    }
    Ok(())
}

/// Trims a string and treats an empty result as absent.
pub fn normalize_optional(value: Option<String>) -> Option<String> {
    value.and_then(|value| {
        let trimmed = value.trim().to_string();
        (!trimmed.is_empty()).then_some(trimmed)
    })
}

/// A random temporary password (32 hexadecimal characters).
pub fn random_password() -> String {
    let mut bytes = [0u8; 16];
    rand::fill(&mut bytes);
    hex::encode(bytes)
}

/// Issues a single-use e-mail token, invalidating earlier unused tokens of the
/// same kind so only the newest link works.
pub async fn issue_email_token(
    db: &Db,
    user_id: i64,
    kind: &str,
    ttl_secs: i64,
) -> ApiResult<String> {
    let token = crate::auth::tokens::generate_email_token();
    let now = Utc::now();
    sqlx::query(
        "UPDATE email_tokens SET used_at = ? \
         WHERE user_id = ? AND kind = ? AND used_at IS NULL",
    )
    .bind(now)
    .bind(user_id)
    .bind(kind)
    .execute(db)
    .await?;
    sqlx::query(
        "INSERT INTO email_tokens (token, user_id, kind, created_at, expires_at, used_at) \
         VALUES (?, ?, ?, ?, ?, NULL)",
    )
    .bind(&token)
    .bind(user_id)
    .bind(kind)
    .bind(now)
    .bind(now + Duration::seconds(ttl_secs))
    .execute(db)
    .await?;
    Ok(token)
}

/// Distinguishes a missing JSON key (`None`) from an explicit `null`
/// (`Some(None)`), which a plain `Option` collapses.
pub fn deserialize_present_option<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

/// SQL helper: a pattern for `LIKE ... ESCAPE '\'`.
pub fn like_pattern(query: &str) -> String {
    let escaped = query
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{escaped}%")
}

/// One administrator audit row as exposed to the panel.
#[derive(Debug, Clone, serde::Serialize)]
pub struct AdminAuditView {
    pub id: i64,
    pub actor_user_id: Option<i64>,
    pub actor_username: String,
    pub action: String,
    pub target_kind: String,
    pub target_id: Option<i64>,
    pub target_label: String,
    pub summary: String,
    pub metadata: Value,
    pub ip: Option<String>,
    pub user_agent: Option<String>,
    pub success: bool,
    pub error: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(sqlx::FromRow)]
struct AuditRow {
    id: i64,
    actor_user_id: Option<i64>,
    actor_username: String,
    action: String,
    target_kind: String,
    target_id: Option<i64>,
    target_label: String,
    summary: String,
    metadata: Option<String>,
    ip: Option<String>,
    user_agent: Option<String>,
    success: bool,
    error: Option<String>,
    created_at: DateTime<Utc>,
}

impl From<AuditRow> for AdminAuditView {
    fn from(row: AuditRow) -> Self {
        Self {
            id: row.id,
            actor_user_id: row.actor_user_id,
            actor_username: row.actor_username,
            action: row.action,
            target_kind: row.target_kind,
            target_id: row.target_id,
            target_label: row.target_label,
            summary: row.summary,
            metadata: parse_metadata(row.metadata),
            ip: row.ip,
            user_agent: row.user_agent,
            success: row.success,
            error: row.error,
            created_at: row.created_at,
        }
    }
}

pub fn parse_metadata(raw: Option<String>) -> Value {
    raw.and_then(|value| serde_json::from_str(&value).ok())
        .unwrap_or(Value::Null)
}

pub async fn recent_audit(db: &Db, limit: i64) -> ApiResult<Vec<AdminAuditView>> {
    let rows = sqlx::query_as::<_, AuditRow>(
        "SELECT id, actor_user_id, actor_username, action, target_kind, target_id, \
                target_label, summary, metadata, ip, user_agent, success, error, created_at \
         FROM admin_audit ORDER BY created_at DESC, id DESC LIMIT ?",
    )
    .bind(limit.clamp(1, 100))
    .fetch_all(db)
    .await?;
    Ok(rows.into_iter().map(AdminAuditView::from).collect())
}

/// Filters accepted by the audit page.
#[derive(Debug, Default, Clone)]
pub struct AuditFilter {
    pub q: Option<String>,
    pub action: Option<String>,
    pub target_kind: Option<String>,
    pub actor_user_id: Option<i64>,
    pub success: Option<bool>,
}

fn push_audit_filters(builder: &mut sqlx::QueryBuilder<sqlx::Sqlite>, filter: &AuditFilter) {
    if let Some(query) = filter.q.as_deref().map(str::trim).filter(|q| !q.is_empty()) {
        let pattern = like_pattern(query);
        builder
            .push(" AND (actor_username LIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\' OR target_label LIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\' OR summary LIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\' OR action LIKE ")
            .push_bind(pattern)
            .push(" ESCAPE '\\')");
    }
    if let Some(action) = filter
        .action
        .as_deref()
        .map(str::trim)
        .filter(|a| !a.is_empty())
    {
        builder.push(" AND action = ").push_bind(action.to_string());
    }
    if let Some(kind) = filter
        .target_kind
        .as_deref()
        .map(str::trim)
        .filter(|k| !k.is_empty())
    {
        builder
            .push(" AND target_kind = ")
            .push_bind(kind.to_string());
    }
    if let Some(actor) = filter.actor_user_id {
        builder.push(" AND actor_user_id = ").push_bind(actor);
    }
    if let Some(success) = filter.success {
        builder.push(" AND success = ").push_bind(success);
    }
}

pub async fn query_audit(
    db: &Db,
    filter: &AuditFilter,
    pagination: crate::api::Pagination,
) -> ApiResult<(Vec<AdminAuditView>, i64)> {
    let mut count =
        sqlx::QueryBuilder::<sqlx::Sqlite>::new("SELECT COUNT(*) FROM admin_audit WHERE 1=1");
    push_audit_filters(&mut count, filter);
    let total: i64 = count.build_query_scalar().fetch_one(db).await?;

    let mut rows = sqlx::QueryBuilder::<sqlx::Sqlite>::new(
        "SELECT id, actor_user_id, actor_username, action, target_kind, target_id, \
                target_label, summary, metadata, ip, user_agent, success, error, created_at \
         FROM admin_audit WHERE 1=1",
    );
    push_audit_filters(&mut rows, filter);
    rows.push(" ORDER BY created_at DESC, id DESC LIMIT ")
        .push_bind(pagination.per_page)
        .push(" OFFSET ")
        .push_bind(pagination.offset() as i64);
    let rows = rows.build_query_as::<AuditRow>().fetch_all(db).await?;
    Ok((rows.into_iter().map(AdminAuditView::from).collect(), total))
}
