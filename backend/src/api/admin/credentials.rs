//! Administrator credential inventory.
//!
//! App passwords and service accounts across the whole instance, with the
//! owner joined in so the panel can render them without extra lookups. Every
//! deletion revokes the credential's registry refresh tokens before removing
//! the row and is written to `admin_audit`.

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::QueryBuilder;

use crate::api::Pagination;
use crate::auth::middleware::Admin;
use crate::error::{ApiError, ApiResult};
use crate::logging::ClientIp;
use crate::state::AppState;

use super::shared::{AuditEntry, SameOrigin, like_pattern, record_audit, user_agent};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/admin/app-passwords", get(list_app_passwords))
        .route("/api/admin/app-passwords/{id}", delete(delete_app_password))
        .route("/api/admin/service-accounts", get(list_service_accounts))
        .route(
            "/api/admin/service-accounts/{id}",
            delete(delete_service_account),
        )
}

// ---------------------------------------------------------------------------
// App passwords
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize, sqlx::FromRow)]
struct AppPasswordItem {
    id: i64,
    user_id: i64,
    username: String,
    name: String,
    category_id: Option<i64>,
    token_prefix: String,
    token_suffix: String,
    created_at: DateTime<Utc>,
    last_used_at: Option<DateTime<Utc>>,
}

const APP_PASSWORD_SELECT: &str = "SELECT a.id, a.user_id, u.username, a.name, a.category_id, \
    a.token_prefix, a.token_suffix, a.created_at, a.last_used_at \
    FROM app_passwords a JOIN users u ON u.id = a.user_id WHERE 1=1";

#[derive(Debug, Deserialize)]
struct CredentialListQuery {
    #[serde(default)]
    q: Option<String>,
    #[serde(default)]
    page: Option<i64>,
    #[serde(default)]
    per_page: Option<i64>,
}

fn push_app_password_filters(
    builder: &mut QueryBuilder<sqlx::Sqlite>,
    query: Option<&str>,
) -> ApiResult<()> {
    if let Some(query) = query.map(str::trim).filter(|q| !q.is_empty()) {
        let pattern = like_pattern(query);
        builder
            .push(" AND (u.username LIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\' OR a.name LIKE ")
            .push_bind(pattern)
            .push(" ESCAPE '\\')");
    }
    Ok(())
}

async fn list_app_passwords(
    State(state): State<AppState>,
    Admin(_ctx): Admin,
    Query(query): Query<CredentialListQuery>,
) -> ApiResult<Response> {
    let pagination = Pagination::from_parts(query.page, query.per_page);

    let mut count = QueryBuilder::<sqlx::Sqlite>::new(
        "SELECT COUNT(*) FROM app_passwords a JOIN users u ON u.id = a.user_id WHERE 1=1",
    );
    push_app_password_filters(&mut count, query.q.as_deref())?;
    let total: i64 = count.build_query_scalar().fetch_one(&state.db).await?;

    let mut rows = QueryBuilder::<sqlx::Sqlite>::new(APP_PASSWORD_SELECT);
    push_app_password_filters(&mut rows, query.q.as_deref())?;
    rows.push(" ORDER BY a.created_at DESC, a.id DESC");
    rows.push(" LIMIT ").push_bind(pagination.per_page);
    rows.push(" OFFSET ").push_bind(pagination.offset() as i64);
    let items: Vec<AppPasswordItem> = rows
        .build_query_as::<AppPasswordItem>()
        .fetch_all(&state.db)
        .await?;
    Ok(Json(pagination.envelope(items, total)).into_response())
}

#[derive(Debug, sqlx::FromRow)]
struct AppPasswordOwner {
    user_id: i64,
    username: String,
    name: String,
}

