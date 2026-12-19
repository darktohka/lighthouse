//! Maintenance task API.
//!
//! Tasks run in-process and are persisted in `admin_tasks`; `POST` returns
//! `202 Accepted` with a running task and the UI polls `GET …/{id}`.

use axum::Json;
use axum::Router;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::auth::middleware::Admin;
use crate::error::{ApiError, ApiResult};
use crate::logging::ClientIp;
use crate::state::AppState;
use crate::tasks::{TaskKind, TaskManager};

use super::shared::{AuditEntry, SameOrigin, record_audit, user_agent};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/admin/tasks", get(list).post(start))
        .route("/api/admin/tasks/{id}", get(detail))
}

#[derive(Debug, Deserialize)]
struct LimitQuery {
    #[serde(default)]
    limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct StartTask {
    kind: String,
    #[serde(default)]
    params: Value,
}

async fn list(
    State(state): State<AppState>,
    Admin(_ctx): Admin,
    Query(query): Query<LimitQuery>,
) -> ApiResult<Response> {
    let tasks = TaskManager::list(&state.db, query.limit.unwrap_or(25)).await?;
    Ok(Json(json!({ "items": tasks })).into_response())
}

async fn detail(
    State(state): State<AppState>,
    Admin(_ctx): Admin,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let task = TaskManager::find(&state.db, &id)
        .await?
        .ok_or_else(|| ApiError::not_found("task not found"))?;
    Ok(Json(task).into_response())
}

async fn start(
    State(state): State<AppState>,
    Admin(ctx): Admin,
    _guard: SameOrigin,
    headers: axum::http::HeaderMap,
    client_ip: ClientIp,
    Json(request): Json<StartTask>,
) -> ApiResult<Response> {
    let kind = TaskKind::parse(request.kind.trim())
        .ok_or_else(|| ApiError::bad_request("unknown task kind"))?;
    let params = request.params;
    let params = if params.is_null() {
        json!({})
    } else if params.is_object() {
        params
    } else {
        return Err(ApiError::bad_request("params must be an object"));
    };
    let audit_params = params.clone();
    let task = state.tasks.start(&state, &ctx, kind, params).await?;
    record_audit(
        &state.db,
        AuditEntry {
            actor: &ctx,
            action: "task.start",
            target_kind: "task",
            target_id: None,
            target_label: kind.as_str(),
            summary: format!("started the {} maintenance task", kind.as_str()),
            metadata: Some(json!({ "task_id": task.id, "params": audit_params })),
            success: true,
            error: None,
            ip: client_ip.0.as_deref(),
            user_agent: user_agent(&headers).as_deref(),
        },
    )
    .await;
    Ok((StatusCode::ACCEPTED, Json(task)).into_response())
}
