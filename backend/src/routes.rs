use axum::extract::{Request, State};
use axum::http::Method;
use axum::middleware;
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::json;

use crate::error::ApiError;
use crate::logging;
use crate::state::{AppState, AuthContext};
use crate::{api, auth, captcha, oci, static_files};

/// Builds the complete application router.
///
/// `/v2/*` and `/api/*` are owned by their modules; the static-file router is
/// the single fallback and answers unmatched `/v2` and `/api` paths with the
/// appropriate error envelope so they never render the SPA.
///
/// Layer order: `resolve_identity` is added last, which makes it the outermost
/// layer, so identity resolution runs before the access log, the anonymous-access
/// gate and both `/v2/*` and `/api/*` see the `AuthContext` extension.
pub fn build(state: AppState) -> Router {
    let fallback = static_files::router().with_state(state.clone());
    captcha::install(&state.db, &state.config);

    Router::new()
        .route("/healthz", get(health))
        .route("/api/health", get(health))
        .merge(oci::router())
        .merge(api::router())
        .merge(auth::router())
        .fallback_service(fallback)
        .layer(middleware::from_fn_with_state(
            state.clone(),
            redirect_login_to_oidc,
        ))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            require_authentication_when_anonymous_disabled,
        ))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            logging::request_log,
        ))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            auth::middleware::resolve_identity,
        ))
        .with_state(state)
}

/// Sends `/login` straight to the only OpenID Connect provider when password
/// login is disabled, so the browser never renders the SPA sign-in page for a
/// choice that does not exist.
///
/// An `oidc_error` query is left to the SPA: the callback redirects there after
/// a failed sign-in and the page has to show the message instead of bouncing
/// back to the provider.
async fn redirect_login_to_oidc(
    State(state): State<AppState>,
    request: Request,
    next: middleware::Next,
) -> Response {
    let uri = request.uri();
    if matches!(*request.method(), Method::GET | Method::HEAD)
        && uri.path() == "/login"
        && !state.config.local_login_enabled
        && state.oidc.providers().len() == 1
        && !query_has(uri.query(), "oidc_error")
    {
        let provider = &state.oidc.providers()[0];
        return Redirect::to(&format!("/api/auth/oidc/{}/login", provider.id)).into_response();
    }
    next.run(request).await
}

/// Whether a raw query string carries `name` (value ignored).
fn query_has(query: Option<&str>, name: &str) -> bool {
    query.is_some_and(|query| {
        query
            .split('&')
            .any(|pair| pair.split('=').next() == Some(name))
    })
}

/// Rejects control-plane API calls from anonymous callers when the deployment
/// has disabled anonymous access.
///
/// The sign-in, registration and public-configuration endpoints stay reachable
/// so the browser can render and complete the login flow; everything else under
/// `/api` requires a signed-in identity. The OCI `/v2` surface is enforced by
/// [`crate::permissions`] instead, so `docker` still receives its challenge.
async fn require_authentication_when_anonymous_disabled(
    State(state): State<AppState>,
    request: Request,
    next: middleware::Next,
) -> Response {
    if state.config.anonymous_access_enabled {
        return next.run(request).await;
    }

    let path = request.uri().path();
    if !path.starts_with("/api")
        || request.method() == Method::OPTIONS
        || public_while_anonymous_access_is_disabled(path)
    {
        return next.run(request).await;
    }

    let authenticated = request
        .extensions()
        .get::<AuthContext>()
        .is_some_and(AuthContext::is_authenticated);
    if authenticated {
        return next.run(request).await;
    }

    ApiError::unauthorized("authentication required").into_response()
}

/// API paths that must remain reachable without a session when anonymous
/// access is disabled: authentication, registration, password recovery and the
/// public configuration the sign-in page reads before login.
fn public_while_anonymous_access_is_disabled(path: &str) -> bool {
    matches!(
        path,
        "/healthz"
            | "/api/health"
            | "/api/auth/config"
            | "/api/auth/oidc/providers"
            | "/api/auth/register"
            | "/api/auth/login"
            | "/api/auth/login/2fa"
            | "/api/auth/refresh"
            | "/api/auth/logout"
            | "/api/auth/verify-email"
            | "/api/auth/resend-verification"
            | "/api/auth/forgot-password"
            | "/api/auth/reset-password"
            | "/api/auth/token"
    ) || path.starts_with("/api/auth/oidc/")
        || path == "/api/auth/captcha"
        || path.starts_with("/api/auth/captcha/")
}

async fn health() -> Json<serde_json::Value> {
    Json(json!({ "status": "ok", "service": "lighthouse" }))
}
