//! Administration overview: instance-wide counts, storage and recent activity.

use axum::Json;
use axum::Router;
use axum::extract::State;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use chrono::{Duration, Utc};
use serde_json::json;

use crate::auth::middleware::Admin;
use crate::error::ApiResult;
use crate::state::AppState;
use crate::tasks::TaskManager;

use super::shared::recent_audit;

pub fn router() -> Router<AppState> {
    Router::new().route("/api/admin/overview", get(overview))
}

async fn count(db: &crate::db::Db, sql: &'static str) -> ApiResult<i64> {
    Ok(sqlx::query_scalar(sql).fetch_one(db).await?)
}

async fn overview(State(state): State<AppState>, Admin(_ctx): Admin) -> ApiResult<Response> {
    let db = &state.db;
    let now = Utc::now();
    let day_ago = now - Duration::hours(24);

    let users = count(db, "SELECT COUNT(*) FROM users").await?;
    let verified_users = count(db, "SELECT COUNT(*) FROM users WHERE email_verified = 1").await?;
    let admin_users = count(db, "SELECT COUNT(*) FROM users WHERE is_admin = 1").await?;
    let passwordless_users = count(
        db,
        "SELECT COUNT(*) FROM users WHERE password_hash NOT LIKE '$argon2%'",
    )
    .await?;
    let two_factor_users = count(db, "SELECT COUNT(*) FROM users WHERE totp_enabled = 1").await?;
    let disabled_users = count(
        db,
        "SELECT COUNT(*) FROM users WHERE disabled_at IS NOT NULL",
    )
    .await?;

    let namespaces = count(db, "SELECT COUNT(*) FROM namespaces").await?;
    let user_namespaces = count(db, "SELECT COUNT(*) FROM namespaces WHERE kind = 'user'").await?;
    let workspaces = count(
        db,
        "SELECT COUNT(*) FROM namespaces WHERE kind = 'workspace'",
    )
    .await?;

    let repositories = count(db, "SELECT COUNT(*) FROM repositories").await?;
    let public_repositories =
        count(db, "SELECT COUNT(*) FROM repositories WHERE is_public = 1").await?;
    let hidden_repositories =
        count(db, "SELECT COUNT(*) FROM repositories WHERE is_hidden = 1").await?;
    let tags = count(db, "SELECT COUNT(*) FROM tags").await?;
    let manifests = count(db, "SELECT COUNT(*) FROM manifests").await?;
    let blobs = count(db, "SELECT COUNT(*) FROM blobs").await?;

    let active_sessions: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sessions WHERE revoked_at IS NULL AND expires_at > ?",
    )
    .bind(now)
    .fetch_one(db)
    .await?;
    let uploads = count(db, "SELECT COUNT(*) FROM uploads").await?;
    let upload_bytes: i64 = sqlx::query_scalar("SELECT COALESCE(SUM(offset), 0) FROM uploads")
        .fetch_one(db)
        .await?;

    let pulls_24h: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM pull_events WHERE created_at >= ?")
            .bind(day_ago)
            .fetch_one(db)
            .await?;
    let pushes_24h: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM registry_events WHERE action LIKE '%.push' AND created_at >= ?",
    )
    .bind(day_ago)
    .fetch_one(db)
    .await?;
    let logins_24h: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM login_events WHERE created_at >= ?")
            .bind(day_ago)
            .fetch_one(db)
            .await?;
    let failed_logins_24h: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM login_events WHERE success = 0 AND created_at >= ?",
    )
    .bind(day_ago)
    .fetch_one(db)
    .await?;

    let blob_bytes: i64 = sqlx::query_scalar("SELECT COALESCE(SUM(size), 0) FROM blobs")
        .fetch_one(db)
        .await?;
    let (database_bytes, database_wal_bytes) =
        crate::tasks::database_sizes(&state.config.database_url).await;

    // Largest repositories by reachable content, for the storage breakdown.
    let repository_rows: Vec<(i64, String)> =
        sqlx::query_as("SELECT id, name FROM repositories ORDER BY name COLLATE NOCASE")
            .fetch_all(db)
            .await?;
    let mut top_repositories: Vec<(String, i64)> = {
        let blob_rows = crate::api::load_tag_blob_rows(&state).await?;
        let sizes = crate::api::repository_size_map(&blob_rows);
        repository_rows
            .into_iter()
            .map(|(id, name)| {
                let size = sizes.get(&id).map(|(total, _)| *total).unwrap_or(0);
                (name, size)
            })
            .filter(|(_, size)| *size > 0)
            .collect()
    };
    top_repositories.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    top_repositories.truncate(8);

    // Thirty-day activity series for the overview charts. Days with no rows are
    // filled in by the client so the x-axis stays continuous.
    let series_start = (now - Duration::days(29)).format("%Y-%m-%d").to_string();
    let signups: Vec<(String, i64)> = sqlx::query_as(
        "SELECT substr(created_at, 1, 10) AS day, COUNT(*) FROM users \
         WHERE substr(created_at, 1, 10) >= ? GROUP BY day ORDER BY day",
    )
    .bind(&series_start)
    .fetch_all(db)
    .await?;
    let pulls_series: Vec<(String, i64)> = sqlx::query_as(
        "SELECT day, COALESCE(SUM(pulls), 0) FROM pull_stats \
         WHERE day >= ? GROUP BY day ORDER BY day",
    )
    .bind(&series_start)
    .fetch_all(db)
    .await?;
    let pushes_series: Vec<(String, i64)> = sqlx::query_as(
        "SELECT substr(created_at, 1, 10) AS day, COUNT(*) FROM registry_events \
         WHERE action LIKE '%.push' AND substr(created_at, 1, 10) >= ? \
         GROUP BY day ORDER BY day",
    )
    .bind(&series_start)
    .fetch_all(db)
    .await?;

    let last_gc = TaskManager::last_of_kind(db, &["gc_run", "gc_dry_run"]).await?;
    let recent_tasks = TaskManager::list(db, 5).await?;
    let audit = recent_audit(db, 6).await?;

    let janitor_next_run =
        now + chrono::Duration::from_std(crate::until_next_midnight(now)).unwrap_or_default();
    let uptime_seconds = (now - state.started_at).num_seconds().max(0);

    let series = |rows: Vec<(String, i64)>| {
        rows.into_iter()
            .map(|(day, count)| json!({ "day": day, "count": count }))
            .collect::<Vec<_>>()
    };

    Ok(Json(json!({
        "counts": {
            "users": users,
            "verified_users": verified_users,
            "admin_users": admin_users,
            "passwordless_users": passwordless_users,
            "two_factor_users": two_factor_users,
            "disabled_users": disabled_users,
            "namespaces": namespaces,
            "user_namespaces": user_namespaces,
            "workspaces": workspaces,
            "repositories": repositories,
            "public_repositories": public_repositories,
            "hidden_repositories": hidden_repositories,
            "tags": tags,
            "manifests": manifests,
            "blobs": blobs,
            "active_sessions": active_sessions,
            "uploads": uploads,
            "upload_bytes": upload_bytes,
            "pulls_24h": pulls_24h,
            "pushes_24h": pushes_24h,
            "logins_24h": logins_24h,
            "failed_logins_24h": failed_logins_24h,
        },
        "storage": {
            "blob_bytes": blob_bytes,
            "database_bytes": database_bytes,
            "database_wal_bytes": database_wal_bytes,
            "top_repositories": top_repositories
                .iter()
                .map(|(name, size)| json!({ "name": name, "size": size }))
                .collect::<Vec<_>>(),
        },
        "runtime": {
            "version": env!("CARGO_PKG_VERSION"),
            "started_at": state.started_at,
            "uptime_seconds": uptime_seconds,
            "public_host": state.config.public_host,
            "base_url": state.config.base_url,
            "janitor_next_run": janitor_next_run,
        },
        "series": {
            "signups": series(signups),
            "pulls": series(pulls_series),
            "pushes": series(pushes_series),
        },
        "last_gc": last_gc,
        "recent_tasks": recent_tasks,
        "recent_audit": audit,
    }))
    .into_response())
}
