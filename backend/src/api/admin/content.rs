//! Administrator namespace and repository management.
//!
//! The administrator view is instance-wide: private and hidden content is
//! listed without any visibility filtering. Rows are addressed by id. Every
//! mutation is written to `admin_audit`; destructive operations require the
//! target name to be typed back and run the blob garbage collector, exactly
//! like user deletion.

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::QueryBuilder;

use crate::api::{
    Pagination, avatar_hash, load_tag_blob_rows, namespace_by_id, repository_size_map,
    tag_size_map, user_summaries, user_summary,
};
use crate::auth::middleware::Admin;
use crate::error::{ApiError, ApiResult};
use crate::logging::ClientIp;
use crate::models::Namespace;
use crate::state::AppState;

use super::shared::{
    AuditEntry, SameOrigin, deserialize_present_option, like_pattern, normalize_optional,
    record_audit, require_confirm, user_agent,
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/admin/namespaces", get(list_namespaces))
        .route(
            "/api/admin/namespaces/{id}",
            get(namespace_detail)
                .patch(update_namespace)
                .delete(delete_namespace),
        )
        .route("/api/admin/namespaces/{id}/members", post(add_member))
        .route(
            "/api/admin/namespaces/{id}/members/{user_id}",
            delete(remove_member),
        )
        .route(
            "/api/admin/namespaces/{id}/transfer",
            post(transfer_namespace),
        )
        .route("/api/admin/repositories", get(list_repositories))
        .route("/api/admin/repositories/export", get(export_repositories))
        .route(
            "/api/admin/repositories/{id}",
            get(repository_detail)
                .patch(update_repository)
                .delete(delete_repository),
        )
        .route(
            "/api/admin/repositories/{id}/tags/delete",
            post(delete_tags),
        )
}

// ---------------------------------------------------------------------------
// Identity references
// ---------------------------------------------------------------------------

/// Minimal identity reference used by the administrator lists.
#[derive(Debug, Clone, Serialize)]
struct UserRef {
    id: i64,
    username: String,
    avatar_hash: String,
}

impl UserRef {
    fn from_summary(summary: &crate::api::UserSummary) -> Self {
        Self {
            id: summary.id,
            username: summary.username.clone(),
            avatar_hash: summary.avatar_hash.clone(),
        }
    }
}

// ---------------------------------------------------------------------------
// Namespaces
// ---------------------------------------------------------------------------

const NAMESPACE_SELECT: &str = "SELECT n.id, n.name, n.kind, n.owner_user_id, \
    u.username AS owner_username, u.email AS owner_email, n.description, n.is_public, \
    n.created_at, n.updated_at, \
    (SELECT COUNT(*) FROM repositories r WHERE r.namespace_id = n.id) AS repository_count, \
    (SELECT COUNT(*) FROM namespace_members m WHERE m.namespace_id = n.id) AS member_count \
    FROM namespaces n LEFT JOIN users u ON u.id = n.owner_user_id WHERE 1=1";

