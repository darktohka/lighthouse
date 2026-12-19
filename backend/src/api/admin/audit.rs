//! Global audit browsing: administrator actions, sign-in events and registry
//! operations.

use axum::Json;
use axum::Router;
use axum::extract::{Query, State};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::QueryBuilder;

use crate::auth::middleware::Admin;
use crate::error::ApiResult;
use crate::state::AppState;

use super::shared::{AuditFilter, like_pattern, query_audit};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/admin/audit", get(audit))
        .route("/api/admin/login-events", get(login_events))
        .route("/api/admin/registry-events", get(registry_events))
}

#[derive(Debug, Deserialize)]
struct AuditQuery {
    #[serde(default)]
    q: Option<String>,
    #[serde(default)]
    action: Option<String>,
    #[serde(default)]
    target_kind: Option<String>,
    #[serde(default)]
    actor_user_id: Option<i64>,
    #[serde(default)]
    success: Option<bool>,
    #[serde(default)]
    page: Option<i64>,
    #[serde(default)]
    per_page: Option<i64>,
}

async fn audit(
    State(state): State<AppState>,
    Admin(_ctx): Admin,
    Query(query): Query<AuditQuery>,
) -> ApiResult<Response> {
    let pagination = crate::api::Pagination::from_parts(query.page, query.per_page);
    let filter = AuditFilter {
        q: query.q,
        action: query.action,
        target_kind: query.target_kind,
        actor_user_id: query.actor_user_id,
        success: query.success,
    };
    let (items, total) = query_audit(&state.db, &filter, pagination).await?;
    Ok(Json(pagination.envelope(items, total)).into_response())
}