async fn delete_app_password(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path(id): Path<i64>,
    headers: HeaderMap,
    client_ip: ClientIp,
) -> ApiResult<Response> {
    let row = sqlx::query_as::<_, AppPasswordOwner>(
        "SELECT a.user_id, u.username, a.name FROM app_passwords a \
         JOIN users u ON u.id = a.user_id WHERE a.id = ? LIMIT 1",
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| ApiError::not_found("app password not found"))?;

    let revoked = crate::auth::registry_refresh::revoke_for_app_password(&state, id).await?;
    sqlx::query("DELETE FROM app_passwords WHERE id = ?")
        .bind(id)
        .execute(&state.db)
        .await?;

    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "app_password.delete",
            target_kind: "app_password",
            target_id: Some(id),
            target_label: &row.name,
            summary: format!("deleted app password {} for {}", row.name, row.username),
            metadata: Some(json!({
                "user_id": row.user_id,
                "username": row.username,
                "revoked_tokens": revoked,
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

// ---------------------------------------------------------------------------
// Service accounts
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize, sqlx::FromRow)]
struct ServiceAccountItem {
    id: i64,
    owner_user_id: i64,
    owner_username: String,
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

const SERVICE_ACCOUNT_SELECT: &str = "SELECT a.id, a.owner_user_id, \
    u.username AS owner_username, a.name, a.username, a.description, a.category_id, \
    a.token_prefix, a.token_suffix, a.created_at, a.last_used_at, \
    (SELECT COUNT(*) FROM service_account_grants g \
      WHERE g.service_account_id = a.id) AS grant_count, \
    (SELECT COUNT(*) FROM service_account_ip_ranges i \
      WHERE i.service_account_id = a.id) AS ip_range_count \
    FROM service_accounts a JOIN users u ON u.id = a.owner_user_id WHERE 1=1";

fn push_service_account_filters(
    builder: &mut QueryBuilder<sqlx::Sqlite>,
    query: Option<&str>,
) -> ApiResult<()> {
    if let Some(query) = query.map(str::trim).filter(|q| !q.is_empty()) {
        let pattern = like_pattern(query);
        builder
            .push(" AND (u.username LIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\' OR a.username LIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\' OR a.name LIKE ")
            .push_bind(pattern)
            .push(" ESCAPE '\\')");
    }
    Ok(())
}

async fn list_service_accounts(
    State(state): State<AppState>,
    Admin(_ctx): Admin,
    Query(query): Query<CredentialListQuery>,
) -> ApiResult<Response> {
    let pagination = Pagination::from_parts(query.page, query.per_page);

    let mut count = QueryBuilder::<sqlx::Sqlite>::new(
        "SELECT COUNT(*) FROM service_accounts a JOIN users u ON u.id = a.owner_user_id WHERE 1=1",
    );
    push_service_account_filters(&mut count, query.q.as_deref())?;
    let total: i64 = count.build_query_scalar().fetch_one(&state.db).await?;

    let mut rows = QueryBuilder::<sqlx::Sqlite>::new(SERVICE_ACCOUNT_SELECT);
    push_service_account_filters(&mut rows, query.q.as_deref())?;
    rows.push(" ORDER BY a.created_at DESC, a.id DESC");
    rows.push(" LIMIT ").push_bind(pagination.per_page);
    rows.push(" OFFSET ").push_bind(pagination.offset() as i64);
    let items: Vec<ServiceAccountItem> = rows
        .build_query_as::<ServiceAccountItem>()
        .fetch_all(&state.db)
        .await?;
    Ok(Json(pagination.envelope(items, total)).into_response())
}

#[derive(Debug, sqlx::FromRow)]
struct ServiceAccountOwner {
    owner_user_id: i64,
    owner_username: String,
    name: String,
    username: String,
}

async fn delete_service_account(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path(id): Path<i64>,
    headers: HeaderMap,
    client_ip: ClientIp,
) -> ApiResult<Response> {
    let row = sqlx::query_as::<_, ServiceAccountOwner>(
        "SELECT a.owner_user_id, u.username AS owner_username, a.name, a.username \
         FROM service_accounts a JOIN users u ON u.id = a.owner_user_id \
         WHERE a.id = ? LIMIT 1",
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| ApiError::not_found("service account not found"))?;

    let revoked = crate::auth::registry_refresh::revoke_for_service_account(&state, id).await?;
    sqlx::query("DELETE FROM service_accounts WHERE id = ?")
        .bind(id)
        .execute(&state.db)
        .await?;

    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "service_account.delete",
            target_kind: "service_account",
            target_id: Some(id),
            target_label: &row.username,
            summary: format!(
                "deleted service account {} ({}) owned by {}",
                row.name, row.username, row.owner_username
            ),
            metadata: Some(json!({
                "owner_user_id": row.owner_user_id,
                "owner_username": row.owner_username,
                "name": row.name,
                "username": row.username,
                "revoked_tokens": revoked,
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
