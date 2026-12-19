//! OpenID Connect sign-in (`/api/auth/oidc/*`).
//!
//! Each configured provider is driven through the standard authorization-code
//! flow: discovery (`.well-known/openid-configuration`), JWKS retrieval, PKCE,
//! state and nonce, code exchange and ID-token verification all come from the
//! [`openidconnect`] crate. What this module adds is Lighthouse-specific:
//!
//! * account provisioning/linking keyed by `(provider, subject)`,
//! * profile refresh on every login from the UserInfo response,
//! * group-claim extraction and reconciliation of `oidc_grants`,
//! * handing a normal web session to the browser through a one-time ticket.
//!
//! See `docs/OIDC.md` for the environment reference and the mapping format.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{Duration as ChronoDuration, Utc};
use openidconnect::core::{CoreAuthenticationFlow, CoreProviderMetadata};
use openidconnect::{
    AuthorizationCode, ClientId, ClientSecret, CsrfToken, EmptyAdditionalClaims, IssuerUrl, Nonce,
    OAuth2TokenResponse, PkceCodeChallenge, PkceCodeVerifier, RedirectUrl, Scope, TokenResponse,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::auth::middleware::Authenticated;
use crate::auth::{handlers as auth_handlers, tokens};
use crate::config::{Config, OidcAccess, OidcProviderConfig, OidcTarget};
use crate::error::{ApiError, ApiResult};
use crate::logging;
use crate::models::User;
use crate::state::AppState;

/// Lifetime of one authorization-code round trip.
const LOGIN_STATE_TTL: ChronoDuration = ChronoDuration::minutes(10);
/// Lifetime of the ticket that carries the refresh token to the frontend.
const LOGIN_TICKET_TTL: ChronoDuration = ChronoDuration::minutes(2);
/// How long provider discovery metadata is cached.
const METADATA_TTL: Duration = Duration::from_secs(3600);

/// Type of the `Client` produced by [`openidconnect::core::CoreProviderMetadata`]
/// discovery with both a token and a UserInfo endpoint present.
type ProviderClient = openidconnect::Client<
    EmptyAdditionalClaims,
    openidconnect::core::CoreAuthDisplay,
    openidconnect::core::CoreGenderClaim,
    openidconnect::core::CoreJweContentEncryptionAlgorithm,
    openidconnect::core::CoreJsonWebKey,
    openidconnect::core::CoreAuthPrompt,
    openidconnect::StandardErrorResponse<openidconnect::core::CoreErrorResponseType>,
    openidconnect::core::CoreTokenResponse,
    openidconnect::core::CoreTokenIntrospectionResponse,
    openidconnect::core::CoreRevocableToken,
    openidconnect::core::CoreRevocationErrorResponse,
    openidconnect::EndpointSet,
    openidconnect::EndpointNotSet,
    openidconnect::EndpointNotSet,
    openidconnect::EndpointNotSet,
    openidconnect::EndpointMaybeSet,
    openidconnect::EndpointMaybeSet,
>;

/// Shared OpenID Connect runtime: the configured providers, HTTP clients and a
/// discovery-metadata cache.
pub struct OidcManager {
    providers: Vec<OidcProviderConfig>,
    /// Client used for the UserInfo request (the crate's own client is 0.12).
    http: reqwest::Client,
    /// Client backing discovery and the token exchange.
    oidc_http: openidconnect::reqwest::Client,
    metadata: tokio::sync::RwLock<HashMap<String, (Instant, CoreProviderMetadata)>>,
}

impl OidcManager {
    pub fn new(config: &Config) -> anyhow::Result<Self> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .user_agent(concat!("lighthouse/", env!("CARGO_PKG_VERSION")))
            .build()?;
        let oidc_http = openidconnect::reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .user_agent(concat!("lighthouse/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|err| anyhow::anyhow!("failed to build the OIDC HTTP client: {err}"))?;
        Ok(Self {
            providers: config.oidc_providers.clone(),
            http,
            oidc_http,
            metadata: tokio::sync::RwLock::new(HashMap::new()),
        })
    }

    pub fn providers(&self) -> &[OidcProviderConfig] {
        &self.providers
    }

    pub fn provider(&self, id: &str) -> Option<&OidcProviderConfig> {
        self.providers.iter().find(|provider| provider.id == id)
    }

    /// Returns the discovery metadata, fetching and caching it on first use.
    async fn metadata(&self, provider: &OidcProviderConfig) -> ApiResult<CoreProviderMetadata> {
        if let Some((fetched_at, metadata)) = self.metadata.read().await.get(&provider.id)
            && fetched_at.elapsed() < METADATA_TTL
        {
            return Ok(metadata.clone());
        }

        let issuer = IssuerUrl::new(provider.issuer.clone())
            .map_err(|err| oidc_error(format!("invalid issuer for {:?}: {err}", provider.id)))?;
        let metadata = CoreProviderMetadata::discover_async(issuer, &self.oidc_http)
            .await
            .map_err(|err| {
                tracing::warn!(
                    provider = %provider.id,
                    error = %err,
                    "OpenID Connect discovery failed"
                );
                oidc_error(format!(
                    "could not reach the OpenID provider {:?}: {err}",
                    provider.id
                ))
            })?;

        self.metadata
            .write()
            .await
            .insert(provider.id.clone(), (Instant::now(), metadata.clone()));
        Ok(metadata)
    }

    /// Builds a client for one provider with the callback URI applied.
    fn client(
        &self,
        provider: &OidcProviderConfig,
        metadata: CoreProviderMetadata,
        config: &Config,
    ) -> ApiResult<ProviderClient> {
        let redirect = RedirectUrl::new(provider.callback_url(&config.base_url))
            .map_err(|err| oidc_error(format!("invalid redirect URL: {err}")))?;
        Ok(openidconnect::Client::from_provider_metadata(
            metadata,
            ClientId::new(provider.client_id.clone()),
            provider.client_secret.clone().map(ClientSecret::new),
        )
        .set_redirect_uri(redirect))
    }
}

fn oidc_error(message: impl Into<String>) -> ApiError {
    ApiError::new(StatusCode::BAD_GATEWAY, "oidc_error", message)
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/auth/config", get(public_config))
        .route("/api/auth/oidc/providers", get(public_config))
        .route("/api/auth/oidc/{provider}/login", get(begin_login))
        .route("/api/auth/oidc/{provider}/callback", get(callback))
        .route("/api/auth/oidc/complete", post(complete))
        .route("/api/auth/oidc/identities", get(identities))
}

// ---------------------------------------------------------------------------
// Public configuration
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize)]
struct ProviderView {
    id: String,
    display_name: String,
    login_url: String,
}

/// `GET /api/auth/config` — how the sign-in page should render itself.
///
/// `local_login_enabled` also folds in `REGISTRATION_ENABLED`: without password
/// sign-in there is nothing for a sign-up form to do.
async fn public_config(State(state): State<AppState>) -> Json<Value> {
    let providers: Vec<ProviderView> = state
        .oidc
        .providers()
        .iter()
        .map(|provider| ProviderView {
            id: provider.id.clone(),
            display_name: provider.display_name.clone(),
            login_url: format!("/api/auth/oidc/{}/login", provider.id),
        })
        .collect();

    Json(json!({
        "local_login_enabled": state.config.local_login_enabled,
        "registration_enabled": state.config.registration_enabled
            && state.config.local_login_enabled,
        "anonymous_access_enabled": state.config.anonymous_access_enabled,
        "two_factor_enabled": state.config.two_factor_enabled,
        "providers": providers,
    }))
}

// ---------------------------------------------------------------------------
// Begin login
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct LoginQuery {
    #[serde(default)]
    return_to: Option<String>,
}