#[derive(Debug, Deserialize)]
struct LoginQuery {
    #[serde(default)]
    q: Option<String>,
    #[serde(default)]
    user_id: Option<i64>,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    success: Option<bool>,
    #[serde(default)]
    page: Option<i64>,
    #[serde(default)]
    per_page: Option<i64>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
struct LoginEventView {
    id: i64,
    user_id: Option<i64>,
    username: Option<String>,
    service_account_id: Option<i64>,
    service_account_username: Option<String>,
    username_attempted: Option<String>,
    success: bool,
    kind: String,
    ip: Option<String>,
    user_agent: Option<String>,
    created_at: DateTime<Utc>,
}

fn push_login_filters(builder: &mut QueryBuilder<sqlx::Sqlite>, query: &LoginQuery) {
    if let Some(q) = query.q.as_deref().map(str::trim).filter(|q| !q.is_empty()) {
        let pattern = like_pattern(q);
        builder
            .push(" AND (l.username_attempted LIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\' OR u.username LIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\' OR l.ip LIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\' OR l.user_agent LIKE ")
            .push_bind(pattern)
            .push(" ESCAPE '\\')");
    }
    if let Some(user_id) = query.user_id {
        builder.push(" AND l.user_id = ").push_bind(user_id);
    }
    if let Some(kind) = query
        .kind
        .as_deref()
        .map(str::trim)
        .filter(|k| !k.is_empty())
    {
        builder.push(" AND l.kind = ").push_bind(kind.to_string());
    }
    if let Some(success) = query.success {
        builder.push(" AND l.success = ").push_bind(success);
    }
}

async fn login_events(
    State(state): State<AppState>,
    Admin(_ctx): Admin,
    Query(query): Query<LoginQuery>,
) -> ApiResult<Response> {
    let pagination = crate::api::Pagination::from_parts(query.page, query.per_page);

    let mut count = QueryBuilder::<sqlx::Sqlite>::new(
        "SELECT COUNT(*) FROM login_events l LEFT JOIN users u ON u.id = l.user_id WHERE 1=1",
    );
    push_login_filters(&mut count, &query);
    let total: i64 = count.build_query_scalar().fetch_one(&state.db).await?;

    let mut rows = QueryBuilder::<sqlx::Sqlite>::new(
        "SELECT l.id, l.user_id, u.username AS username, l.service_account_id, \
                s.username AS service_account_username, l.username_attempted, l.success, \
                l.kind, l.ip, l.user_agent, l.created_at \
         FROM login_events l \
         LEFT JOIN users u ON u.id = l.user_id \
         LEFT JOIN service_accounts s ON s.id = l.service_account_id WHERE 1=1",
    );
    push_login_filters(&mut rows, &query);
    rows.push(" ORDER BY l.created_at DESC, l.id DESC LIMIT ")
        .push_bind(pagination.per_page)
        .push(" OFFSET ")
        .push_bind(pagination.offset() as i64);
    let items = rows
        .build_query_as::<LoginEventView>()
        .fetch_all(&state.db)
        .await?;
    Ok(Json(pagination.envelope(items, total)).into_response())
}

#[derive(Debug, Deserialize)]
struct RegistryQuery {
    #[serde(default)]
    q: Option<String>,
    #[serde(default)]
    action: Option<String>,
    #[serde(default)]
    user_id: Option<i64>,
    #[serde(default)]
    repository_id: Option<i64>,
    #[serde(default)]
    page: Option<i64>,
    #[serde(default)]
    per_page: Option<i64>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
struct RegistryEventView {
    id: i64,
    action: String,
    repository_id: Option<i64>,
    repository_name: Option<String>,
    reference: Option<String>,
    digest: Option<String>,
    media_type: Option<String>,
    user_id: Option<i64>,
    username: Option<String>,
    service_account_id: Option<i64>,
    service_account_username: Option<String>,
    is_anonymous: bool,
    ip: Option<String>,
    user_agent: Option<String>,
    status: Option<i64>,
    created_at: DateTime<Utc>,
}

fn push_registry_filters(builder: &mut QueryBuilder<sqlx::Sqlite>, query: &RegistryQuery) {
    if let Some(q) = query.q.as_deref().map(str::trim).filter(|q| !q.is_empty()) {
        let pattern = like_pattern(q);
        builder
            .push(" AND (e.repository_name LIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\' OR e.reference LIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\' OR e.digest LIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\' OR e.ip LIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\' OR u.username LIKE ")
            .push_bind(pattern)
            .push(" ESCAPE '\\')");
    }
    if let Some(action) = query
        .action
        .as_deref()
        .map(str::trim)
        .filter(|a| !a.is_empty())
    {
        builder
            .push(" AND e.action = ")
            .push_bind(action.to_string());
    }
    if let Some(user_id) = query.user_id {
        builder.push(" AND e.user_id = ").push_bind(user_id);
    }
    if let Some(repository_id) = query.repository_id {
        builder
            .push(" AND e.repository_id = ")
            .push_bind(repository_id);
    }
}

async fn registry_events(
    State(state): State<AppState>,
    Admin(_ctx): Admin,
    Query(query): Query<RegistryQuery>,
) -> ApiResult<Response> {
    let pagination = crate::api::Pagination::from_parts(query.page, query.per_page);

    let mut count = QueryBuilder::<sqlx::Sqlite>::new(
        "SELECT COUNT(*) FROM registry_events e LEFT JOIN users u ON u.id = e.user_id WHERE 1=1",
    );
    push_registry_filters(&mut count, &query);
    let total: i64 = count.build_query_scalar().fetch_one(&state.db).await?;

    let mut rows = QueryBuilder::<sqlx::Sqlite>::new(
        "SELECT e.id, e.action, e.repository_id, e.repository_name, e.reference, e.digest, \
                e.media_type, e.user_id, u.username AS username, e.service_account_id, \
                s.username AS service_account_username, e.is_anonymous, e.ip, e.user_agent, \
                e.status, e.created_at \
         FROM registry_events e \
         LEFT JOIN users u ON u.id = e.user_id \
         LEFT JOIN service_accounts s ON s.id = e.service_account_id WHERE 1=1",
    );
    push_registry_filters(&mut rows, &query);
    rows.push(" ORDER BY e.created_at DESC, e.id DESC LIMIT ")
        .push_bind(pagination.per_page)
        .push(" OFFSET ")
        .push_bind(pagination.offset() as i64);
    let items = rows
        .build_query_as::<RegistryEventView>()
        .fetch_all(&state.db)
        .await?;
    Ok(Json(pagination.envelope(items, total)).into_response())
}
