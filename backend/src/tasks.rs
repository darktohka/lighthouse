//! Administrator maintenance tasks.
//!
//! Every task is persisted in `admin_tasks` before it starts and updated when
//! it finishes, so the panel can show history and survive a restart. Execution
//! is in-process: a task that was still `running` when the process stopped is
//! marked `failed` on the next boot by [`TaskManager::recover`].
//!
//! At most one task per resource group runs at a time (`gc`, `storage`, `db`,
//! …). This keeps two destructive passes from racing without serialising
//! unrelated work such as an e-mail test.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use anyhow::Result;
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::{Value, json};

use crate::db::Db;
use crate::error::{ApiError, ApiResult};
use crate::state::{AppState, AuthContext};
use crate::storage::upload::Uploads;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskKind {
    GcDryRun,
    GcRun,
    SweepOrphans,
    UploadsCleanup,
    SessionsCleanup,
    TokensCleanup,
    CacheFlush,
    DbOptimize,
    DbCheckpoint,
    DbQuickCheck,
    DbVacuum,
    EmailTest,
}

impl TaskKind {
    pub fn parse(raw: &str) -> Option<Self> {
        Some(match raw {
            "gc_dry_run" => Self::GcDryRun,
            "gc_run" => Self::GcRun,
            "storage_sweep_orphans" => Self::SweepOrphans,
            "uploads_cleanup" => Self::UploadsCleanup,
            "sessions_cleanup" => Self::SessionsCleanup,
            "tokens_cleanup" => Self::TokensCleanup,
            "cache_flush" => Self::CacheFlush,
            "db_optimize" => Self::DbOptimize,
            "db_checkpoint" => Self::DbCheckpoint,
            "db_quick_check" => Self::DbQuickCheck,
            "db_vacuum" => Self::DbVacuum,
            "email_test" => Self::EmailTest,
            _ => return None,
        })
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::GcDryRun => "gc_dry_run",
            Self::GcRun => "gc_run",
            Self::SweepOrphans => "storage_sweep_orphans",
            Self::UploadsCleanup => "uploads_cleanup",
            Self::SessionsCleanup => "sessions_cleanup",
            Self::TokensCleanup => "tokens_cleanup",
            Self::CacheFlush => "cache_flush",
            Self::DbOptimize => "db_optimize",
            Self::DbCheckpoint => "db_checkpoint",
            Self::DbQuickCheck => "db_quick_check",
            Self::DbVacuum => "db_vacuum",
            Self::EmailTest => "email_test",
        }
    }

    /// Tasks in the same group never run concurrently.
    fn group(self) -> &'static str {
        match self {
            Self::GcDryRun | Self::GcRun => "gc",
            Self::SweepOrphans => "storage",
            Self::UploadsCleanup => "uploads",
            Self::SessionsCleanup => "sessions",
            Self::TokensCleanup => "tokens",
            Self::CacheFlush => "caches",
            Self::DbOptimize | Self::DbCheckpoint | Self::DbQuickCheck | Self::DbVacuum => "db",
            Self::EmailTest => "email",
        }
    }

    /// Whether the task can change on-disk content or the database.
    pub fn is_mutating(self) -> bool {
        !matches!(self, Self::GcDryRun | Self::DbQuickCheck | Self::EmailTest)
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct TaskView {
    pub id: String,
    pub kind: String,
    pub status: String,
    pub params: Value,
    pub result: Option<Value>,
    pub error: Option<String>,
    pub actor_user_id: Option<i64>,
    pub actor_username: Option<String>,
    pub created_at: DateTime<Utc>,
    pub started_at: Option<DateTime<Utc>>,
    pub finished_at: Option<DateTime<Utc>>,
}

#[derive(sqlx::FromRow)]
struct TaskRow {
    id: String,
    kind: String,
    status: String,
    params: Option<String>,
    result: Option<String>,
    error: Option<String>,
    actor_user_id: Option<i64>,
    actor_username: Option<String>,
    created_at: DateTime<Utc>,
    started_at: Option<DateTime<Utc>>,
    finished_at: Option<DateTime<Utc>>,
}

impl From<TaskRow> for TaskView {
    fn from(row: TaskRow) -> Self {
        Self {
            id: row.id,
            kind: row.kind,
            status: row.status,
            params: parse_json(row.params),
            result: row.result.map(|value| parse_json(Some(value))),
            error: row.error,
            actor_user_id: row.actor_user_id,
            actor_username: row.actor_username,
            created_at: row.created_at,
            started_at: row.started_at,
            finished_at: row.finished_at,
        }
    }
}

fn parse_json(raw: Option<String>) -> Value {
    raw.and_then(|value| serde_json::from_str(&value).ok())
        .unwrap_or(Value::Null)
}

/// Shared task state: the set of resource groups currently executing.
pub struct TaskManager {
    running: Mutex<HashSet<&'static str>>,
}

impl Default for TaskManager {
    fn default() -> Self {
        Self::new()
    }
}

impl TaskManager {
    pub fn new() -> Self {
        Self {
            running: Mutex::new(HashSet::new()),
        }
    }

    /// Marks tasks left `queued`/`running` by a previous process as interrupted.
    pub async fn recover(db: &Db) -> Result<()> {
        let now = Utc::now();
        sqlx::query(
            "UPDATE admin_tasks SET status = 'failed', finished_at = ?, \
             error = COALESCE(error, 'interrupted by process restart') \
             WHERE status IN ('queued', 'running')",
        )
        .bind(now)
        .execute(db)
        .await?;
        Ok(())
    }

    /// Starts a task. The returned view has status `running` and the caller is
    /// expected to respond with `202 Accepted` and poll [`TaskManager::find`].
    pub async fn start(
        self: &Arc<Self>,
        state: &AppState,
        actor: &AuthContext,
        kind: TaskKind,
        params: Value,
    ) -> ApiResult<TaskView> {
        self.validate_params(state, actor, kind, &params).await?;

        let group = kind.group();
        {
            let mut running = self.running.lock().expect("task lock poisoned");
            if running.contains(group) {
                return Err(ApiError::conflict(format!(
                    "another {} task is already running",
                    group
                )));
            }
            running.insert(group);
        }

        let now = Utc::now();
        let id = uuid::Uuid::new_v4().to_string();
        let actor_username = match actor.user_id {
            Some(user_id) => {
                sqlx::query_scalar::<_, String>("SELECT username FROM users WHERE id = ?")
                    .bind(user_id)
                    .fetch_optional(&state.db)
                    .await
                    .ok()
                    .flatten()
            }
            None => actor.username.clone(),
        };
        let inserted = sqlx::query(
            "INSERT INTO admin_tasks \
             (id, kind, status, params, result, error, actor_user_id, actor_username, \
              created_at, started_at, finished_at) \
             VALUES (?, ?, 'running', ?, NULL, NULL, ?, ?, ?, ?, NULL)",
        )
        .bind(&id)
        .bind(kind.as_str())
        .bind(serde_json::to_string(&params).ok())
        .bind(actor.user_id)
        .bind(&actor_username)
        .bind(now)
        .bind(now)
        .execute(&state.db)
        .await;

        if let Err(err) = inserted {
            self.running
                .lock()
                .expect("task lock poisoned")
                .remove(group);
            return Err(err.into());
        }

        let state = state.clone();
        let manager = Arc::clone(self);
        let task_id = id.clone();
        let actor_user_id = actor.user_id;
        let task_params = params.clone();
        tokio::spawn(async move {
            let _guard = RunningGuard {
                manager: Arc::clone(&manager),
                group,
            };
            let outcome = run(&state, kind, &task_params, actor_user_id).await;
            let (status, result, error) = match outcome {
                Ok(value) => ("succeeded", Some(value), None),
                Err(err) => ("failed", None, Some(err.to_string())),
            };
            let finished = sqlx::query(
                "UPDATE admin_tasks SET status = ?, result = ?, error = ?, finished_at = ? \
                 WHERE id = ?",
            )
            .bind(status)
            .bind(result.and_then(|value| serde_json::to_string(&value).ok()))
            .bind(error)
            .bind(Utc::now())
            .bind(&task_id)
            .execute(&state.db)
            .await;
            if let Err(err) = finished {
                tracing::warn!(task = %task_id, error = %err, "failed to store task result");
            }
        });

        Ok(TaskView {
            id,
            kind: kind.as_str().to_string(),
            status: "running".to_string(),
            params,
            result: None,
            error: None,
            actor_user_id: actor.user_id,
            actor_username,
            created_at: now,
            started_at: Some(now),
            finished_at: None,
        })
    }

    async fn validate_params(
        &self,
        state: &AppState,
        actor: &AuthContext,
        kind: TaskKind,
        params: &Value,
    ) -> ApiResult<()> {
        let non_negative = |name: &str| -> ApiResult<()> {
            if let Some(value) = params.get(name).and_then(Value::as_i64)
                && value < 0
            {
                return Err(ApiError::bad_request(format!(
                    "{name} must be zero or positive"
                )));
            }
            Ok(())
        };
        match kind {
            TaskKind::GcDryRun | TaskKind::GcRun | TaskKind::SweepOrphans => {
                if params.get("grace_secs").is_some()
                    && params.get("grace_secs").and_then(Value::as_i64).is_none()
                {
                    return Err(ApiError::bad_request("grace_secs must be an integer"));
                }
                non_negative("grace_secs")?;
            }
            TaskKind::UploadsCleanup => {
                if params.get("ttl_secs").is_some()
                    && params.get("ttl_secs").and_then(Value::as_i64).is_none()
                {
                    return Err(ApiError::bad_request("ttl_secs must be an integer"));
                }
                non_negative("ttl_secs")?;
            }
            TaskKind::EmailTest => {
                let to = params
                    .get("to")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|value| !value.is_empty());
                let actor_id = actor
                    .user_id
                    .ok_or_else(|| ApiError::unauthorized("user session required"))?;
                if to.is_none() {
                    let email: Option<String> =
                        sqlx::query_scalar("SELECT email FROM users WHERE id = ?")
                            .bind(actor_id)
                            .fetch_optional(&state.db)
                            .await?;
                    if email.is_none() {
                        return Err(ApiError::bad_request("no destination e-mail address"));
                    }
                }
            }
            _ => {}
        }
        Ok(())
    }

    pub async fn find(db: &Db, id: &str) -> ApiResult<Option<TaskView>> {
        let row = sqlx::query_as::<_, TaskRow>(
            "SELECT id, kind, status, params, result, error, actor_user_id, actor_username, \
                    created_at, started_at, finished_at \
             FROM admin_tasks WHERE id = ? LIMIT 1",
        )
        .bind(id)
        .fetch_optional(db)
        .await?;
        Ok(row.map(TaskView::from))
    }

    pub async fn list(db: &Db, limit: i64) -> ApiResult<Vec<TaskView>> {
        let rows = sqlx::query_as::<_, TaskRow>(
            "SELECT id, kind, status, params, result, error, actor_user_id, actor_username, \
                    created_at, started_at, finished_at \
             FROM admin_tasks ORDER BY created_at DESC, rowid DESC LIMIT ?",
        )
        .bind(limit.clamp(1, 200))
        .fetch_all(db)
        .await?;
        Ok(rows.into_iter().map(TaskView::from).collect())
    }

    pub async fn last_of_kind(db: &Db, kinds: &[&str]) -> ApiResult<Option<TaskView>> {
        if kinds.is_empty() {
            return Ok(None);
        }
        let placeholders = vec!["?"; kinds.len()].join(",");
        let sql = format!(
            "SELECT id, kind, status, params, result, error, actor_user_id, actor_username, \
                    created_at, started_at, finished_at \
             FROM admin_tasks WHERE kind IN ({placeholders}) \
             ORDER BY created_at DESC, rowid DESC LIMIT 1"
        );
        let mut query = sqlx::query_as::<_, TaskRow>(sqlx::AssertSqlSafe(sql));
        for kind in kinds {
            query = query.bind(*kind);
        }
        Ok(query.fetch_optional(db).await?.map(TaskView::from))
    }
}

