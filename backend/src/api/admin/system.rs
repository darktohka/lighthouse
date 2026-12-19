//! Read-only view of the effective deployment configuration.
//!
//! Settings still come from environment variables and are frozen at boot; this
//! page exists so an administrator can verify what the running process actually
//! loaded. Secrets are reported as present/absent, never echoed.

use axum::Json;
use axum::Router;
use axum::extract::State;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use chrono::Utc;
use serde_json::json;

use crate::auth::middleware::Admin;
use crate::error::ApiResult;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new().route("/api/admin/system", get(system))
}

async fn system(State(state): State<AppState>, Admin(_ctx): Admin) -> ApiResult<Response> {
    let config = &state.config;
    let now = Utc::now();
    let (database_bytes, database_wal_bytes) =
        crate::tasks::database_sizes(&config.database_url).await;
    let database_path =
        crate::tasks::database_path(&config.database_url).map(|path| path.display().to_string());

    let providers: Vec<_> = state
        .oidc
        .providers()
        .iter()
        .map(|provider| {
            json!({
                "id": provider.id,
                "display_name": provider.display_name,
                "issuer": provider.issuer,
                "scopes": provider.scopes,
                "groups_claim": provider.groups_claim,
                "allow_signup": provider.allow_signup,
                "callback_url": provider.callback_url(&config.base_url),
                "mapping_count": provider.mappings.len(),
                "client_secret_configured": provider.client_secret.is_some(),
            })
        })
        .collect();

    Ok(Json(json!({
        "version": env!("CARGO_PKG_VERSION"),
        "started_at": state.started_at,
        "uptime_seconds": (now - state.started_at).num_seconds().max(0),
        "database": {
            "path": database_path,
            "bytes": database_bytes,
            "wal_bytes": database_wal_bytes,
        },
        "security": {
            "jwt_secret_configured": !config.jwt_secret.is_empty(),
            "brevo_key_configured": config
                .brevo_api_key
                .as_deref()
                .is_some_and(|key| !key.is_empty()),
        },
        "config": {
            "public_host": config.public_host,
            "base_url": config.base_url,
            "registration_enabled": config.registration_enabled,
            "local_login_enabled": config.local_login_enabled,
            "anonymous_access_enabled": config.anonymous_access_enabled,
            "two_factor_enabled": config.two_factor_enabled,
            "email_enabled": config.email_enabled,
            "email_sender": config.brevo_sender_email,
            "captcha_enabled": config.captcha_enabled,
            "captcha_difficulty": config.captcha_difficulty,
            "trust_proxy": config.trust_proxy,
            "trusted_proxy_cidrs": config.trusted_proxy_cidrs.iter().map(|cidr| cidr.to_string()).collect::<Vec<_>>(),
            "cookie_secure": config.cookie_secure,
            "max_blob_size": config.max_blob_size,
            "ttl": {
                "access_token_secs": config.access_token_ttl_secs,
                "refresh_token_secs": config.refresh_token_ttl_secs,
                "email_verification_secs": config.email_verification_ttl_secs,
                "password_reset_secs": config.password_reset_ttl_secs,
                "upload_session_secs": config.upload_session_ttl_secs,
                "registry_token_secs": config.registry_token_ttl_secs,
                "mfa_token_secs": config.mfa_token_ttl_secs,
                "registry_refresh_token_secs": config.registry_refresh_token_ttl_secs,
            },
            "gc_grace_secs": config.gc_grace_secs,
            "rate_limits": {
                "login_per_minute": config.rate_limit_login_per_minute,
                "register_per_hour": config.rate_limit_register_per_hour,
            },
            "caches": {
                "layer_max_bytes": config.layer_cache_max_bytes,
                "composed_bytes": config.composed_cache_bytes,
                "changes_bytes": config.changes_cache_bytes,
                "listing_bytes": config.listing_cache_bytes,
                "ttl_secs": config.layer_cache_ttl_secs,
                "layer_max_scan_bytes": config.layer_max_scan_bytes,
                "layer_max_entries": config.layer_max_entries,
            },
        },
        "oidc_providers": providers,
    }))
    .into_response())
}