#[derive(Debug, sqlx::FromRow)]
struct NamespaceRow {
    id: i64,
    name: String,
    kind: String,
    owner_user_id: Option<i64>,
    owner_username: Option<String>,
    owner_email: Option<String>,
    description: Option<String>,
    is_public: bool,
    repository_count: i64,
    member_count: i64,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
struct NamespaceItem {
    id: i64,
    name: String,
    kind: String,
    owner: Option<UserRef>,
    description: Option<String>,
    is_public: bool,
    repository_count: i64,
    member_count: i64,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl From<NamespaceRow> for NamespaceItem {
    fn from(row: NamespaceRow) -> Self {
        // The e-mail is only read to derive the public avatar hash and never
        // leaves this conversion.
        let owner = match (row.owner_user_id, row.owner_username, row.owner_email) {
            (Some(id), Some(username), Some(email)) => Some(UserRef {
                id,
                username,
                avatar_hash: avatar_hash(&email),
            }),
            _ => None,
        };
        Self {
            id: row.id,
            name: row.name,
            kind: row.kind,
            owner,
            description: row.description,
            is_public: row.is_public,
            repository_count: row.repository_count,
            member_count: row.member_count,
            created_at: row.created_at,
            updated_at: row.updated_at,
        }
    }
}

#[derive(Debug, sqlx::FromRow)]
struct NamespaceMemberRow {
    user_id: i64,
    role: String,
    created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
struct NamespaceMemberItem {
    user: UserRef,
    role: String,
    created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
struct NamespaceRepositoryItem {
    id: i64,
    name: String,
    path: String,
    is_public: bool,
    description: Option<String>,
    is_hidden: bool,
    tag_count: i64,
    size: i64,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
struct NamespaceListQuery {
    #[serde(default)]
    q: Option<String>,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    page: Option<i64>,
    #[serde(default)]
    per_page: Option<i64>,
}

fn push_namespace_filters(
    builder: &mut QueryBuilder<sqlx::Sqlite>,
    query: Option<&str>,
    kind: Option<&str>,
) -> ApiResult<()> {
    if let Some(query) = query.map(str::trim).filter(|q| !q.is_empty()) {
        let pattern = like_pattern(query);
        builder
            .push(" AND (n.name LIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\' OR COALESCE(u.username, '') LIKE ")
            .push_bind(pattern)
            .push(" ESCAPE '\\')");
    }
    let kind = kind.map(str::trim).unwrap_or("");
    match kind {
        "" => {}
        "user" | "workspace" => {
            builder.push(" AND n.kind = ").push_bind(kind.to_string());
        }
        other => {
            return Err(ApiError::bad_request(format!(
                "unknown namespace kind `{other}`"
            )));
        }
    }
    Ok(())
}

async fn require_namespace(state: &AppState, id: i64) -> ApiResult<Namespace> {
    namespace_by_id(&state.db, id)
        .await?
        .ok_or_else(|| ApiError::not_found("namespace not found"))
}

async fn load_namespace_item(state: &AppState, id: i64) -> ApiResult<NamespaceItem> {
    let mut query = QueryBuilder::<sqlx::Sqlite>::new(NAMESPACE_SELECT);
    query.push(" AND n.id = ").push_bind(id);
    let row = query
        .build_query_as::<NamespaceRow>()
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| ApiError::not_found("namespace not found"))?;
    Ok(NamespaceItem::from(row))
}

async fn list_namespaces(
    State(state): State<AppState>,
    Admin(_ctx): Admin,
    Query(query): Query<NamespaceListQuery>,
) -> ApiResult<Response> {
    let pagination = Pagination::from_parts(query.page, query.per_page);

    let mut count = QueryBuilder::<sqlx::Sqlite>::new(
        "SELECT COUNT(*) FROM namespaces n LEFT JOIN users u ON u.id = n.owner_user_id WHERE 1=1",
    );
    push_namespace_filters(&mut count, query.q.as_deref(), query.kind.as_deref())?;
    let total: i64 = count.build_query_scalar().fetch_one(&state.db).await?;

    let mut rows = QueryBuilder::<sqlx::Sqlite>::new(NAMESPACE_SELECT);
    push_namespace_filters(&mut rows, query.q.as_deref(), query.kind.as_deref())?;
    rows.push(" ORDER BY n.name COLLATE NOCASE ASC");
    rows.push(" LIMIT ").push_bind(pagination.per_page);
    rows.push(" OFFSET ").push_bind(pagination.offset() as i64);

    let items: Vec<NamespaceItem> = rows
        .build_query_as::<NamespaceRow>()
        .fetch_all(&state.db)
        .await?
        .into_iter()
        .map(NamespaceItem::from)
        .collect();
    Ok(Json(pagination.envelope(items, total)).into_response())
}

async fn namespace_detail(
    State(state): State<AppState>,
    Admin(_ctx): Admin,
    Path(id): Path<i64>,
) -> ApiResult<Response> {
    let namespace = require_namespace(&state, id).await?;
    let item = load_namespace_item(&state, id).await?;

    let member_rows = sqlx::query_as::<_, NamespaceMemberRow>(
        "SELECT m.user_id, m.role, m.created_at FROM namespace_members m \
         WHERE m.namespace_id = ? ORDER BY m.created_at, m.user_id",
    )
    .bind(namespace.id)
    .fetch_all(&state.db)
    .await?;
    let member_ids: Vec<i64> = member_rows.iter().map(|member| member.user_id).collect();
    let summaries = user_summaries(&state.db, &member_ids).await?;
    let mut members = Vec::with_capacity(member_rows.len());
    for member in member_rows {
        if let Some(user) = summaries.get(&member.user_id) {
            members.push(NamespaceMemberItem {
                user: UserRef::from_summary(user),
                role: member.role,
                created_at: member.created_at,
            });
        }
    }

    let mut query = QueryBuilder::<sqlx::Sqlite>::new(REPOSITORY_SELECT);
    query.push(" AND r.namespace_id = ").push_bind(namespace.id);
    query.push(" ORDER BY r.name COLLATE NOCASE ASC");
    let repository_rows = query
        .build_query_as::<RepositoryRow>()
        .fetch_all(&state.db)
        .await?;
    let blob_rows = load_tag_blob_rows(&state).await?;
    let sizes = repository_size_map(&blob_rows);
    let repositories: Vec<NamespaceRepositoryItem> = repository_rows
        .iter()
        .map(|row| {
            let size = sizes.get(&row.id).map(|(total, _)| *total).unwrap_or(0);
            row.namespace_item(size)
        })
        .collect();

    Ok(Json(json!({
        "namespace": item,
        "members": members,
        "repositories": repositories,
    }))
    .into_response())
}

#[derive(Debug, Deserialize)]
struct UpdateNamespace {
    #[serde(default, deserialize_with = "deserialize_present_option")]
    description: Option<Option<String>>,
    #[serde(default)]
    is_public: Option<bool>,
}

async fn update_namespace(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path(id): Path<i64>,
    headers: HeaderMap,
    client_ip: ClientIp,
    Json(request): Json<UpdateNamespace>,
) -> ApiResult<Response> {
    let namespace = require_namespace(&state, id).await?;
    if request.description.is_none() && request.is_public.is_none() {
        return Err(ApiError::bad_request("no changes supplied"));
    }

    let mut changed: Vec<&str> = Vec::new();
    let description = match request.description {
        Some(value) => {
            changed.push("description");
            normalize_optional(value)
        }
        None => namespace.description.clone(),
    };
    let is_public = match request.is_public {
        Some(value) => {
            changed.push("is_public");
            value
        }
        None => namespace.is_public,
    };
    sqlx::query(
        "UPDATE namespaces SET description = ?, is_public = ?, updated_at = ? WHERE id = ?",
    )
    .bind(description)
    .bind(is_public)
    .bind(Utc::now())
    .bind(namespace.id)
    .execute(&state.db)
    .await?;

    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "namespace.update",
            target_kind: "namespace",
            target_id: Some(namespace.id),
            target_label: &namespace.name,
            summary: format!("updated namespace {}", namespace.name),
            metadata: Some(json!({ "fields": changed, "is_public": is_public })),
            success: true,
            error: None,
            ip: client_ip.0.as_deref(),
            user_agent: user_agent(&headers).as_deref(),
        },
    )
    .await;