struct RunningGuard {
    manager: Arc<TaskManager>,
    group: &'static str,
}

impl Drop for RunningGuard {
    fn drop(&mut self) {
        if let Ok(mut running) = self.manager.running.lock() {
            running.remove(self.group);
        }
    }
}

async fn run(
    state: &AppState,
    kind: TaskKind,
    params: &Value,
    actor_user_id: Option<i64>,
) -> Result<Value> {
    let grace = params
        .get("grace_secs")
        .and_then(Value::as_i64)
        .unwrap_or(state.config.gc_grace_secs);
    let upload_ttl = params
        .get("ttl_secs")
        .and_then(Value::as_i64)
        .unwrap_or(state.config.upload_session_ttl_secs);

    match kind {
        TaskKind::GcDryRun | TaskKind::GcRun => {
            let dry_run = kind == TaskKind::GcDryRun;
            let report =
                crate::storage::gc::collect(&state.registry, &state.storage, dry_run, grace)
                    .await?;
            if !dry_run {
                for digest in &report.deleted_digests {
                    state.layer_cache.invalidate(digest);
                }
            }
            Ok(json!({
                "dry_run": dry_run,
                "grace_secs": grace,
                "marked": report.marked,
                "blobs_deleted": report.blobs_deleted,
                "manifests_deleted": report.manifests_deleted,
                "bytes_reclaimed": report.bytes_reclaimed,
            }))
        }
        TaskKind::SweepOrphans => {
            let removed =
                crate::storage::gc::sweep_orphan_files(&state.registry, &state.storage, grace)
                    .await?;
            Ok(json!({ "grace_secs": grace, "removed": removed }))
        }
        TaskKind::UploadsCleanup => {
            let uploads = Uploads::new(
                state.db.clone(),
                Arc::clone(&state.storage),
                Arc::clone(&state.registry),
            );
            let removed = uploads.cleanup_stale(upload_ttl).await?;
            Ok(json!({ "ttl_secs": upload_ttl, "removed": removed }))
        }
        TaskKind::SessionsCleanup => {
            let now = Utc::now();
            let removed = sqlx::query("DELETE FROM sessions WHERE expires_at <= ?")
                .bind(now)
                .execute(&state.db)
                .await?
                .rows_affected();
            Ok(json!({ "removed": removed }))
        }
        TaskKind::TokensCleanup => {
            let now = Utc::now();
            let email_tokens = sqlx::query(
                "DELETE FROM email_tokens WHERE used_at IS NOT NULL OR expires_at <= ?",
            )
            .bind(now)
            .execute(&state.db)
            .await?
            .rows_affected();
            let oidc_states = sqlx::query("DELETE FROM oidc_login_states WHERE expires_at <= ?")
                .bind(now)
                .execute(&state.db)
                .await?
                .rows_affected();
            let oidc_tickets = sqlx::query("DELETE FROM oidc_login_tickets WHERE expires_at <= ?")
                .bind(now)
                .execute(&state.db)
                .await?
                .rows_affected();
            let refresh_tokens =
                sqlx::query("DELETE FROM registry_refresh_tokens WHERE expires_at <= ?")
                    .bind(now)
                    .execute(&state.db)
                    .await?
                    .rows_affected();
            Ok(json!({
                "email_tokens": email_tokens,
                "oidc_login_states": oidc_states,
                "oidc_login_tickets": oidc_tickets,
                "registry_refresh_tokens": refresh_tokens,
            }))
        }
        TaskKind::CacheFlush => {
            let state = state.clone();
            tokio::task::spawn_blocking(move || {
                let before = state.layer_cache.len();
                state.layer_cache.clear();
                state.maintain();
                json!({ "layer_entries_before": before, "cleared": true })
            })
            .await
            .map_err(|err| anyhow::anyhow!("cache maintenance failed: {err}"))
        }
        TaskKind::DbOptimize => {
            sqlx::query("PRAGMA optimize").execute(&state.db).await?;
            Ok(json!({ "optimized": true }))
        }
        TaskKind::DbCheckpoint => {
            let (busy, log, checkpointed): (i64, i64, i64) =
                sqlx::query_as("PRAGMA wal_checkpoint(TRUNCATE)")
                    .fetch_one(&state.db)
                    .await?;
            Ok(json!({
                "busy": busy,
                "log_frames": log,
                "checkpointed_frames": checkpointed,
            }))
        }
        TaskKind::DbQuickCheck => {
            let rows: Vec<String> = sqlx::query_scalar("PRAGMA quick_check")
                .fetch_all(&state.db)
                .await?;
            let ok = rows.len() == 1 && rows[0].eq_ignore_ascii_case("ok");
            Ok(json!({ "ok": ok, "messages": rows }))
        }
        TaskKind::DbVacuum => {
            sqlx::query("VACUUM").execute(&state.db).await?;
            Ok(json!({ "vacuumed": true }))
        }
        TaskKind::EmailTest => {
            let to = params
                .get("to")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_string);
            let to = match to {
                Some(value) => value,
                None => {
                    let actor_id = actor_user_id
                        .ok_or_else(|| anyhow::anyhow!("no destination e-mail address"))?;
                    sqlx::query_scalar("SELECT email FROM users WHERE id = ?")
                        .bind(actor_id)
                        .fetch_one(&state.db)
                        .await?
                }
            };
            let message = crate::email::EmailMessage {
                to: to.clone(),
                subject: format!("{} test message", state.config.title),
                html: format!(
                    "<p>This is a test message from your {} administration panel.</p>",
                    state.config.title
                ),
                text: format!(
                    "This is a test message from your {} administration panel.\n",
                    state.config.title
                ),
            };
            crate::email::send(&state.config, &message).await?;
            let delivered = state.config.email_enabled
                && state
                    .config
                    .brevo_api_key
                    .as_deref()
                    .is_some_and(|key| !key.is_empty());
            Ok(json!({
                "to": to,
                "delivered": delivered,
            }))
        }
    }
}