/// `GET /api/auth/oidc/{provider}/login` — 303 to the provider's authorization
/// endpoint after storing state, nonce and the PKCE verifier.
async fn begin_login(
    State(state): State<AppState>,
    Path(provider_id): Path<String>,
    Query(query): Query<LoginQuery>,
) -> ApiResult<Response> {
    let provider = state
        .oidc
        .provider(&provider_id)
        .ok_or_else(|| ApiError::not_found("unknown OpenID provider"))?;
    let metadata = state.oidc.metadata(provider).await?;
    let client = state.oidc.client(provider, metadata, &state.config)?;

    let (pkce_challenge, pkce_verifier) = PkceCodeChallenge::new_random_sha256();
    let (auth_url, csrf, nonce) = client
        .authorize_url(CoreAuthenticationFlow::AuthorizationCode, CsrfToken::new_random, Nonce::new_random)
        .set_pkce_challenge(pkce_challenge)
        .add_scopes(
            provider
                .scopes
                .iter()
                .filter(|scope| scope.as_str() != "openid")
                .map(|scope| Scope::new(scope.clone())),
        )
        .url();

    let now = Utc::now();
    sqlx::query(
        "INSERT INTO oidc_login_states \
         (state, provider, nonce, pkce_verifier, return_to, created_at, expires_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(csrf.secret())
    .bind(&provider.id)
    .bind(nonce.secret())
    .bind(pkce_verifier.secret())
    .bind(normalize_return_to(query.return_to.as_deref()))
    .bind(now)
    .bind(now + LOGIN_STATE_TTL)
    .execute(&state.db)
    .await?;

    sqlx::query("DELETE FROM oidc_login_states WHERE expires_at <= ?")
        .bind(now)
        .execute(&state.db)
        .await?;

    Ok(Redirect::to(auth_url.as_str()).into_response())
}

/// Only same-origin, absolute paths are accepted as post-login targets.
fn normalize_return_to(raw: Option<&str>) -> Option<String> {
    let value = raw?.trim();
    if value.starts_with('/') && !value.starts_with("//") && !value.contains('\\') {
        Some(value.to_string())
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// Callback
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct CallbackQuery {
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    error: Option<String>,
    #[serde(default)]
    error_description: Option<String>,
}

#[derive(sqlx::FromRow)]
struct LoginState {
    provider: String,
    nonce: String,
    pkce_verifier: String,
    return_to: Option<String>,
    expires_at: chrono::DateTime<Utc>,
}

/// Claims Lighthouse needs from the provider, after merging UserInfo over the
/// ID token.
#[derive(Debug, Default)]
struct OidcClaims {
    subject: String,
    email: Option<String>,
    email_verified: bool,
    preferred_username: Option<String>,
    name: Option<String>,
    given_name: Option<String>,
    family_name: Option<String>,
    picture: Option<String>,
    groups: Vec<String>,
}

/// `GET /api/auth/oidc/{provider}/callback` — exchanges the code, provisions or
/// refreshes the account and redirects back into the web app with a ticket.
async fn callback(
    State(state): State<AppState>,
    Path(provider_id): Path<String>,
    Query(query): Query<CallbackQuery>,
    headers: HeaderMap,
    client_ip: logging::ClientIp,
) -> Response {
    match finish_callback(
        &state,
        &provider_id,
        query,
        &headers,
        client_ip.0.as_deref(),
    )
    .await
    {
        Ok(response) => response,
        Err(failure) => {
            tracing::warn!(
                provider = %provider_id,
                error = %failure.detail,
                "OpenID Connect sign-in failed"
            );
            redirect_to_login(&state.config, failure.code)
        }
    }
}

struct CallbackFailure {
    code: &'static str,
    detail: String,
}

impl CallbackFailure {
    fn new(code: &'static str, detail: impl Into<String>) -> Self {
        Self {
            code,
            detail: detail.into(),
        }
    }
}

async fn finish_callback(
    state: &AppState,
    provider_id: &str,
    query: CallbackQuery,
    headers: &HeaderMap,
    ip: Option<&str>,
) -> Result<Response, CallbackFailure> {
    if let Some(error) = query.error.as_deref() {
        return Err(CallbackFailure::new(
            "provider_error",
            format!(
                "provider returned {error}{}",
                query
                    .error_description
                    .as_deref()
                    .map(|description| format!(": {description}"))
                    .unwrap_or_default()
            ),
        ));
    }

    let provider = state
        .oidc
        .provider(provider_id)
        .ok_or_else(|| CallbackFailure::new("unknown_provider", "unknown provider"))?;

    let code = query
        .code
        .as_deref()
        .filter(|code| !code.is_empty())
        .ok_or_else(|| CallbackFailure::new("missing_code", "callback carried no code"))?;
    let state_token = query
        .state
        .as_deref()
        .filter(|state| !state.is_empty())
        .ok_or_else(|| CallbackFailure::new("invalid_state", "callback carried no state"))?;

    let login_state = consume_login_state(state, state_token, &provider.id)
        .await
        .map_err(|err| CallbackFailure::new("invalid_state", err.to_string()))?;

    let metadata = state
        .oidc
        .metadata(provider)
        .await
        .map_err(|err| CallbackFailure::new("discovery_failed", err.message))?;
    let client = state
        .oidc
        .client(provider, metadata.clone(), &state.config)
        .map_err(|err| CallbackFailure::new("configuration_error", err.message))?;

    let token_response = client
        .exchange_code(AuthorizationCode::new(code.to_string()))
        .map_err(|err| CallbackFailure::new("configuration_error", err.to_string()))?
        .set_pkce_verifier(PkceCodeVerifier::new(login_state.pkce_verifier.clone()))
        .request_async(&state.oidc.oidc_http)
        .await
        .map_err(|err| CallbackFailure::new("token_exchange_failed", err.to_string()))?;

    let id_token = token_response
        .id_token()
        .ok_or_else(|| CallbackFailure::new("missing_id_token", "token response had no ID token"))?;
    let id_claims = id_token
        .claims(
            &client.id_token_verifier(),
            &Nonce::new(login_state.nonce.clone()),
        )
        .map_err(|err| CallbackFailure::new("invalid_id_token", err.to_string()))?;
    let subject = id_claims.subject().as_str().to_string();

    let userinfo = fetch_userinfo(state, &metadata, token_response.access_token().secret()).await;
    if let Some(userinfo) = &userinfo
        && let Some(reported) = userinfo.get("sub").and_then(Value::as_str)
        && reported != subject
    {
        return Err(CallbackFailure::new(
            "userinfo_subject_mismatch",
            "UserInfo subject does not match the ID token",
        ));
    }

    let claims = merge_claims(provider, &subject, id_claims, userinfo.as_ref());

    let user = provision_user(state, provider, &claims)
        .await
        .map_err(|err| CallbackFailure::new("provisioning_failed", err.message))?;

    if user.disabled_at.is_some() {
        return Err(CallbackFailure::new(
            "account_disabled",
            "this account has been suspended by an administrator",
        ));
    }

    let (cookie, refresh_token) =
        auth_handlers::establish_session(state, headers, &user, ip, "oidc")
            .await
            .map_err(|err| CallbackFailure::new("session_failed", err.message))?;

    let ticket = issue_ticket(state, &user, &refresh_token)
        .await
        .map_err(|err| CallbackFailure::new("session_failed", err.message))?;

    let mut target = format!(
        "{}/oidc/callback",
        state.config.base_url.trim_end_matches('/')
    );
    let mut query_pairs = vec![("ticket", ticket.as_str())];
    if let Some(return_to) = login_state.return_to.as_deref() {
        query_pairs.push(("next", return_to));
    }
    target.push('?');
    target.push_str(
        &query_pairs
            .iter()
            .map(|(key, value)| format!("{key}={}", urlencode(value)))
            .collect::<Vec<_>>()
            .join("&"),
    );

    Ok((
        StatusCode::SEE_OTHER,
        [
            (header::LOCATION, target),
            (header::SET_COOKIE, cookie.to_str().unwrap_or_default().to_string()),
            (header::CACHE_CONTROL, "no-store".to_string()),
        ],
    )
        .into_response())
}

fn redirect_to_login(config: &Config, error: &str) -> Response {
    let location = format!(
        "{}/login?oidc_error={}",
        config.base_url.trim_end_matches('/'),
        urlencode(error)
    );
    (
        StatusCode::SEE_OTHER,
        [
            (header::LOCATION, location),
            (header::CACHE_CONTROL, "no-store".to_string()),
        ],
    )
        .into_response()
}

fn urlencode(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
}

/// Atomically claims and deletes one login-state row.
async fn consume_login_state(
    state: &AppState,
    state_token: &str,
    provider_id: &str,
) -> ApiResult<LoginState> {
    let now = Utc::now();
    let mut tx = state.db.begin().await?;
    let row = sqlx::query_as::<_, LoginState>(
        "SELECT provider, nonce, pkce_verifier, return_to, expires_at \
         FROM oidc_login_states WHERE state = ? LIMIT 1",
    )
    .bind(state_token)
    .fetch_optional(&mut *tx)
    .await?;

    let Some(row) = row else {
        tx.rollback().await.ok();
        return Err(ApiError::bad_request("unknown or already used login state"));
    };
    sqlx::query("DELETE FROM oidc_login_states WHERE state = ?")
        .bind(state_token)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    if row.expires_at <= now {
        return Err(ApiError::bad_request("login state expired"));
    }
    if row.provider != provider_id {
        return Err(ApiError::bad_request("login state belongs to another provider"));
    }
    Ok(row)
}

/// Fetches the UserInfo document; a provider without the endpoint simply yields
/// `None` and only ID-token claims are used.
async fn fetch_userinfo(
    state: &AppState,
    metadata: &CoreProviderMetadata,
    access_token: &str,
) -> Option<Value> {
    let url = metadata.userinfo_endpoint()?.as_str().to_string();
    match state
        .oidc
        .http
        .get(url)
        .bearer_auth(access_token)
        .header(header::ACCEPT, "application/json")
        .send()
        .await
    {
        Ok(response) if response.status().is_success() => response.json::<Value>().await.ok(),
        Ok(response) => {
            tracing::warn!(
                status = %response.status(),
                "OpenID Connect UserInfo request failed"
            );
            None
        }
        Err(err) => {
            tracing::warn!(error = %err, "OpenID Connect UserInfo request failed");
            None
        }
    }
}

/// Merges ID-token claims and UserInfo, with UserInfo taking precedence.
fn merge_claims(
    provider: &OidcProviderConfig,
    subject: &str,
    id_claims: &openidconnect::core::CoreIdTokenClaims,
    userinfo: Option<&Value>,
) -> OidcClaims {
    let mut claims = OidcClaims {
        subject: subject.to_string(),
        ..OidcClaims::default()
    };

    if let Some(email) = id_claims.email() {
        claims.email = Some(email.as_str().to_string());
    }
    if let Some(verified) = id_claims.email_verified() {
        claims.email_verified = verified;
    }

    if let Some(userinfo) = userinfo {
        if let Some(email) = userinfo.get("email").and_then(Value::as_str) {
            claims.email = Some(email.to_string());
        }
        if let Some(verified) = userinfo.get("email_verified").and_then(bool_claim) {
            claims.email_verified = verified;
        }
        claims.preferred_username = string_claim(userinfo, "preferred_username");
        claims.name = string_claim(userinfo, "name");
        claims.given_name = string_claim(userinfo, "given_name");
        claims.family_name = string_claim(userinfo, "family_name");
        claims.picture = string_claim(userinfo, "picture");
        if let Some(value) = claim_path(userinfo, &provider.groups_claim) {
            claims.groups = string_list(value);
        }
    }

    if claims.first_name().is_none() {
        // Fall back to splitting the display name when the provider only sends
        // `name` (common with GitHub-style providers).
        if let Some(name) = claims.name.clone() {
            let mut parts = name.splitn(2, ' ');
            claims.given_name = parts.next().map(str::to_string);
            claims.family_name = parts.next().map(str::to_string);
        }
    }

    claims
}

impl OidcClaims {
    fn first_name(&self) -> Option<&str> {
        self.given_name
            .as_deref()
            .filter(|value| !value.trim().is_empty())
    }

    fn last_name(&self) -> Option<&str> {
        self.family_name
            .as_deref()
            .filter(|value| !value.trim().is_empty())
    }
}

fn string_claim(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn bool_claim(value: &Value) -> Option<bool> {
    value
        .as_bool()
        .or_else(|| value.as_str().and_then(|raw| raw.parse().ok()))
}

/// Resolves a possibly dotted claim path, e.g. `realm_access.roles`.
fn claim_path<'a>(root: &'a Value, path: &str) -> Option<&'a Value> {
    let mut current = root;
    for segment in path.split('.') {
        current = current.get(segment)?;
    }
    Some(current)
}

/// Normalizes a group claim: an array of strings, or a single string with
/// comma/space-separated values.
fn string_list(value: &Value) -> Vec<String> {
    match value {
        Value::Array(items) => items
            .iter()
            .filter_map(Value::as_str)
            .map(str::trim)
            .filter(|item| !item.is_empty())
            .map(str::to_string)
            .collect(),
        Value::String(raw) => raw
            .split([',', ' '])
            .map(str::trim)
            .filter(|item| !item.is_empty())
            .map(str::to_string)
            .collect(),
        _ => Vec::new(),
    }
}

// ---------------------------------------------------------------------------
// Provisioning
// ---------------------------------------------------------------------------

#[derive(sqlx::FromRow)]
struct IdentityRow {
    user_id: i64,
}

#[derive(sqlx::FromRow)]
struct UserIdRow {
    id: i64,
}

async fn provision_user(
    state: &AppState,
    provider: &OidcProviderConfig,
    claims: &OidcClaims,
) -> ApiResult<User> {
    let now = Utc::now();
    let identity = sqlx::query_as::<_, IdentityRow>(
        "SELECT user_id FROM oidc_identities WHERE provider = ? AND subject = ? LIMIT 1",
    )
    .bind(&provider.id)
    .bind(&claims.subject)
    .fetch_optional(&state.db)
    .await?;

    let user = match identity {
        Some(identity) => {
            let user = load_user(&state.db, identity.user_id).await?;
            update_user_profile(state, &user, claims).await?
        }
        None => {
            if !provider.allow_signup {
                return Err(ApiError::forbidden(
                    "no Lighthouse account is linked to this identity and sign-up is disabled",
                ));
            }
            let linked = link_by_email(state, provider, claims).await?;
            match linked {
                Some(user) => update_user_profile(state, &user, claims).await?,
                None => create_user(state, provider, claims, now).await?,
            }
        }
    };

    upsert_identity(state, provider, &user, claims, now).await?;
    reconcile_grants(state, provider, &user, &claims.groups, now).await?;
    Ok(user)
}

/// Links an existing, unlinked account when the provider vouches for the
/// e-mail address. Unverified e-mail claims never link.
async fn link_by_email(
    state: &AppState,
    provider: &OidcProviderConfig,
    claims: &OidcClaims,
) -> ApiResult<Option<User>> {
    if !claims.email_verified {
        return Ok(None);
    }
    let Some(email) = claims.email.as_deref() else {
        return Ok(None);
    };
    let Some(user) = sqlx::query_as::<_, User>(
        "SELECT * FROM users WHERE email = ? COLLATE NOCASE LIMIT 1",
    )
    .bind(email)
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(None);
    };

    let existing = sqlx::query_as::<_, IdentityRow>(
        "SELECT user_id FROM oidc_identities WHERE user_id = ? AND provider = ? LIMIT 1",
    )
    .bind(user.id)
    .bind(&provider.id)
    .fetch_optional(&state.db)
    .await?;
    if existing.is_some() {
        return Err(ApiError::conflict(
            "that account is already linked to a different identity of this provider",
        ));
    }
    Ok(Some(user))
}

async fn create_user(
    state: &AppState,
    provider: &OidcProviderConfig,
    claims: &OidcClaims,
    now: chrono::DateTime<Utc>,
) -> ApiResult<User> {
    let suggested_username = claims
        .preferred_username
        .clone()
        .or_else(|| claims.email.as_deref().and_then(|email| email.split('@').next()).map(str::to_string))
        .or_else(|| claims.name.clone())
        .unwrap_or_else(|| format!("{}-{}", provider.id, claims.subject));
    let username = unique_username(&state.db, &suggested_username).await?;
    let email = unique_email(&state.db, provider, claims).await?;

    // An OIDC-provisioned account has no password; this sentinel can never
    // verify because it is not a PHC string.
    let password_hash = format!("!oidc-{}", hex::encode(random_bytes::<24>()));

    let mut tx = state.db.begin().await?;
    sqlx::query(
        "INSERT INTO users \
         (username, email, first_name, last_name, password_hash, email_verified, is_admin, \
          avatar_url, theme, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, 1, 0, ?, 'light', ?, ?)",
    )
    .bind(&username)
    .bind(&email)
    .bind(claims.first_name())
    .bind(claims.last_name())
    .bind(&password_hash)
    .bind(claims.picture.as_deref())
    .bind(now)
    .bind(now)
    .execute(&mut *tx)
    .await?;

    let user_id: i64 = sqlx::query_scalar("SELECT last_insert_rowid()")
        .fetch_one(&mut *tx)
        .await?;

    sqlx::query(
        "INSERT INTO namespaces (name, kind, owner_user_id, description, is_public, created_at, updated_at) \
         VALUES (?, 'user', ?, NULL, 1, ?, ?)",
    )
    .bind(&username)
    .bind(user_id)
    .bind(now)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    tracing::info!(
        user = %username,
        provider = %provider.id,
        "provisioned account from OpenID Connect"
    );
    load_user(&state.db, user_id).await
}

async fn update_user_profile(
    state: &AppState,
    user: &User,
    claims: &OidcClaims,
) -> ApiResult<User> {
    let now = Utc::now();
    let mut email = user.email.clone();
    if let Some(candidate) = claims.email.as_deref() {
        let normalized = candidate.trim().to_ascii_lowercase();
        if normalized != user.email.to_ascii_lowercase()
            && claims.email_verified
            && !email_taken_by_other(state, &normalized, user.id).await?
        {
            email = normalized;
        }
    }

    sqlx::query(
        "UPDATE users SET email = ?, first_name = COALESCE(?, first_name), \
         last_name = COALESCE(?, last_name), avatar_url = COALESCE(?, avatar_url), \
         email_verified = 1, updated_at = ? WHERE id = ?",
    )
    .bind(&email)
    .bind(claims.first_name())
    .bind(claims.last_name())
    .bind(claims.picture.as_deref())
    .bind(now)
    .bind(user.id)
    .execute(&state.db)
    .await?;

    load_user(&state.db, user.id).await
}

async fn upsert_identity(
    state: &AppState,
    provider: &OidcProviderConfig,
    user: &User,
    claims: &OidcClaims,
    now: chrono::DateTime<Utc>,
) -> ApiResult<()> {
    let groups = serde_json::to_string(&claims.groups).unwrap_or_else(|_| "[]".to_string());
    sqlx::query(
        "INSERT INTO oidc_identities \
         (user_id, provider, subject, email, preferred_username, groups, last_login_at, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) \
         ON CONFLICT (provider, subject) DO UPDATE SET \
           user_id = excluded.user_id, email = excluded.email, \
           preferred_username = excluded.preferred_username, groups = excluded.groups, \
           last_login_at = excluded.last_login_at, updated_at = excluded.updated_at",
    )
    .bind(user.id)
    .bind(&provider.id)
    .bind(&claims.subject)
    .bind(claims.email.as_deref())
    .bind(claims.preferred_username.as_deref())
    .bind(&groups)
    .bind(now)
    .bind(now)
    .bind(now)
    .execute(&state.db)
    .await?;
    Ok(())
}

/// Rewrites the user's OIDC grants from the configured mappings. Runs after
/// every successful login so removed groups lose access immediately.
async fn reconcile_grants(
    state: &AppState,
    provider: &OidcProviderConfig,
    user: &User,
    groups: &[String],
    now: chrono::DateTime<Utc>,
) -> ApiResult<()> {
    let grants = mapping_grants(provider, groups);
    let mut tx = state.db.begin().await?;
    sqlx::query("DELETE FROM oidc_grants WHERE user_id = ? AND provider = ?")
        .bind(user.id)
        .bind(&provider.id)
        .execute(&mut *tx)
        .await?;

    for grant in &grants {
        sqlx::query(
            "INSERT INTO oidc_grants \
             (user_id, provider, group_name, namespace_name, repository_name, access, created_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(user.id)
        .bind(&provider.id)
        .bind(&grant.group)
        .bind(grant.namespace.as_deref())
        .bind(grant.repository.as_deref())
        .bind(grant.access.as_str())
        .bind(now)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct GrantSpec {
    group: String,
    namespace: Option<String>,
    repository: Option<String>,
    access: OidcAccess,
}

/// Expands the group mappings for the groups a user currently holds.
fn mapping_grants(provider: &OidcProviderConfig, groups: &[String]) -> Vec<GrantSpec> {
    let mut grants: Vec<GrantSpec> = Vec::new();
    for mapping in &provider.mappings {
        if !groups.iter().any(|group| group == &mapping.group) {
            continue;
        }
        let mut push = |target: &OidcTarget, repository: bool| {
            let access = target.access(mapping.access);
            let name = target.name().trim();
            if name.is_empty() {
                return;
            }
            let spec = GrantSpec {
                group: mapping.group.clone(),
                namespace: (!repository).then(|| name.to_string()),
                repository: repository.then(|| name.to_string()),
                access,
            };
            if !grants.contains(&spec) {
                grants.push(spec);
            }
        };
        for target in &mapping.namespaces {
            push(target, false);
        }
        for target in &mapping.repositories {
            push(target, true);
        }
    }
    grants
}

// ---------------------------------------------------------------------------
// One-time login ticket
// ---------------------------------------------------------------------------

async fn issue_ticket(state: &AppState, user: &User, refresh_token: &str) -> ApiResult<String> {
    let ticket = tokens::generate_email_token();
    let now = Utc::now();
    sqlx::query(
        "INSERT INTO oidc_login_tickets (ticket, user_id, refresh_token, created_at, expires_at, used_at) \
         VALUES (?, ?, ?, ?, ?, NULL)",
    )
    .bind(&ticket)
    .bind(user.id)
    .bind(refresh_token)
    .bind(now)
    .bind(now + LOGIN_TICKET_TTL)
    .execute(&state.db)
    .await?;

    sqlx::query("DELETE FROM oidc_login_tickets WHERE expires_at <= ?")
        .bind(now)
        .execute(&state.db)
        .await?;
    Ok(ticket)
}

#[derive(Debug, Deserialize)]
struct CompleteRequest {
    ticket: String,
}

/// `POST /api/auth/oidc/complete` — trades the callback ticket for the refresh
/// token, mirroring the password-login response body.
type TicketRow = (i64, String, Option<chrono::DateTime<Utc>>, chrono::DateTime<Utc>);

async fn complete(
    State(state): State<AppState>,
    Json(request): Json<CompleteRequest>,
) -> ApiResult<Response> {
    let now = Utc::now();
    let mut tx = state.db.begin().await?;
    let row: Option<TicketRow> = sqlx::query_as(
            "SELECT user_id, refresh_token, used_at, expires_at \
             FROM oidc_login_tickets WHERE ticket = ? LIMIT 1",
        )
        .bind(&request.ticket)
        .fetch_optional(&mut *tx)
        .await?;

    let Some((user_id, refresh_token, used_at, expires_at)) = row else {
        tx.rollback().await.ok();
        return Err(ApiError::bad_request("ticket is invalid or expired"));
    };
    if used_at.is_some() || expires_at <= now {
        tx.rollback().await.ok();
        return Err(ApiError::bad_request("ticket is invalid or expired"));
    }

    let claimed = sqlx::query("UPDATE oidc_login_tickets SET used_at = ? WHERE ticket = ? AND used_at IS NULL")
        .bind(now)
        .bind(&request.ticket)
        .execute(&mut *tx)
        .await?;
    if claimed.rows_affected() == 0 {
        tx.rollback().await.ok();
        return Err(ApiError::bad_request("ticket is invalid or expired"));
    }
    tx.commit().await?;

    let user = load_user(&state.db, user_id).await?;
    Ok(Json(json!({
        "user": auth_handlers::UserView::from(&user),
        "refresh_token": refresh_token,
    }))
    .into_response())
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async fn load_user(db: &crate::db::Db, user_id: i64) -> ApiResult<User> {
    sqlx::query_as::<_, User>("SELECT * FROM users WHERE id = ? LIMIT 1")
        .bind(user_id)
        .fetch_optional(db)
        .await?
        .ok_or_else(|| ApiError::not_found("user not found"))
}

async fn email_taken_by_other(
    state: &AppState,
    email: &str,
    user_id: i64,
) -> ApiResult<bool> {
    let taken: Option<i64> = sqlx::query_scalar(
        "SELECT id FROM users WHERE email = ? COLLATE NOCASE AND id <> ? LIMIT 1",
    )
    .bind(email)
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?;
    Ok(taken.is_some())
}

async fn username_taken(db: &crate::db::Db, username: &str) -> ApiResult<bool> {
    let user: Option<i64> =
        sqlx::query_scalar("SELECT id FROM users WHERE username = ? COLLATE NOCASE LIMIT 1")
            .bind(username)
            .fetch_optional(db)
            .await?;
    if user.is_some() {
        return Ok(true);
    }
    let namespace: Option<i64> =
        sqlx::query_scalar("SELECT id FROM namespaces WHERE name = ? COLLATE NOCASE LIMIT 1")
            .bind(username)
            .fetch_optional(db)
            .await?;
    Ok(namespace.is_some())
}

/// Turns an arbitrary claim value into a valid, lowercase namespace name.
fn sanitize_username(raw: &str) -> String {
    let mut out = String::new();
    for character in raw.trim().chars() {
        let lowered = character.to_ascii_lowercase();
        if lowered.is_ascii_lowercase() || lowered.is_ascii_digit() || matches!(lowered, '-' | '_' | '.') {
            out.push(lowered);
        } else {
            out.push('-');
        }
    }

    let mut candidate: String = out.chars().take(39).collect();
    candidate = candidate
        .trim_matches(|character: char| !character.is_ascii_alphanumeric())
        .to_string();
    if candidate.len() < 2 {
        candidate = if candidate.is_empty() {
            "user".to_string()
        } else {
            format!("u-{candidate}")
        };
    }
    if !is_valid_username(&candidate) {
        let stripped: String = candidate
            .trim_start_matches(|character: char| !character.is_ascii_alphanumeric())
            .chars()
            .take(37)
            .collect();
        candidate = format!("u-{stripped}");
        candidate = candidate
            .trim_end_matches(|character: char| !character.is_ascii_alphanumeric())
            .to_string();
    }
    if !is_valid_username(&candidate) {
        candidate = "user".to_string();
    }
    candidate
}

fn is_valid_username(candidate: &str) -> bool {
    (2..=39).contains(&candidate.len())
        && crate::oci::reference::parse_name_and_namespace(candidate)
            .is_some_and(|(_, name)| name == candidate)
}

async fn unique_username(
    db: &crate::db::Db,
    suggested: &str,
) -> ApiResult<String> {
    let base = sanitize_username(suggested);
    for attempt in 1..=100 {
        let candidate = if attempt == 1 {
            base.clone()
        } else {
            let suffix = format!("-{attempt}");
            let keep = 39usize.saturating_sub(suffix.len());
            format!("{}{suffix}", base.chars().take(keep).collect::<String>())
        };
        if !username_taken(db, &candidate).await? {
            return Ok(candidate);
        }
    }
    Err(ApiError::internal(
        "could not derive an available username from the provider claims",
    ))
}

async fn unique_email(
    db: &crate::db::Db,
    provider: &OidcProviderConfig,
    claims: &OidcClaims,
) -> ApiResult<String> {
    let candidate = claims
        .email
        .as_deref()
        .map(|email| email.trim().to_ascii_lowercase())
        .filter(|email| is_plausible_email(email))
        .unwrap_or_else(|| {
            format!(
                "{}-{}@oidc.local",
                provider.id,
                sanitize_username(&claims.subject)
            )
        });

    for attempt in 0..100 {
        let email = if attempt == 0 {
            candidate.clone()
        } else if let Some((local, domain)) = candidate.rsplit_once('@') {
            format!("{local}+{attempt}@{domain}")
        } else {
            format!("{candidate}+{attempt}@oidc.local")
        };
        let taken: Option<i64> =
            sqlx::query_scalar("SELECT id FROM users WHERE email = ? COLLATE NOCASE LIMIT 1")
                .bind(&email)
                .fetch_optional(db)
                .await?;
        if taken.is_none() {
            return Ok(email);
        }
    }
    Err(ApiError::internal(
        "could not derive an available e-mail address from the provider claims",
    ))
}

fn is_plausible_email(email: &str) -> bool {
    let Some((local, domain)) = email.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && !domain.is_empty()
        && domain.contains('.')
        && email.len() <= 254
        && !email.contains(char::is_whitespace)
        && !domain.starts_with('.')
        && !domain.ends_with('.')
}

fn random_bytes<const N: usize>() -> [u8; N] {
    let mut bytes = [0u8; N];
    rand::fill(&mut bytes);
    bytes
}

// ---------------------------------------------------------------------------
// Authenticated helper used by the profile UI
// ---------------------------------------------------------------------------

/// `GET /api/auth/oidc/identities` — the providers linked to the caller.
pub async fn identities(
    State(state): State<AppState>,
    Authenticated(ctx): Authenticated,
) -> ApiResult<Response> {
    let user_id = ctx
        .user_id
        .ok_or_else(|| ApiError::unauthorized("user session required"))?;
    let rows: Vec<(String, Option<String>, Option<chrono::DateTime<Utc>>)> = sqlx::query_as(
        "SELECT provider, email, last_login_at FROM oidc_identities \
         WHERE user_id = ? ORDER BY provider",
    )
    .bind(user_id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(json!({
        "identities": rows
            .into_iter()
            .map(|(provider, email, last_login_at)| json!({
                "provider": provider,
                "email": email,
                "last_login_at": last_login_at,
            }))
            .collect::<Vec<_>>(),
    }))
    .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{OidcGroupMapping, OidcTarget};
    use crate::db::Db;
    use crate::models::User;

    fn provider(mappings: Vec<OidcGroupMapping>) -> OidcProviderConfig {
        OidcProviderConfig {
            id: "test".to_string(),
            display_name: "Test".to_string(),
            issuer: "https://issuer.example".to_string(),
            client_id: "client".to_string(),
            client_secret: Some("secret".to_string()),
            scopes: vec!["openid".to_string(), "profile".to_string()],
            groups_claim: "groups".to_string(),
            allow_signup: true,
            mappings,
        }
    }

    fn mapping(group: &str, access: OidcAccess, namespaces: &[&str], repositories: &[&str]) -> OidcGroupMapping {
        OidcGroupMapping {
            group: group.to_string(),
            access,
            namespaces: namespaces
                .iter()
                .map(|name| OidcTarget::Name(name.to_string()))
                .collect(),
            repositories: repositories
                .iter()
                .map(|name| OidcTarget::Name(name.to_string()))
                .collect(),
        }
    }

    #[test]
    fn mapping_grants_only_expand_groups_the_user_holds() {
        let provider = provider(vec![
            mapping("admins", OidcAccess::Manage, &["platform"], &[]),
            mapping("devs", OidcAccess::Push, &[], &["platform/app"]),
        ]);
        let grants = mapping_grants(&provider, &["devs".to_string()]);
        assert_eq!(
            grants,
            vec![GrantSpec {
                group: "devs".to_string(),
                namespace: None,
                repository: Some("platform/app".to_string()),
                access: OidcAccess::Push,
            }]
        );

        let grants = mapping_grants(
            &provider,
            &["admins".to_string(), "devs".to_string(), "other".to_string()],
        );
        assert_eq!(grants.len(), 2);
        assert!(grants.iter().any(|grant| grant.namespace.as_deref() == Some("platform")));
        assert!(grants.iter().any(|grant| grant.repository.as_deref() == Some("platform/app")));
    }

    #[test]
    fn per_target_access_overrides_the_mapping_default() {
        let provider = provider(vec![OidcGroupMapping {
            group: "team".to_string(),
            access: OidcAccess::Pull,
            namespaces: vec![
                OidcTarget::Name("readonly".to_string()),
                OidcTarget::Detailed {
                    name: "writable".to_string(),
                    access: Some(OidcAccess::Manage),
                },
            ],
            repositories: vec![],
        }]);
        let grants = mapping_grants(&provider, &["team".to_string()]);
        let readonly = grants
            .iter()
            .find(|grant| grant.namespace.as_deref() == Some("readonly"))
            .expect("readonly");
        let writable = grants
            .iter()
            .find(|grant| grant.namespace.as_deref() == Some("writable"))
            .expect("writable");
        assert_eq!(readonly.access, OidcAccess::Pull);
        assert_eq!(writable.access, OidcAccess::Manage);
    }

    #[test]
    fn access_levels_map_to_permissions() {
        assert!(OidcAccess::Pull.can_pull());
        assert!(!OidcAccess::Pull.can_push());
        assert!(OidcAccess::Push.can_push());
        assert!(!OidcAccess::Push.can_manage());
        assert!(OidcAccess::Manage.can_push());
        assert!(OidcAccess::Manage.can_manage());
    }

    #[test]
    fn usernames_are_sanitized_and_reserved_names_are_prefixed() {
        assert_eq!(sanitize_username("  Alice Smith "), "alice-smith");
        assert_eq!(sanitize_username("--Weird!!Name--"), "weird--name");
        assert_eq!(sanitize_username("a"), "u-a");
        assert_eq!(sanitize_username("api"), "u-api");
        assert!(sanitize_username(&"x".repeat(80)).len() <= 39);
    }

    #[test]
    fn dotted_group_claims_are_resolved() {
        let value = json!({
            "realm_access": {"roles": ["admin", "dev"]},
            "groups": "a, b c",
        });
        assert_eq!(
            string_list(claim_path(&value, "realm_access.roles").expect("roles")),
            vec!["admin", "dev"]
        );
        assert_eq!(
            string_list(claim_path(&value, "groups").expect("groups")),
            vec!["a", "b", "c"]
        );
        assert!(claim_path(&value, "missing.path").is_none());
    }

    #[test]
    fn return_to_accepts_only_local_paths() {
        assert_eq!(normalize_return_to(Some("/dashboard")), Some("/dashboard".to_string()));
        assert_eq!(normalize_return_to(Some("//evil.example")), None);
        assert_eq!(normalize_return_to(Some("https://evil.example")), None);
        assert_eq!(normalize_return_to(Some("/ok\\bad")), None);
        assert_eq!(normalize_return_to(None), None);
    }

    async fn seed_user(db: &Db, username: &str, email: &str) -> User {
        let now = Utc::now();
        sqlx::query(
            "INSERT INTO users (username, email, password_hash, email_verified, is_admin, theme, created_at, updated_at) \
             VALUES (?, ?, '!x', 1, 0, 'light', ?, ?)",
        )
        .bind(username)
        .bind(email)
        .bind(now)
        .bind(now)
        .execute(db)
        .await
        .expect("user");
        sqlx::query_as::<_, User>("SELECT * FROM users WHERE username = ?")
            .bind(username)
            .fetch_one(db)
            .await
            .expect("load user")
    }

    #[tokio::test]
    async fn unique_username_avoids_users_and_namespaces() {
        let (_dir, state) = crate::auth::test_support::test_state().await;
        seed_user(&state.db, "alice", "alice@example.com").await;
        crate::auth::test_support::create_namespace(&state, "team", None, true).await;

        assert_eq!(unique_username(&state.db, "alice").await.expect("name"), "alice-2");
        assert_eq!(unique_username(&state.db, "team").await.expect("name"), "team-2");
        assert_eq!(unique_username(&state.db, "bob").await.expect("name"), "bob");
    }

    #[tokio::test]
    async fn unique_email_avoids_collisions() {
        let (_dir, state) = crate::auth::test_support::test_state().await;
        seed_user(&state.db, "alice", "alice@example.com").await;
        let claims = OidcClaims {
            subject: "sub".to_string(),
            email: Some("Alice@Example.com".to_string()),
            ..OidcClaims::default()
        };
        let email = unique_email(&state.db, &provider(vec![]), &claims)
            .await
            .expect("email");
        assert_eq!(email, "alice+1@example.com");
    }

    // -----------------------------------------------------------------------
    // End-to-end flow against a local mock OpenID provider
    // -----------------------------------------------------------------------

    use std::sync::{Arc, Mutex};

    use axum::body::Body;
    use axum::extract::Form;
    use axum::http::{Method, Request};
    use axum::routing::post;
    use base64::Engine as _;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use openidconnect::core::{CoreJwsSigningAlgorithm, CoreRsaPrivateSigningKey};
    use openidconnect::{JsonWebKeyId, PrivateSigningKey};
    use tower::ServiceExt;

    /// Throwaway 2048-bit RSA key used only by the mock provider.
    const TEST_RSA_KEY: &str = "-----BEGIN RSA PRIVATE KEY-----
MIIEowIBAAKCAQEAlLTpPf8JDL0gvykVKihWlYJT0zHom8mDFqvDwaoh70EjBbew
zAtocB8J/zenckQXzDqocG5UI0imVFa5k5Ss9fpkdG+VBSqJLnpvhE/mI859Olkm
qd7ZLa51BWNGvbDJ4tkJEKMHLSN8Xxz4/H+P+BZW5doaEPcj8MGaJNet6d2RCB7r
FJq9G5SR1a9J8iYygN9Q2HvGpXPMS4DwJPhKoHP2CuxQJ+ivtRK0rWdyIguWSO5T
LrCo/V1a1r/IJDMn1MpDdcESoIpNv1Ad+0wO9EfAUqca8CT7LuUurlhzlaCwvz2S
6rLazdK5G1bYlHB3kyMZ3nn39SaDmjZYXrCfswIDAQABAoIBACgFgHiE+QSKqhOI
lP+hl5vpVXITjozO8Q7a73ZhuXxQxYI2a8iekV8Lm38qlVA1b0oxxz9rEg3k8Y7l
QFCtxNb2qq6DkVGwnvb5UKYFcuTUH/PiJnu1VDHtL+VhUJqgx9TboIrvtXC6ijB2
9bPPCQo1yPFXf4htWyjikf+0ZEP6So3p0Bp0sVThFry+wA6bTEJCL6mwgWOMW16y
QY9Ss3tlnoqoBDYG2Ejhdyi5tWF4xECWCdvMxYCNfKN7QXrAjbRo21Kzp8pVYJ9m
m3paXxDKuRF7GgRVFaXOvIJvW0LRs1cWGrBO/aCRtTv5WVga1pM1OAXmjGGCIP1r
f6Z59iECgYEAyAmL91R/Fb9KJwqo4UU6Ls9Ck3q4WY+TAdD8MnGsNycr5lGRE5CN
pT5g2cgs1TI+KAtilWgAbcj0NbP8yo4HiNLIG06Kxy3A9yeiH9fh2/AR1ZUYbzj9
ua6sMuCAr0REdpvH4Nt0pYuZ1a8D5ab403Ojar9X1KRvrQpILITN+nkCgYEAvk8f
PtBD49UhDrfJaK9PxZvdGLDeaB7wR1e/hPw9yFF3wXW91UAF+87xt3L9gc6ma7IA
v2dwB+vxIANEgCfN+CspjVKuo32+ANxfI6hspWZbr0mlJVoaE8wnpi7MkP5L6TJF
r6Tqz5REAlBVE/DNjggpvhzrPdE2/ZUtaIU+oIsCgYAPnx89G24pRp0F24FAxmU6
zpjGZ6kJ5Xp3g9iOH+5xCDAXdns76egF5Y8ussE9jQTpn6n9PPf7mtvnbbzqHJle
CAf0ifewglQ1ePTiQ7uxr1fVNCWKWgsGeyubdYjXJx+pm5TKbJj5bKOA2oAVaSq5
aKh0Z6j2RDksbEciouRrEQKBgEUBBXBOLb+noOPoSfRWVNNvD30LbKlORotnyr7a
g0BmIckY+ysemszSHZ0J6deuaXN1SIYeaGXG7FhSNv1M8YcBh4CBsWcAietf/HM+
d56FfcsSJfpkMD5rcRj1sSEFw9qbat8kKiv4M6yvGhov3yiX1yLi830npgvOkndq
kOm/AoGBAIVJNa9JSPPyfBfyr9BNgLKBTNzj6HteX5D/bC8BI6kJDmxlHPP6ohIi
buJ1deEkvmZY5jQ6KSJ4/Uyz6BcPM1c5WgPmWuqFTfIu5CV+UdDF3Nr7RQQVOKYZ
7/sC0nA+GcLsQ70kC7/ilVFCT/5TCP8GEL1qkY+Y7eSls9iHDljq
-----END RSA PRIVATE KEY-----";

    #[derive(Clone)]
    struct MockUser {
        subject: String,
        email: String,
        email_verified: bool,
        preferred_username: String,
        name: String,
        given_name: String,
        family_name: String,
        groups: Vec<String>,
    }

    impl Default for MockUser {
        fn default() -> Self {
            Self {
                subject: "subject-1".to_string(),
                email: "alice@example.com".to_string(),
                email_verified: true,
                preferred_username: "Alice Smith".to_string(),
                name: "Alice Smith".to_string(),
                given_name: "Alice".to_string(),
                family_name: "Smith".to_string(),
                groups: vec!["admins".to_string()],
            }
        }
    }

    #[derive(Clone)]
    struct MockProvider {
        issuer: String,
        client_id: String,
        user: Arc<Mutex<MockUser>>,
        key: Arc<CoreRsaPrivateSigningKey>,
    }

    async fn mock_discovery(State(state): State<MockProvider>) -> Json<Value> {
        Json(json!({
            "issuer": state.issuer,
            "authorization_endpoint": format!("{}/authorize", state.issuer),
            "token_endpoint": format!("{}/token", state.issuer),
            "userinfo_endpoint": format!("{}/userinfo", state.issuer),
            "jwks_uri": format!("{}/jwks", state.issuer),
            "response_types_supported": ["code"],
            "subject_types_supported": ["public"],
            "id_token_signing_alg_values_supported": ["RS256"],
            "scopes_supported": ["openid", "profile", "email"],
        }))
    }

    async fn mock_jwks(State(state): State<MockProvider>) -> Json<Value> {
        Json(json!({ "keys": [state.key.as_verification_key()] }))
    }

    fn base64url(bytes: &[u8]) -> String {
        URL_SAFE_NO_PAD.encode(bytes)
    }

    /// Signs an ID token; the authorization code doubles as the nonce so the
    /// mock is stateless.
    async fn mock_token(
        State(state): State<MockProvider>,
        Form(form): Form<HashMap<String, String>>,
    ) -> Json<Value> {
        let nonce = form.get("code").cloned().expect("code");
        let user = state.user.lock().expect("lock").clone();
        let now = Utc::now().timestamp();
        let header = json!({"alg": "RS256", "typ": "JWT", "kid": "test-key"});
        let claims = json!({
            "iss": state.issuer,
            "aud": state.client_id,
            "sub": user.subject,
            "exp": now + 300,
            "iat": now,
            "nonce": nonce,
            "email": user.email,
            "email_verified": user.email_verified,
            "preferred_username": user.preferred_username,
            "name": user.name,
            "given_name": user.given_name,
            "family_name": user.family_name,
        });
        let signing_input = format!(
            "{}.{}",
            base64url(&serde_json::to_vec(&header).expect("header")),
            base64url(&serde_json::to_vec(&claims).expect("claims"))
        );
        let signature = state
            .key
            .sign(
                &CoreJwsSigningAlgorithm::RsaSsaPkcs1V15Sha256,
                signing_input.as_bytes(),
            )
            .expect("sign");
        let id_token = format!("{signing_input}.{}", base64url(&signature));

        Json(json!({
            "access_token": "mock-access-token",
            "token_type": "Bearer",
            "expires_in": 3600,
            "id_token": id_token,
        }))
    }

    async fn mock_userinfo(State(state): State<MockProvider>) -> Json<Value> {
        let user = state.user.lock().expect("lock").clone();
        Json(json!({
            "sub": user.subject,
            "email": user.email,
            "email_verified": user.email_verified,
            "preferred_username": user.preferred_username,
            "name": user.name,
            "given_name": user.given_name,
            "family_name": user.family_name,
            "groups": user.groups,
        }))
    }

    async fn start_mock_provider(user: MockUser) -> (String, Arc<Mutex<MockUser>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let address = listener.local_addr().expect("addr");
        let issuer = format!("http://{address}");
        let shared = Arc::new(Mutex::new(user));
        let state = MockProvider {
            issuer: issuer.clone(),
            client_id: "lighthouse-client".to_string(),
            user: Arc::clone(&shared),
            key: Arc::new(
                CoreRsaPrivateSigningKey::from_pem(
                    TEST_RSA_KEY,
                    Some(JsonWebKeyId::new("test-key".to_string())),
                )
                .expect("rsa key"),
            ),
        };
        let app = Router::new()
            .route("/.well-known/openid-configuration", get(mock_discovery))
            .route("/jwks", get(mock_jwks))
            .route("/token", post(mock_token))
            .route("/userinfo", get(mock_userinfo))
            .with_state(state);
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (issuer, shared)
    }

    async fn oidc_state(
        issuer: &str,
        mappings: Vec<OidcGroupMapping>,
        allow_signup: bool,
    ) -> (tempfile::TempDir, AppState) {
        crate::auth::test_support::test_state_with(|config| {
            config.local_login_enabled = false;
            config.oidc_providers = vec![OidcProviderConfig {
                id: "mock".to_string(),
                display_name: "Mock IDP".to_string(),
                issuer: issuer.to_string(),
                client_id: "lighthouse-client".to_string(),
                client_secret: Some("client-secret".to_string()),
                scopes: vec![
                    "openid".to_string(),
                    "profile".to_string(),
                    "email".to_string(),
                ],
                groups_claim: "groups".to_string(),
                allow_signup,
                mappings,
            }];
        })
        .await
    }

    async fn call(
        app: &Router,
        method: Method,
        uri: &str,
        body: Option<Value>,
    ) -> Response {
        let request = match body {
            Some(value) => Request::builder()
                .method(method)
                .uri(uri)
                .header("content-type", "application/json")
                .body(Body::from(value.to_string())),
            None => Request::builder()
                .method(method)
                .uri(uri)
                .body(Body::empty()),
        }
        .expect("request");
        app.clone().oneshot(request).await.expect("response")
    }

    fn header(response: &Response, name: &str) -> String {
        response
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .to_string()
    }

    async fn begin_login(app: &Router) -> (String, String) {
        let response = call(app, Method::GET, "/api/auth/oidc/mock/login", None).await;
        assert_eq!(response.status(), StatusCode::SEE_OTHER);
        let location = header(&response, "location");
        let url = url::Url::parse(&location).expect("authorization url");
        let params: HashMap<String, String> = url.query_pairs().into_owned().collect();
        (
            params.get("state").expect("state").clone(),
            params.get("nonce").expect("nonce").clone(),
        )
    }

    async fn complete_callback(app: &Router, state: &str, nonce: &str) -> Response {
        call(
            app,
            Method::GET,
            &format!("/api/auth/oidc/mock/callback?code={nonce}&state={state}"),
            None,
        )
        .await
    }

    fn ticket_from(response: &Response) -> String {
        let location = header(response, "location");
        let url = url::Url::parse(&location).expect("callback url");
        url.query_pairs()
            .find(|(key, _)| key == "ticket")
            .map(|(_, value)| value.into_owned())
            .expect("ticket")
    }

    fn manage_platform() -> OidcGroupMapping {
        mapping("admins", OidcAccess::Manage, &["platform"], &[])
    }

    #[tokio::test]
    async fn provisioning_login_and_namespace_manage_access() {
        let (issuer, _user) = start_mock_provider(MockUser::default()).await;
        let (_dir, state) = oidc_state(
            &issuer,
            vec![manage_platform(), mapping("devs", OidcAccess::Push, &[], &["platform/app"])],
            true,
        )
        .await;
        let app = crate::routes::build(state.clone());

        let (login_state, nonce) = begin_login(&app).await;
        let response = complete_callback(&app, &login_state, &nonce).await;
        assert_eq!(response.status(), StatusCode::SEE_OTHER);
        let location = header(&response, "location");
        assert!(
            location.starts_with("http://localhost:8080/oidc/callback?ticket="),
            "unexpected location {location}"
        );
        assert!(header(&response, "set-cookie").contains("lighthouse_token="));

        let ticket = ticket_from(&response);
        let response = call(
            &app,
            Method::POST,
            "/api/auth/oidc/complete",
            Some(json!({ "ticket": ticket.clone() })),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        let body = crate::auth::test_support::body_json(response).await;
        assert_eq!(body["user"]["username"], "alice-smith");
        assert_eq!(body["user"]["email"], "alice@example.com");
        assert_eq!(body["user"]["first_name"], "Alice");
        assert_eq!(body["user"]["email_verified"], true);
        assert!(body["refresh_token"].as_str().is_some_and(|token| !token.is_empty()));

        // Replaying the ticket fails.
        let response = call(
            &app,
            Method::POST,
            "/api/auth/oidc/complete",
            Some(json!({ "ticket": ticket })),
        )
        .await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);

        let user_id: i64 = sqlx::query_scalar("SELECT id FROM users WHERE username = ?")
            .bind("alice-smith")
            .fetch_one(&state.db)
            .await
            .expect("user");
        let namespace: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM namespaces WHERE name = ? AND owner_user_id = ?",
        )
        .bind("alice-smith")
        .bind(user_id)
        .fetch_one(&state.db)
        .await
        .expect("namespace");
        assert_eq!(namespace, 1);

        let identity: (String, String) = sqlx::query_as(
            "SELECT provider, subject FROM oidc_identities WHERE user_id = ?",
        )
        .bind(user_id)
        .fetch_one(&state.db)
        .await
        .expect("identity");
        assert_eq!(identity, ("mock".to_string(), "subject-1".to_string()));

        let grants: Vec<(Option<String>, Option<String>, String)> = sqlx::query_as(
            "SELECT namespace_name, repository_name, access FROM oidc_grants WHERE user_id = ?",
        )
        .bind(user_id)
        .fetch_all(&state.db)
        .await
        .expect("grants");
        assert_eq!(grants.len(), 1, "only the `admins` group is held: {grants:?}");
        assert_eq!(
            grants[0],
            (Some("platform".to_string()), None, "manage".to_string())
        );

        let user = crate::auth::oidc::tests::load_user(&state.db, user_id).await.expect("user");
        let actor = crate::state::AuthContext {
            user_id: Some(user.id),
            username: Some(user.username.clone()),
            credential: crate::state::CredentialSource::AccessToken,
            ..crate::state::AuthContext::default()
        };
        let access = crate::permissions::repository_access(&state, &actor, "platform/app")
            .await
            .expect("access");
        assert!(access.can_pull && access.can_push);
        assert!(
            crate::permissions::authorize_oci(&state, &actor, "platform/app", crate::permissions::Action::Pull)
                .await
                .is_ok()
        );
        let other = crate::permissions::repository_access(&state, &actor, "unrelated/app")
            .await
            .expect("access");
        assert_eq!(other, crate::permissions::Access::default());
    }

    #[tokio::test]
    async fn relogin_updates_profile_and_replaces_group_grants() {
        let (issuer, user) = start_mock_provider(MockUser::default()).await;
        let (_dir, state) = oidc_state(
            &issuer,
            vec![
                manage_platform(),
                mapping("viewers", OidcAccess::Pull, &["platform"], &[]),
            ],
            true,
        )
        .await;
        let app = crate::routes::build(state.clone());

        let (login_state, nonce) = begin_login(&app).await;
        let response = complete_callback(&app, &login_state, &nonce).await;
        assert_eq!(response.status(), StatusCode::SEE_OTHER);

        {
            let mut user = user.lock().expect("lock");
            user.email = "alice.smith@corp.example".to_string();
            user.given_name = "Alicia".to_string();
            user.groups = vec!["viewers".to_string()];
        }

        let (login_state, nonce) = begin_login(&app).await;
        let response = complete_callback(&app, &login_state, &nonce).await;
        assert_eq!(response.status(), StatusCode::SEE_OTHER);

        let users: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
            .fetch_one(&state.db)
            .await
            .expect("users");
        assert_eq!(users, 1, "the second login must reuse the account");

        let identity: (String, String) = sqlx::query_as(
            "SELECT email, groups FROM oidc_identities WHERE provider = 'mock'",
        )
        .fetch_one(&state.db)
        .await
        .expect("identity");
        assert_eq!(identity.0, "alice.smith@corp.example");
        assert!(identity.1.contains("viewers"));

        let user: User = sqlx::query_as("SELECT * FROM users LIMIT 1")
            .fetch_one(&state.db)
            .await
            .expect("user");
        assert_eq!(user.username, "alice-smith");
        assert_eq!(user.email, "alice.smith@corp.example");
        assert_eq!(user.first_name.as_deref(), Some("Alicia"));

        let grants: Vec<(Option<String>, Option<String>, String)> = sqlx::query_as(
            "SELECT namespace_name, repository_name, access FROM oidc_grants WHERE user_id = ?",
        )
        .bind(user.id)
        .fetch_all(&state.db)
        .await
        .expect("grants");
        assert_eq!(
            grants,
            vec![(Some("platform".to_string()), None, "pull".to_string())]
        );

        let actor = crate::state::AuthContext {
            user_id: Some(user.id),
            username: Some(user.username.clone()),
            credential: crate::state::CredentialSource::AccessToken,
            ..crate::state::AuthContext::default()
        };
        let access = crate::permissions::repository_access(&state, &actor, "platform/app")
            .await
            .expect("access");
        assert!(access.can_pull);
        assert!(!access.can_push, "the admins grant must be gone");
    }

    #[tokio::test]
    async fn signup_can_be_disabled() {
        let (issuer, _user) = start_mock_provider(MockUser::default()).await;
        let (_dir, state) = oidc_state(&issuer, vec![manage_platform()], false).await;
        let app = crate::routes::build(state.clone());

        let (login_state, nonce) = begin_login(&app).await;
        let response = complete_callback(&app, &login_state, &nonce).await;
        assert_eq!(response.status(), StatusCode::SEE_OTHER);
        let location = header(&response, "location");
        assert!(
            location.starts_with("http://localhost:8080/login?oidc_error=provisioning_failed"),
            "unexpected location {location}"
        );

        let users: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
            .fetch_one(&state.db)
            .await
            .expect("users");
        assert_eq!(users, 0);
    }

    #[tokio::test]
    async fn invalid_state_is_rejected_without_provisioning() {
        let (issuer, _user) = start_mock_provider(MockUser::default()).await;
        let (_dir, state) = oidc_state(&issuer, vec![manage_platform()], true).await;
        let app = crate::routes::build(state.clone());

        let response = complete_callback(&app, "not-a-state", "nonce").await;
        assert_eq!(response.status(), StatusCode::SEE_OTHER);
        assert!(
            header(&response, "location")
                .contains("/login?oidc_error=invalid_state")
        );
        let users: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
            .fetch_one(&state.db)
            .await
            .expect("users");
        assert_eq!(users, 0);
    }

    #[tokio::test]
    async fn local_login_disabled_rejects_password_endpoints_and_reports_config() {
        let (issuer, _user) = start_mock_provider(MockUser::default()).await;
        let (_dir, state) = oidc_state(&issuer, vec![manage_platform()], true).await;
        let app = crate::routes::build(state.clone());

        let response = call(&app, Method::GET, "/api/auth/config", None).await;
        assert_eq!(response.status(), StatusCode::OK);
        let body = crate::auth::test_support::body_json(response).await;
        assert_eq!(body["local_login_enabled"], false);
        assert_eq!(body["registration_enabled"], false);
        assert_eq!(body["providers"][0]["id"], "mock");
        assert_eq!(body["providers"][0]["display_name"], "Mock IDP");
        assert_eq!(
            body["providers"][0]["login_url"],
            "/api/auth/oidc/mock/login"
        );

        // With one provider and no password login, `/login` never renders the
        // SPA: the browser is sent straight to the provider.
        let response = call(&app, Method::GET, "/login", None).await;
        assert_eq!(response.status(), StatusCode::SEE_OTHER);
        assert_eq!(header(&response, "location"), "/api/auth/oidc/mock/login");

        // A failed callback must reach the page so it can show the error.
        let response = call(&app, Method::GET, "/login?oidc_error=invalid_state", None).await;
        assert_ne!(response.status(), StatusCode::SEE_OTHER);

        let response = call(
            &app,
            Method::POST,
            "/api/auth/login",
            Some(json!({ "identifier": "alice", "password": "whatever" })),
        )
        .await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert_eq!(
            crate::auth::test_support::body_json(response).await["error"]["code"],
            "local_login_disabled"
        );

        let response = call(
            &app,
            Method::POST,
            "/api/auth/register",
            Some(json!({
                "email": "new@example.com",
                "username": "newuser",
                "password": "supersecret",
            })),
        )
        .await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert_eq!(
            crate::auth::test_support::body_json(response).await["error"]["code"],
            "registration_disabled"
        );
    }
}