    let item = load_namespace_item(&state, namespace.id).await?;
    Ok(Json(item).into_response())
}

#[derive(Debug, Deserialize)]
struct DeleteConfirm {
    confirm: String,
}

async fn delete_namespace(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path(id): Path<i64>,
    headers: HeaderMap,
    client_ip: ClientIp,
    Json(request): Json<DeleteConfirm>,
) -> ApiResult<Response> {
    let namespace = require_namespace(&state, id).await?;
    require_confirm(&namespace.name, &request.confirm)?;
    if namespace.kind == "user" {
        return Err(ApiError::bad_request(
            "personal namespaces are deleted with their user",
        ));
    }

    let repository_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM repositories WHERE namespace_id = ?")
            .bind(namespace.id)
            .fetch_one(&state.db)
            .await?;
    let member_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM namespace_members WHERE namespace_id = ?")
            .bind(namespace.id)
            .fetch_one(&state.db)
            .await?;

    sqlx::query("DELETE FROM namespaces WHERE id = ?")
        .bind(namespace.id)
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
        tracing::info!(blobs = report.blobs_deleted, "namespace delete gc");
    }

    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "namespace.delete",
            target_kind: "namespace",
            target_id: Some(namespace.id),
            target_label: &namespace.name,
            summary: format!("deleted namespace {}", namespace.name),
            metadata: Some(json!({
                "kind": namespace.kind,
                "repository_count": repository_count,
                "member_count": member_count,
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

#[derive(Debug, Deserialize)]
struct AddMember {
    username: String,
    #[serde(default)]
    role: Option<String>,
}

async fn add_member(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path(id): Path<i64>,
    headers: HeaderMap,
    client_ip: ClientIp,
    Json(request): Json<AddMember>,
) -> ApiResult<Response> {
    let namespace = require_namespace(&state, id).await?;
    let username = request.username.trim();
    if username.is_empty() {
        return Err(ApiError::bad_request("username required"));
    }
    let role = request.role.as_deref().unwrap_or("member").trim();
    if role != "admin" && role != "member" {
        return Err(ApiError::bad_request("role must be `admin` or `member`"));
    }

    let user: Option<(i64, String)> =
        sqlx::query_as("SELECT id, username FROM users WHERE username = ? COLLATE NOCASE LIMIT 1")
            .bind(username)
            .fetch_optional(&state.db)
            .await?;
    let Some((user_id, user_name)) = user else {
        return Err(ApiError::not_found("user not found"));
    };
    if namespace.owner_user_id == Some(user_id) {
        return Err(ApiError::bad_request(
            "the owner is implicit and cannot be added as a member",
        ));
    }

    sqlx::query(
        "INSERT INTO namespace_members (namespace_id, user_id, role, created_at) \
         VALUES (?, ?, ?, ?) \
         ON CONFLICT(namespace_id, user_id) DO UPDATE SET role = excluded.role",
    )
    .bind(namespace.id)
    .bind(user_id)
    .bind(role)
    .bind(Utc::now())
    .execute(&state.db)
    .await?;

    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "namespace.member_add",
            target_kind: "namespace",
            target_id: Some(namespace.id),
            target_label: &namespace.name,
            summary: format!(
                "added {user_name} to namespace {} as {role}",
                namespace.name
            ),
            metadata: Some(json!({
                "user_id": user_id,
                "username": user_name,
                "role": role,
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

async fn remove_member(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path((id, user_id)): Path<(i64, i64)>,
    headers: HeaderMap,
    client_ip: ClientIp,
) -> ApiResult<Response> {
    let namespace = require_namespace(&state, id).await?;
    if namespace.owner_user_id == Some(user_id) {
        return Err(ApiError::bad_request(
            "the owner cannot be removed from the namespace",
        ));
    }
    let username: Option<String> = sqlx::query_scalar(
        "SELECT u.username FROM namespace_members m JOIN users u ON u.id = m.user_id \
         WHERE m.namespace_id = ? AND m.user_id = ? LIMIT 1",
    )
    .bind(namespace.id)
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?;
    let Some(username) = username else {
        return Err(ApiError::not_found("member not found"));
    };

    sqlx::query("DELETE FROM namespace_members WHERE namespace_id = ? AND user_id = ?")
        .bind(namespace.id)
        .bind(user_id)
        .execute(&state.db)
        .await?;

    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "namespace.member_remove",
            target_kind: "namespace",
            target_id: Some(namespace.id),
            target_label: &namespace.name,
            summary: format!("removed {username} from namespace {}", namespace.name),
            metadata: Some(json!({ "user_id": user_id, "username": username })),
            success: true,
            error: None,
            ip: client_ip.0.as_deref(),
            user_agent: user_agent(&headers).as_deref(),
        },
    )
    .await;
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[derive(Debug, Deserialize)]
struct TransferNamespace {
    username: String,
}

async fn transfer_namespace(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path(id): Path<i64>,
    headers: HeaderMap,
    client_ip: ClientIp,
    Json(request): Json<TransferNamespace>,
) -> ApiResult<Response> {
    let namespace = require_namespace(&state, id).await?;
    if namespace.kind != "workspace" {
        return Err(ApiError::bad_request(
            "personal namespaces cannot be transferred",
        ));
    }
    let username = request.username.trim();
    if username.is_empty() {
        return Err(ApiError::bad_request("username required"));
    }
    let target: Option<(i64, String, Option<DateTime<Utc>>)> = sqlx::query_as(
        "SELECT id, username, disabled_at FROM users WHERE username = ? COLLATE NOCASE LIMIT 1",
    )
    .bind(username)
    .fetch_optional(&state.db)
    .await?;
    let Some((target_id, target_username, disabled_at)) = target else {
        return Err(ApiError::not_found("user not found"));
    };
    if disabled_at.is_some() {
        return Err(ApiError::bad_request("the target account is suspended"));
    }
    if namespace.owner_user_id == Some(target_id) {
        return Err(ApiError::conflict(
            "the target account already owns this namespace",
        ));
    }
    let previous_owner: Option<String> = match namespace.owner_user_id {
        Some(owner_id) => {
            sqlx::query_scalar("SELECT username FROM users WHERE id = ? LIMIT 1")
                .bind(owner_id)
                .fetch_optional(&state.db)
                .await?
        }
        None => None,
    };

    sqlx::query("UPDATE namespaces SET owner_user_id = ?, updated_at = ? WHERE id = ?")
        .bind(target_id)
        .bind(Utc::now())
        .bind(namespace.id)
        .execute(&state.db)
        .await?;

    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "namespace.transfer",
            target_kind: "namespace",
            target_id: Some(namespace.id),
            target_label: &namespace.name,
            summary: format!(
                "transferred namespace {} to {target_username}",
                namespace.name
            ),
            metadata: Some(json!({
                "previous_owner_id": namespace.owner_user_id,
                "previous_owner_username": previous_owner,
                "owner_user_id": target_id,
                "owner_username": target_username,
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
// Repositories
// ---------------------------------------------------------------------------

const REPOSITORY_SELECT: &str = "SELECT r.id, n.name AS namespace_name, r.name, r.path, \
    r.description, r.is_public, r.is_hidden, r.created_at, r.updated_at AS row_updated_at, \
    (SELECT MAX(t.updated_at) FROM tags t WHERE t.repository_id = r.id) AS latest_tag_updated_at, \
    (SELECT COUNT(*) FROM tags t WHERE t.repository_id = r.id) AS tag_count \
    FROM repositories r JOIN namespaces n ON n.id = r.namespace_id WHERE 1=1";

#[derive(Debug, sqlx::FromRow)]
struct RepositoryRow {
    id: i64,
    namespace_name: String,
    name: String,
    path: String,
    description: Option<String>,
    is_public: bool,
    is_hidden: bool,
    created_at: DateTime<Utc>,
    row_updated_at: DateTime<Utc>,
    latest_tag_updated_at: Option<DateTime<Utc>>,
    tag_count: i64,
}

impl RepositoryRow {
    /// Content recency: the newest tag, falling back to the row for an empty
    /// repository (the same rule the public repository listings use).
    fn updated_at(&self) -> DateTime<Utc> {
        self.latest_tag_updated_at.unwrap_or(self.row_updated_at)
    }

    fn item(&self, size: i64) -> RepositoryItem {
        RepositoryItem {
            id: self.id,
            namespace: self.namespace_name.clone(),
            name: self.name.clone(),
            path: self.path.clone(),
            description: self.description.clone(),
            is_public: self.is_public,
            is_hidden: self.is_hidden,
            tag_count: self.tag_count,
            size,
            updated_at: self.updated_at(),
            created_at: self.created_at,
        }
    }

    fn namespace_item(&self, size: i64) -> NamespaceRepositoryItem {
        NamespaceRepositoryItem {
            id: self.id,
            name: self.name.clone(),
            path: self.path.clone(),
            is_public: self.is_public,
            description: self.description.clone(),
            is_hidden: self.is_hidden,
            tag_count: self.tag_count,
            size,
            updated_at: self.updated_at(),
        }
    }
}

#[derive(Debug, Serialize)]
struct RepositoryItem {
    id: i64,
    namespace: String,
    name: String,
    path: String,
    description: Option<String>,
    is_public: bool,
    is_hidden: bool,
    tag_count: i64,
    size: i64,
    updated_at: DateTime<Utc>,
    created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
struct RepositoryDetailItem {
    id: i64,
    namespace: String,
    name: String,
    path: String,
    description: Option<String>,
    is_public: bool,
    is_hidden: bool,
    tag_count: i64,
    size: i64,
    updated_at: DateTime<Utc>,
    created_at: DateTime<Utc>,
    pull_count: i64,
    manifest_count: i64,
    created_by: Option<UserRef>,
}

#[derive(Debug, Serialize)]
struct RepositoryTagItem {
    name: String,
    digest: String,
    size: i64,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
struct RepositoryListQuery {
    #[serde(default)]
    q: Option<String>,
    #[serde(default)]
    namespace: Option<String>,
    #[serde(default)]
    visibility: Option<String>,
    #[serde(default)]
    hidden: Option<bool>,
    #[serde(default)]
    sort: Option<String>,
    #[serde(default)]
    page: Option<i64>,
    #[serde(default)]
    per_page: Option<i64>,
}

fn push_repository_filters(
    builder: &mut QueryBuilder<sqlx::Sqlite>,
    query: &RepositoryListQuery,
) -> ApiResult<()> {
    if let Some(q) = query.q.as_deref().map(str::trim).filter(|q| !q.is_empty()) {
        let pattern = like_pattern(q);
        builder
            .push(" AND (r.name LIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\' OR r.path LIKE ")
            .push_bind(pattern)
            .push(" ESCAPE '\\')");
    }
    if let Some(namespace) = query
        .namespace
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        builder
            .push(" AND n.name = ")
            .push_bind(namespace.to_string());
    }
    match query.visibility.as_deref().map(str::trim).unwrap_or("") {
        "" => {}
        "public" => {
            builder.push(" AND r.is_public = 1");
        }
        "private" => {
            builder.push(" AND r.is_public = 0");
        }
        other => {
            return Err(ApiError::bad_request(format!(
                "unknown visibility `{other}`"
            )));
        }
    }
    if let Some(hidden) = query.hidden {
        builder.push(" AND r.is_hidden = ").push_bind(hidden);
    }
    Ok(())
}

async fn load_repository_row(state: &AppState, id: i64) -> ApiResult<RepositoryRow> {
    let mut query = QueryBuilder::<sqlx::Sqlite>::new(REPOSITORY_SELECT);
    query.push(" AND r.id = ").push_bind(id);
    query
        .build_query_as::<RepositoryRow>()
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| ApiError::not_found("repository not found"))
}

async fn list_repositories(
    State(state): State<AppState>,
    Admin(_ctx): Admin,
    Query(query): Query<RepositoryListQuery>,
) -> ApiResult<Response> {
    let pagination = Pagination::from_parts(query.page, query.per_page);
    let sort = query.sort.as_deref().unwrap_or("updated").trim();
    if sort != "updated" && sort != "name" && sort != "size" {
        return Err(ApiError::bad_request(
            "sort must be `updated`, `name` or `size`",
        ));
    }

    let mut count = QueryBuilder::<sqlx::Sqlite>::new(
        "SELECT COUNT(*) FROM repositories r JOIN namespaces n ON n.id = r.namespace_id WHERE 1=1",
    );
    push_repository_filters(&mut count, &query)?;
    let total: i64 = count.build_query_scalar().fetch_one(&state.db).await?;

    let mut rows = QueryBuilder::<sqlx::Sqlite>::new(REPOSITORY_SELECT);
    push_repository_filters(&mut rows, &query)?;
    match sort {
        "name" => {
            rows.push(" ORDER BY r.name COLLATE NOCASE ASC");
        }
        // Size is only known after the graph scan, so the whole filtered set
        // is ordered in Rust; the base order keeps the scan deterministic.
        "size" => {
            rows.push(" ORDER BY r.name COLLATE NOCASE ASC");
        }
        _ => {
            rows.push(
                " ORDER BY COALESCE((SELECT MAX(t.updated_at) FROM tags t \
                  WHERE t.repository_id = r.id), r.updated_at) DESC, \
                  r.name COLLATE NOCASE ASC",
            );
        }
    }
    if sort != "size" {
        rows.push(" LIMIT ").push_bind(pagination.per_page);
        rows.push(" OFFSET ").push_bind(pagination.offset() as i64);
    }
    let repository_rows = rows
        .build_query_as::<RepositoryRow>()
        .fetch_all(&state.db)
        .await?;

    let blob_rows = load_tag_blob_rows(&state).await?;
    let sizes = repository_size_map(&blob_rows);
    let mut items: Vec<RepositoryItem> = repository_rows
        .iter()
        .map(|row| {
            let size = sizes.get(&row.id).map(|(total, _)| *total).unwrap_or(0);
            row.item(size)
        })
        .collect();
    if sort == "size" {
        items.sort_by(|a, b| {
            b.size
                .cmp(&a.size)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        items = pagination.window(items);
    }

    Ok(Json(pagination.envelope(items, total)).into_response())
}

/// CSV export of the filtered repository list (no pagination; capped at 100k).
async fn export_repositories(
    State(state): State<AppState>,
    Admin(_ctx): Admin,
    Query(query): Query<RepositoryListQuery>,
) -> ApiResult<Response> {
    let mut rows = QueryBuilder::<sqlx::Sqlite>::new(REPOSITORY_SELECT);
    push_repository_filters(&mut rows, &query)?;
    rows.push(" ORDER BY r.name COLLATE NOCASE ASC LIMIT 100000");
    let repository_rows = rows
        .build_query_as::<RepositoryRow>()
        .fetch_all(&state.db)
        .await?;

    let blob_rows = load_tag_blob_rows(&state).await?;
    let sizes = repository_size_map(&blob_rows);

    fn quoted(value: &str) -> String {
        format!("\"{}\"", value.replace('"', "\"\""))
    }

    let mut csv = String::from(
        "id,namespace,name,path,is_public,is_hidden,tag_count,size,created_at,updated_at\n",
    );
    for row in &repository_rows {
        let size = sizes.get(&row.id).map(|(total, _)| *total).unwrap_or(0);
        csv.push_str(&format!(
            "{},{},{},{},{},{},{},{},{},{}\n",
            row.id,
            quoted(&row.namespace_name),
            quoted(&row.name),
            quoted(&row.path),
            row.is_public,
            row.is_hidden,
            row.tag_count,
            size,
            quoted(&row.created_at.to_rfc3339()),
            quoted(&row.updated_at().to_rfc3339()),
        ));
    }

    Ok((
        [
            (axum::http::header::CONTENT_TYPE, "text/csv; charset=utf-8"),
            (
                axum::http::header::CONTENT_DISPOSITION,
                "attachment; filename=\"lighthouse-repositories.csv\"",
            ),
        ],
        csv,
    )
        .into_response())
}

async fn repository_detail(
    State(state): State<AppState>,
    Admin(_ctx): Admin,
    Path(id): Path<i64>,
) -> ApiResult<Response> {
    Ok(Json(repository_detail_body(&state, id).await?).into_response())
}

/// Repository detail shared by `GET` and `PATCH`, so an update returns the same
/// shape as a read.
async fn repository_detail_body(state: &AppState, id: i64) -> ApiResult<Value> {
    let row = load_repository_row(state, id).await?;
    let blob_rows = load_tag_blob_rows(state).await?;
    let sizes = repository_size_map(&blob_rows);
    let tag_sizes = tag_size_map(&blob_rows);
    let size = sizes.get(&id).map(|(total, _)| *total).unwrap_or(0);

    let pull_count: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(pulls), 0) FROM pull_stats WHERE repository_id = ?",
    )
    .bind(id)
    .fetch_one(&state.db)
    .await?;
    let manifest_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM manifest_repositories WHERE repository_id = ?")
            .bind(id)
            .fetch_one(&state.db)
            .await?;
    let created_by_id: Option<i64> =
        sqlx::query_scalar("SELECT created_by FROM repositories WHERE id = ?")
            .bind(id)
            .fetch_one(&state.db)
            .await?;
    let created_by = match created_by_id {
        Some(user_id) => user_summary(&state.db, user_id)
            .await?
            .as_ref()
            .map(UserRef::from_summary),
        None => None,
    };

    let tags: Vec<RepositoryTagItem> = sqlx::query_as::<_, (i64, String, String, DateTime<Utc>)>(
        "SELECT t.id, t.name, m.digest, t.updated_at FROM tags t \
         JOIN manifests m ON m.id = t.manifest_id \
         WHERE t.repository_id = ? ORDER BY t.name",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .map(|(tag_id, name, digest, updated_at)| RepositoryTagItem {
        name,
        digest,
        size: tag_sizes.get(&tag_id).map(|(total, _)| *total).unwrap_or(0),
        updated_at,
    })
    .collect();

    let repository = RepositoryDetailItem {
        id: row.id,
        namespace: row.namespace_name.clone(),
        name: row.name.clone(),
        path: row.path.clone(),
        description: row.description.clone(),
        is_public: row.is_public,
        is_hidden: row.is_hidden,
        tag_count: row.tag_count,
        size,
        updated_at: row.updated_at(),
        created_at: row.created_at,
        pull_count,
        manifest_count,
        created_by,
    };
    Ok(json!({ "repository": repository, "tags": tags }))
}

#[derive(Debug, Deserialize)]
struct UpdateRepository {
    #[serde(default, deserialize_with = "deserialize_present_option")]
    description: Option<Option<String>>,
    #[serde(default)]
    is_public: Option<bool>,
    #[serde(default)]
    is_hidden: Option<bool>,
}

async fn update_repository(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path(id): Path<i64>,
    headers: HeaderMap,
    client_ip: ClientIp,
    Json(request): Json<UpdateRepository>,
) -> ApiResult<Response> {
    let row = load_repository_row(&state, id).await?;
    if request.description.is_none() && request.is_public.is_none() && request.is_hidden.is_none() {
        return Err(ApiError::bad_request("no changes supplied"));
    }

    let mut changed: Vec<&str> = Vec::new();
    let description = match request.description {
        Some(value) => {
            changed.push("description");
            normalize_optional(value)
        }
        None => row.description.clone(),
    };
    let is_public = match request.is_public {
        Some(value) => {
            changed.push("is_public");
            value
        }
        None => row.is_public,
    };
    let is_hidden = match request.is_hidden {
        Some(value) => {
            changed.push("is_hidden");
            value
        }
        None => row.is_hidden,
    };
    sqlx::query(
        "UPDATE repositories SET description = ?, is_public = ?, is_hidden = ?, updated_at = ? \
         WHERE id = ?",
    )
    .bind(&description)
    .bind(is_public)
    .bind(is_hidden)
    .bind(Utc::now())
    .bind(id)
    .execute(&state.db)
    .await?;

    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "repository.update",
            target_kind: "repository",
            target_id: Some(id),
            target_label: &row.name,
            summary: format!("updated repository {}", row.name),
            metadata: Some(json!({
                "fields": changed,
                "is_public": is_public,
                "is_hidden": is_hidden,
            })),
            success: true,
            error: None,
            ip: client_ip.0.as_deref(),
            user_agent: user_agent(&headers).as_deref(),
        },
    )
    .await;

    let row = load_repository_row(&state, id).await?;
    let blob_rows = load_tag_blob_rows(&state).await?;
    let sizes = repository_size_map(&blob_rows);
    let size = sizes.get(&id).map(|(total, _)| *total).unwrap_or(0);
    Ok(Json(row.item(size)).into_response())
}

async fn delete_repository(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path(id): Path<i64>,
    headers: HeaderMap,
    client_ip: ClientIp,
    Json(request): Json<DeleteConfirm>,
) -> ApiResult<Response> {
    let row = load_repository_row(&state, id).await?;
    require_confirm(&row.name, &request.confirm)?;

    let blob_rows = load_tag_blob_rows(&state).await?;
    let sizes = repository_size_map(&blob_rows);
    let size = sizes.get(&id).map(|(total, _)| *total).unwrap_or(0);

    sqlx::query("DELETE FROM repositories WHERE id = ?")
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
        tracing::info!(blobs = report.blobs_deleted, "repository delete gc");
    }

    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "repository.delete",
            target_kind: "repository",
            target_id: Some(id),
            target_label: &row.name,
            summary: format!("deleted repository {}", row.name),
            metadata: Some(json!({
                "namespace": row.namespace_name,
                "tag_count": row.tag_count,
                "size": size,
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

/// Maximum number of tag names accepted by one bulk deletion.
const TAGS_DELETE_MAX: usize = 500;

/// Maximum number of removed tag names copied into the audit metadata.
const TAGS_AUDIT_MAX_NAMES: usize = 100;

#[derive(Debug, Deserialize)]
struct DeleteTags {
    #[serde(default)]
    tags: Vec<String>,
    confirm: String,
}

async fn delete_tags(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    Path(id): Path<i64>,
    headers: HeaderMap,
    client_ip: ClientIp,
    Json(request): Json<DeleteTags>,
) -> ApiResult<Response> {
    let row = load_repository_row(&state, id).await?;
    require_confirm(&row.name, &request.confirm)?;

    let tags: Vec<String> = request
        .tags
        .iter()
        .map(|tag| tag.trim().to_string())
        .filter(|tag| !tag.is_empty())
        .collect();
    if tags.is_empty() {
        return Err(ApiError::bad_request("at least one tag is required"));
    }
    if tags.len() > TAGS_DELETE_MAX {
        return Err(ApiError::bad_request(format!(
            "at most {TAGS_DELETE_MAX} tags can be deleted per request"
        )));
    }

    let mut removed: Vec<String> = Vec::new();
    for tag in &tags {
        if state.registry.delete_tag(id, tag).await? {
            removed.push(tag.clone());
        }
    }

    if !removed.is_empty()
        && let Ok(report) = crate::storage::gc::collect(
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
        tracing::info!(
            blobs = report.blobs_deleted,
            tags = removed.len(),
            "tag delete gc"
        );
    }

    let names: Vec<&str> = removed
        .iter()
        .take(TAGS_AUDIT_MAX_NAMES)
        .map(String::as_str)
        .collect();
    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "repository.tags_delete",
            target_kind: "repository",
            target_id: Some(id),
            target_label: &row.name,
            summary: format!("deleted {} tags from {}", removed.len(), row.name),
            metadata: Some(json!({
                "count": removed.len(),
                "tags": names,
                "truncated": removed.len() > names.len(),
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