// ---------------------------------------------------------------------------
// Storage helpers shared by the admin overview and system pages
// ---------------------------------------------------------------------------

/// Filesystem path of the SQLite database, derived from `DATABASE_URL`.
pub fn database_path(database_url: &str) -> Option<PathBuf> {
    let raw = database_url
        .strip_prefix("sqlite://")
        .or_else(|| database_url.strip_prefix("sqlite:"))
        .unwrap_or(database_url);
    let path = raw.split('?').next().unwrap_or(raw);
    if path.is_empty() || path == ":memory:" {
        return None;
    }
    Some(PathBuf::from(path))
}

/// `(database_bytes, wal_bytes)`, using zero for missing files.
pub async fn database_sizes(database_url: &str) -> (u64, u64) {
    let Some(path) = database_path(database_url) else {
        return (0, 0);
    };
    let db = tokio::fs::metadata(&path)
        .await
        .map(|meta| meta.len())
        .unwrap_or(0);
    let wal_path = PathBuf::from(format!("{}-wal", path.to_string_lossy()));
    let wal = tokio::fs::metadata(wal_path)
        .await
        .map(|meta| meta.len())
        .unwrap_or(0);
    (db, wal)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_task_kinds() {
        for name in [
            "gc_dry_run",
            "gc_run",
            "storage_sweep_orphans",
            "uploads_cleanup",
            "sessions_cleanup",
            "tokens_cleanup",
            "cache_flush",
            "db_optimize",
            "db_checkpoint",
            "db_quick_check",
            "db_vacuum",
            "email_test",
        ] {
            let kind = TaskKind::parse(name).expect("known kind");
            assert_eq!(kind.as_str(), name);
        }
        assert!(TaskKind::parse("nope").is_none());
    }

    #[test]
    fn derives_database_paths() {
        assert_eq!(
            database_path("sqlite:///app/database/lighthouse.db?mode=rwc"),
            Some(PathBuf::from("/app/database/lighthouse.db"))
        );
        assert_eq!(database_path("sqlite::memory:"), None);
    }
}
