//! Administration control plane (`/api/admin/*`).
//!
//! Every route is gated by the [`crate::auth::middleware::Admin`] extractor.
//! Unlike the user-facing API, these handlers deliberately read and mutate
//! entities by id without going through repository visibility rules: an
//! administrator sees the whole instance. Access to `/v2` is unchanged — an
//! administrator still needs a grant to push or pull someone else's image.
//!
//! All responses are `Cache-Control: no-store`.

pub mod audit;
pub mod content;
pub mod credentials;
pub mod maintenance;
pub mod overview;
pub mod shared;
pub mod system;
pub mod users;

use axum::Router;
use axum::http::{HeaderValue, header};
use tower_http::set_header::SetResponseHeaderLayer;

use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .merge(overview::router())
        .merge(system::router())
        .merge(users::router())
        .merge(content::router())
        .merge(credentials::router())
        .merge(maintenance::router())
        .merge(audit::router())
        .layer(SetResponseHeaderLayer::overriding(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-store"),
        ))
}

#[cfg(test)]
mod tests;
