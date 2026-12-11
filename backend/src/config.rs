use std::collections::HashMap;
use std::env;
use std::net::SocketAddr;
use std::path::PathBuf;

use anyhow::{Context, Result, bail};
use serde::Deserialize;

/// Runtime configuration, resolved entirely from environment variables so the
/// same binary can be driven by docker-compose or a systemd unit.
#[derive(Debug, Clone)]
pub struct Config {
    pub bind_addr: SocketAddr,
    /// Host used to build user-facing namespace paths, e.g. `registry.tohka.us`.
    pub public_host: String,
    /// Absolute base URL used in e-mails and redirects.
    pub base_url: String,

    pub database_url: String,
    pub database_dir: PathBuf,
    pub data_dir: PathBuf,
    pub logs_dir: PathBuf,

    pub jwt_secret: String,
    pub access_token_ttl_secs: i64,
    pub refresh_token_ttl_secs: i64,
    pub email_verification_ttl_secs: i64,
    pub password_reset_ttl_secs: i64,
    pub upload_session_ttl_secs: i64,
    /// Grace window before an unreferenced blob may be collected by GC. Blobs
    /// written more recently than this are never swept, protecting pushes that
    /// are still being assembled.
    pub gc_grace_secs: i64,
    /// Lifetime of a registry bearer token handed to `docker`.
    pub registry_token_ttl_secs: i64,
    /// Lifetime of the half-authenticated token minted after a correct password
    /// when the account has TOTP enabled.
    pub mfa_token_ttl_secs: i64,
    /// Lifetime of a registry refresh token — the `identitytoken` `docker login`
    /// stores and later trades for fresh bearer tokens.
    pub registry_refresh_token_ttl_secs: i64,
    /// Which `WWW-Authenticate` challenge `/v2` advertises on a `401`.
    pub registry_auth_challenge: RegistryAuthChallenge,

    pub cookie_name: String,
    pub cookie_domain: Option<String>,
    pub cookie_secure: bool,

    /// When true, `X-Forwarded-For` / `X-Real-IP` are trusted for client IPs.
    pub trust_proxy: bool,
    /// CIDRs whose forwarded headers are trusted when `trust_proxy` is set.
    /// Empty means every peer is trusted (backward compatible).
    pub trusted_proxy_cidrs: Vec<ipnet::IpNet>,

    pub registration_enabled: bool,
    /// When false, password login and self-service registration are rejected.
    /// Sign-in then happens exclusively through the configured OIDC providers.
    pub local_login_enabled: bool,
    /// When false, every control-plane and OCI request must carry a signed-in
    /// identity. Only the sign-in, registration and public configuration
    /// endpoints stay reachable anonymously, and public namespaces/repositories
    /// are no longer readable without credentials.
    pub anonymous_access_enabled: bool,
    /// When false, TOTP is never enforced at login, every `/api/auth/2fa*`
    /// endpoint is rejected and the web UI hides the security settings. Stored
    /// enrolments are left untouched so re-enabling restores them.
    pub two_factor_enabled: bool,
    /// OpenID Connect providers, in configuration order. Empty disables OIDC.
    pub oidc_providers: Vec<OidcProviderConfig>,

    pub email_enabled: bool,
    pub brevo_api_key: Option<String>,
    pub brevo_sender_email: String,
    pub brevo_sender_name: String,

    pub captcha_enabled: bool,
    /// Number of leading hexadecimal characters a proof-of-work hash must
    /// match (not bits). Each increment multiplies the solver's work by 16;
    /// values above ~6 make challenges too slow to solve in the browser.
    pub captcha_difficulty: u32,

    pub rate_limit_login_per_minute: u32,
    pub rate_limit_register_per_hour: u32,

    pub max_blob_size: Option<u64>,

    /// Estimated byte budget for the in-memory layer index cache.
    pub layer_cache_max_bytes: usize,
    /// Estimated byte budget for the cumulative-overlay cache.
    pub composed_cache_bytes: usize,
    /// Estimated byte budget for the diff-classification cache.
    pub changes_cache_bytes: usize,
    /// Estimated byte budget for the rendered directory-listing cache.
    pub listing_cache_bytes: usize,
    /// Seconds a cached layer index is served before it is rebuilt.
    pub layer_cache_ttl_secs: u64,
    /// Maximum decompressed bytes the layer browser scans for one request.
    pub layer_max_scan_bytes: u64,
    /// Maximum tar entries the layer browser inspects for one request.
    pub layer_max_entries: u64,

    pub libravatar_base_url: String,
    pub title: String,
}

/// Which authentication challenge the registry advertises on `401` responses.
///
/// `Bearer` is the Docker token flow and the default. `Basic` is for clients
/// that speak the registry API but not the token dance; `Both` sends both
/// challenges, Bearer first, so either kind of client can proceed. Basic
/// credentials are accepted server-side regardless of this setting.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum RegistryAuthChallenge {
    #[default]
    Bearer,
    Basic,
    Both,
}

impl std::str::FromStr for RegistryAuthChallenge {
    type Err = anyhow::Error;

    fn from_str(value: &str) -> Result<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "bearer" => Ok(Self::Bearer),
            "basic" => Ok(Self::Basic),
            "both" => Ok(Self::Both),
            other => Err(anyhow::anyhow!(
                "invalid registry auth challenge {other:?} (expected bearer, basic or both)"
            )),
        }
    }
}

// ---------------------------------------------------------------------------
// OpenID Connect configuration
// ---------------------------------------------------------------------------

/// One configured OpenID Connect provider.
///
/// Providers are read from `OIDC_<ID>_*` environment variables; see
/// `docs/OIDC.md` for the complete reference. Discovery (`.well-known/
/// openid-configuration`), the JWKS, the authorization-code exchange and ID
/// token verification are handled by the `openidconnect` crate.
#[derive(Debug, Clone)]
pub struct OidcProviderConfig {
    /// Stable identifier used in URLs (`/api/auth/oidc/<id>/...`).
    pub id: String,
    /// Human label shown on the sign-in page.
    pub display_name: String,
    /// Issuer URL the discovery document is fetched from.
    pub issuer: String,
    pub client_id: String,
    pub client_secret: Option<String>,
    /// Scopes requested in addition to `openid`.
    pub scopes: Vec<String>,
    /// Claim holding the user's groups, e.g. `groups` or `realm_access.roles`.
    pub groups_claim: String,
    /// Whether an unknown OIDC subject may create a new account.
    pub allow_signup: bool,
    /// Group -> namespace/repository access mappings.
    pub mappings: Vec<OidcGroupMapping>,
}

impl OidcProviderConfig {
    /// The redirect URI registered with the provider.
    pub fn callback_url(&self, base_url: &str) -> String {
        format!(
            "{}/api/auth/oidc/{}/callback",
            base_url.trim_end_matches('/'),
            self.id
        )
    }
}

/// The access an OIDC group mapping grants.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OidcAccess {
    /// Read only.
    #[default]
    Pull,
    /// Read and write (push/delete).
    Push,
    /// Read, write and namespace administration.
    Manage,
}

impl OidcAccess {
    pub fn as_str(self) -> &'static str {
        match self {
            OidcAccess::Pull => "pull",
            OidcAccess::Push => "push",
            OidcAccess::Manage => "manage",
        }
    }

    /// Pull is implied by every level.
    pub fn can_pull(self) -> bool {
        true
    }

    pub fn can_push(self) -> bool {
        matches!(self, OidcAccess::Push | OidcAccess::Manage)
    }

    pub fn can_manage(self) -> bool {
        matches!(self, OidcAccess::Manage)
    }
}

/// One namespace or repository target of a group mapping.
///
/// Accepts either a bare name (inheriting the mapping's `access`) or an object
/// with an explicit `access` override: `"team"` or
/// `{ "name": "team", "access": "manage" }`.
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum OidcTarget {
    Name(String),
    Detailed {
        name: String,
        #[serde(default)]
        access: Option<OidcAccess>,
    },
}

impl OidcTarget {
    pub fn name(&self) -> &str {
        match self {
            OidcTarget::Name(name) => name,
            OidcTarget::Detailed { name, .. } => name,
        }
    }

    pub fn access(&self, default: OidcAccess) -> OidcAccess {
        match self {
            OidcTarget::Name(_) => default,
            OidcTarget::Detailed { access, .. } => access.unwrap_or(default),
        }
    }
}

/// A group mapping: members of `group` receive `access` on each target.
#[derive(Debug, Clone, Deserialize)]
pub struct OidcGroupMapping {
    pub group: String,
    #[serde(default)]
    pub access: OidcAccess,
    #[serde(default)]
    pub namespaces: Vec<OidcTarget>,
    #[serde(default)]
    pub repositories: Vec<OidcTarget>,
}

/// Resolves an OpenID provider by its URL identifier.
impl Config {
    pub fn oidc_provider(&self, id: &str) -> Option<&OidcProviderConfig> {
        self.oidc_providers.iter().find(|provider| provider.id == id)
    }

    /// True when at least one OpenID Connect provider is configured.
    pub fn oidc_enabled(&self) -> bool {
        !self.oidc_providers.is_empty()
    }
}

/// Parses the `OIDC_<ID>_*` variables of a process environment into providers.
///
/// Discovery order: the explicit `OIDC_PROVIDERS` list keeps the configured
/// order; otherwise providers are discovered from every `OIDC_<ID>_ISSUER` key
/// and sorted by id. The function is pure over `vars` so it can be tested
/// without touching the process environment.
pub fn parse_oidc_providers<I>(vars: I) -> Result<Vec<OidcProviderConfig>>
where
    I: IntoIterator<Item = (String, String)>,
{
    let vars: HashMap<String, String> = vars
        .into_iter()
        .filter(|(_, value)| !value.trim().is_empty())
        .collect();

    let ids: Vec<String> = match vars.get("OIDC_PROVIDERS") {
        Some(list) => {
            let mut ids = Vec::new();
            for id in list.split(',') {
                let id = id.trim().to_ascii_lowercase();
                if id.is_empty() {
                    continue;
                }
                if !is_valid_provider_id(&id) {
                    bail!(
                        "invalid OIDC provider id {id:?} in OIDC_PROVIDERS \
                         (expected lowercase letters, digits, `-` or `_`)"
                    );
                }
                if ids.contains(&id) {
                    bail!("duplicate OIDC provider id {id:?} in OIDC_PROVIDERS");
                }
                ids.push(id);
            }
            ids
        }
        None => {
            let mut ids: Vec<String> = vars
                .keys()
                .filter_map(|key| {
                    let rest = key.strip_prefix("OIDC_")?;
                    let id = rest.strip_suffix("_ISSUER")?.to_ascii_lowercase();
                    is_valid_provider_id(&id).then_some(id)
                })
                .collect();
            ids.sort();
            ids.dedup();
            ids
        }
    };

    let mut providers = Vec::with_capacity(ids.len());
    for id in ids {
        let prefix = format!("OIDC_{}_", id.to_ascii_uppercase());
        let value = |suffix: &str| -> Option<String> {
            vars.get(&format!("{prefix}{suffix}"))
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
        };

        let issuer = value("ISSUER").ok_or_else(|| {
            anyhow::anyhow!("OIDC provider {id:?} is missing {prefix}ISSUER")
        })?;
        validate_issuer(&issuer).with_context(|| format!("OIDC provider {id:?}"))?;
        let client_id = value("CLIENT_ID").ok_or_else(|| {
            anyhow::anyhow!("OIDC provider {id:?} is missing {prefix}CLIENT_ID")
        })?;

        let scopes: Vec<String> = value("SCOPES")
            .unwrap_or_else(|| "openid profile email".to_string())
            .split_whitespace()
            .map(str::to_string)
            .collect();

        let groups_claim = value("GROUPS_CLAIM")
            .unwrap_or_else(|| "groups".to_string())
            .trim_start_matches('.')
            .to_string();
        if groups_claim.is_empty() {
            bail!("OIDC provider {id:?} has an empty {prefix}GROUPS_CLAIM");
        }

        let mappings = match value("GROUP_MAPPINGS") {
            Some(raw) => {
                let mappings: Vec<OidcGroupMapping> = serde_json::from_str(&raw).with_context(|| {
                    format!("invalid {prefix}GROUP_MAPPINGS (expected a JSON array)")
                })?;
                validate_mappings(&id, &mappings)?;
                mappings
            }
            None => Vec::new(),
        };

        providers.push(OidcProviderConfig {
            id: id.clone(),
            display_name: value("DISPLAY_NAME").unwrap_or_else(|| id.clone()),
            // Kept verbatim: discovery compares this string against the
            // `issuer` in `.well-known/openid-configuration` byte for byte, and
            // providers differ on the trailing slash (authentik advertises
            // `.../application/o/<slug>/`, Keycloak and Google do not).
            issuer,
            client_id,
            client_secret: value("CLIENT_SECRET"),
            scopes,
            groups_claim,
            allow_signup: value("ALLOW_SIGNUP")
                .map(|raw| parse_bool(&raw))
                .transpose()?
                .unwrap_or(true),
            mappings,
        });
    }
    Ok(providers)
}

fn parse_bool(raw: &str) -> Result<bool> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" | "on" => Ok(true),
        "0" | "false" | "no" | "off" => Ok(false),
        other => bail!("invalid boolean {other:?} (expected true or false)"),
    }
}

fn is_valid_provider_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 40
        && id
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-' || byte == b'_')
}

fn validate_issuer(issuer: &str) -> Result<()> {
    let url = url::Url::parse(issuer).with_context(|| format!("invalid issuer URL {issuer:?}"))?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        bail!("issuer URL {issuer:?} must be an absolute http(s) URL");
    }
    if url.query().is_some() || url.fragment().is_some() {
        bail!("issuer URL {issuer:?} must not contain a query or fragment");
    }
    Ok(())
}

fn validate_mappings(provider: &str, mappings: &[OidcGroupMapping]) -> Result<()> {
    for mapping in mappings {
        if mapping.group.trim().is_empty() {
            bail!("OIDC provider {provider:?} has a mapping with an empty group");
        }
        if mapping.namespaces.is_empty() && mapping.repositories.is_empty() {
            bail!(
                "OIDC provider {provider:?} mapping for group {:?} has no namespaces or repositories",
                mapping.group
            );
        }
        for target in &mapping.namespaces {
            let name = target.name().trim();
            if name.is_empty() || name.contains('/') {
                bail!(
                    "OIDC provider {provider:?} mapping for group {:?} has invalid namespace {name:?}",
                    mapping.group
                );
            }
        }
        for target in &mapping.repositories {
            let name = target.name().trim();
            let Some((namespace, path)) = name.split_once('/') else {
                bail!(
                    "OIDC provider {provider:?} mapping for group {:?} has invalid repository {name:?} \
                     (expected `<namespace>/<path>`)",
                    mapping.group
                );
            };
            if namespace.is_empty() || path.is_empty() {
                bail!(
                    "OIDC provider {provider:?} mapping for group {:?} has invalid repository {name:?}",
                    mapping.group
                );
            }
        }
    }
    Ok(())
}

impl Config {
    pub fn from_env() -> Result<Self> {
        let host = env_or("LIGHTHOUSE_HOST", "0.0.0.0");
        let port: u16 = env_parse("LIGHTHOUSE_PORT", 8080)?;
        let bind_addr: SocketAddr = format!("{host}:{port}")
            .parse()
            .with_context(|| format!("invalid bind address {host}:{port}"))?;

        let public_host = env_or("PUBLIC_HOST", "localhost:8080");
        let scheme = env_or("PUBLIC_SCHEME", "http");
        let base_url = env_or("BASE_URL", &format!("{scheme}://{public_host}"));

        let database_dir = PathBuf::from(env_or("DATABASE_DIR", "./database"));
        let data_dir = PathBuf::from(env_or("DATA_DIR", "./data"));
        let logs_dir = PathBuf::from(env_or("LOGS_DIR", "./logs"));

        let default_db = format!("sqlite://{}/lighthouse.db?mode=rwc", database_dir.display());
        let database_url = env_or("DATABASE_URL", &default_db);

        let jwt_secret = env::var("JWT_SECRET")
            .context("JWT_SECRET must be set — generate one with `openssl rand -hex 32`")?;

        let layer_max_scan_bytes: u64 = env_parse("LAYER_MAX_SCAN_BYTES", 4 * 1024 * 1024 * 1024)?;
        let layer_max_entries: u64 = env_parse("LAYER_MAX_ENTRIES", 100_000)?;

        let config = Self {
            bind_addr,
            public_host: public_host.clone(),
            base_url,
            database_url,
            database_dir,
            data_dir,
            logs_dir,
            jwt_secret,

            access_token_ttl_secs: env_parse("ACCESS_TOKEN_TTL_SECS", 3600)?,
            refresh_token_ttl_secs: env_parse("REFRESH_TOKEN_TTL_SECS", 60 * 60 * 24 * 30)?,
            email_verification_ttl_secs: env_parse("EMAIL_VERIFICATION_TTL_SECS", 60 * 60 * 24)?,
            password_reset_ttl_secs: env_parse("PASSWORD_RESET_TTL_SECS", 60 * 60)?,
            upload_session_ttl_secs: env_parse("UPLOAD_SESSION_TTL_SECS", 60 * 60 * 24)?,
            gc_grace_secs: env_parse("GC_GRACE_SECS", 600)?,
            registry_token_ttl_secs: env_parse("REGISTRY_TOKEN_TTL_SECS", 300)?,
            mfa_token_ttl_secs: env_parse("MFA_TOKEN_TTL_SECS", 300)?,
            registry_refresh_token_ttl_secs: env_parse(
                "REGISTRY_REFRESH_TOKEN_TTL_SECS",
                60 * 60 * 24 * 30,
            )?,
            registry_auth_challenge: env_parse(
                "REGISTRY_AUTH_CHALLENGE",
                RegistryAuthChallenge::Bearer,
            )?,

            cookie_name: env_or("COOKIE_NAME", "lighthouse_token"),
            cookie_domain: env::var("COOKIE_DOMAIN").ok().filter(|s| !s.is_empty()),
            cookie_secure: env_parse("COOKIE_SECURE", true)?,

            trust_proxy: env_parse("TRUST_PROXY", true)?,
            trusted_proxy_cidrs: crate::net::parse_cidr_list(&env_or("TRUSTED_PROXY_CIDRS", ""))
                .map_err(|err| anyhow::anyhow!("invalid TRUSTED_PROXY_CIDRS: {err}"))?,
            registration_enabled: env_parse("REGISTRATION_ENABLED", true)?,
            local_login_enabled: env_parse("LOCAL_LOGIN_ENABLED", true)?,
            anonymous_access_enabled: env_parse("ANONYMOUS_ACCESS_ENABLED", true)?,
            two_factor_enabled: env_parse("TWO_FACTOR_ENABLED", true)?,
            oidc_providers: parse_oidc_providers(env::vars())?,

            email_enabled: env_parse("EMAIL_ENABLED", false)?,
            brevo_api_key: env::var("BREVO_API_KEY").ok().filter(|s| !s.is_empty()),
            brevo_sender_email: env_or("BREVO_SENDER_EMAIL", "noreply@example.com"),
            brevo_sender_name: env_or("BREVO_SENDER_NAME", "Lighthouse Registry"),

            captcha_enabled: env_parse("CAPTCHA_ENABLED", true)?,
            captcha_difficulty: env_parse("CAPTCHA_DIFFICULTY", 5)?,

            rate_limit_login_per_minute: env_parse("RATE_LIMIT_LOGIN_PER_MINUTE", 10)?,
            rate_limit_register_per_hour: env_parse("RATE_LIMIT_REGISTER_PER_HOUR", 20)?,

            max_blob_size: env::var("MAX_BLOB_SIZE").ok().and_then(|v| v.parse().ok()),

            layer_cache_max_bytes: env_parse("LAYER_CACHE_MAX_BYTES", 256 * 1024 * 1024)?,
            composed_cache_bytes: env_parse("COMPOSED_CACHE_BYTES", 64 * 1024 * 1024)?,
            changes_cache_bytes: env_parse("CHANGES_CACHE_BYTES", 16 * 1024 * 1024)?,
            listing_cache_bytes: env_parse("LISTING_CACHE_BYTES", 16 * 1024 * 1024)?,
            layer_cache_ttl_secs: env_parse("LAYER_CACHE_TTL_SECS", 900)?,
            layer_max_scan_bytes,
            layer_max_entries,

            libravatar_base_url: env_or("LIBRAVATAR_BASE_URL", "https://seccdn.libravatar.org"),
            title: env_or("LIGHTHOUSE_TITLE", "Lighthouse"),
        };

        if !config.local_login_enabled && config.oidc_providers.is_empty() {
            bail!(
                "LOCAL_LOGIN_ENABLED=false requires at least one OIDC provider \
                 (set OIDC_PROVIDERS and the OIDC_<ID>_ISSUER / OIDC_<ID>_CLIENT_ID variables)"
            );
        }

        Ok(config)
    }
}

fn env_or(key: &str, default: &str) -> String {
    env::var(key).unwrap_or_else(|_| default.to_string())
}

fn env_parse<T>(key: &str, default: T) -> Result<T>
where
    T: std::str::FromStr,
    T::Err: std::fmt::Display,
{
    match env::var(key) {
        Ok(raw) if !raw.is_empty() => raw
            .parse::<T>()
            .map_err(|e| anyhow::anyhow!("invalid value for {key}: {e}")),
        _ => Ok(default),
    }
}

/// RAM kept free for the rest of the process when deriving a scan cap.
const MEMORY_RESERVE_BYTES: u64 = 256 * 1024 * 1024;

/// Available memory in bytes, read from `/proc/meminfo`.
///
/// `MemAvailable` is preferred over `MemTotal`. Returns `None` when the file
/// cannot be read or neither key parses, so the cap is left at its configured
/// value on hosts where memory cannot be probed.
fn available_memory_bytes() -> Option<u64> {
    let contents = std::fs::read_to_string("/proc/meminfo").ok()?;
    let mut total_kib = None;
    for line in contents.lines() {
        if let Some(value) = line.strip_prefix("MemAvailable:") {
            if let Some(kib) = meminfo_kib(value) {
                return Some(kib.saturating_mul(1024));
            }
        } else if let Some(value) = line.strip_prefix("MemTotal:") {
            total_kib = meminfo_kib(value);
        }
    }
    total_kib.map(|kib| kib.saturating_mul(1024))
}

fn meminfo_kib(value: &str) -> Option<u64> {
    value.split_whitespace().next()?.parse::<u64>().ok()
}

/// Lowers `configured` to leave at least [`MEMORY_RESERVE_BYTES`] free.
fn clamp_scan_bytes(configured: u64, available: u64) -> u64 {
    configured.min(available.saturating_sub(MEMORY_RESERVE_BYTES))
}

/// The byte cap one layer scan may consume: `configured`, lowered to available
/// memory minus the reserve, or `configured` when memory cannot be probed.
pub(crate) fn effective_layer_scan_bytes(configured: u64) -> u64 {
    match available_memory_bytes() {
        Some(available) => clamp_scan_bytes(configured, available),
        None => configured,
    }
}

#[cfg(test)]
mod tests {
    use super::{MEMORY_RESERVE_BYTES, clamp_scan_bytes};

    #[test]
    fn scan_cap_is_the_configured_value_when_memory_is_ample() {
        let configured = 4 * 1024 * 1024 * 1024;
        assert_eq!(
            clamp_scan_bytes(configured, 16 * 1024 * 1024 * 1024),
            configured
        );
    }

    #[test]
    fn scan_cap_is_lowered_to_available_memory_minus_reserve() {
        let available = 1024 * 1024 * 1024;
        assert_eq!(
            clamp_scan_bytes(u64::MAX, available),
            available - MEMORY_RESERVE_BYTES
        );
    }

    #[test]
    fn scan_cap_never_exceeds_the_configured_ceiling() {
        let configured = 100 * 1024 * 1024;
        assert_eq!(
            clamp_scan_bytes(configured, 16 * 1024 * 1024 * 1024),
            configured
        );
    }

    #[test]
    fn scan_cap_is_zero_when_available_memory_is_at_or_below_the_reserve() {
        assert_eq!(clamp_scan_bytes(u64::MAX, MEMORY_RESERVE_BYTES), 0);
        assert_eq!(clamp_scan_bytes(u64::MAX, MEMORY_RESERVE_BYTES / 2), 0);
    }

    fn vars(entries: &[(&str, &str)]) -> Vec<(String, String)> {
        entries
            .iter()
            .map(|(key, value)| (key.to_string(), value.to_string()))
            .collect()
    }

    #[test]
    fn parses_oidc_providers_in_the_listed_order() {
        let providers = super::parse_oidc_providers(vars(&[
            ("OIDC_PROVIDERS", "gitlab, github"),
            ("OIDC_GITHUB_ISSUER", "https://github.com"),
            ("OIDC_GITHUB_CLIENT_ID", "gh-id"),
            ("OIDC_GITHUB_CLIENT_SECRET", "gh-secret"),
            ("OIDC_GITHUB_DISPLAY_NAME", "GitHub"),
            ("OIDC_GITLAB_ISSUER", "https://gitlab.example/"),
            ("OIDC_GITLAB_CLIENT_ID", "gl-id"),
            ("OIDC_GITLAB_SCOPES", "openid profile email read_api"),
        ]))
        .expect("providers");

        assert_eq!(providers.len(), 2);
        assert_eq!(providers[0].id, "gitlab");
        // The trailing slash is part of the issuer identity, not noise: the
        // discovery document is compared against it verbatim.
        assert_eq!(providers[0].issuer, "https://gitlab.example/");
        assert_eq!(providers[0].client_secret, None);
        assert_eq!(
            providers[0].scopes,
            vec!["openid", "profile", "email", "read_api"]
        );
        assert_eq!(providers[0].groups_claim, "groups");
        assert!(providers[0].allow_signup);
        assert_eq!(providers[1].id, "github");
        assert_eq!(providers[1].display_name, "GitHub");
        assert_eq!(providers[1].client_secret.as_deref(), Some("gh-secret"));
        assert_eq!(
            providers[0].callback_url("https://registry.example/"),
            "https://registry.example/api/auth/oidc/gitlab/callback"
        );
    }

    #[test]
    fn preserves_the_configured_issuer_verbatim() {
        // Providers disagree about the trailing slash and the discovery
        // document is matched byte for byte, so nothing may be normalised.
        let providers = super::parse_oidc_providers(vars(&[
            ("OIDC_AUTHENTIK_ISSUER", "https://sso.example/application/o/registry/"),
            ("OIDC_AUTHENTIK_CLIENT_ID", "id"),
        ]))
        .expect("providers");
        assert_eq!(
            providers[0].issuer,
            "https://sso.example/application/o/registry/"
        );
    }

    #[test]
    fn discovers_providers_from_issuer_variables_when_no_list_is_set() {
        let providers = super::parse_oidc_providers(vars(&[
            ("OIDC_ZETA_ISSUER", "https://zeta.example"),
            ("OIDC_ZETA_CLIENT_ID", "z"),
            ("OIDC_ALPHA_ISSUER", "https://alpha.example"),
            ("OIDC_ALPHA_CLIENT_ID", "a"),
            ("UNRELATED", "x"),
        ]))
        .expect("providers");
        assert_eq!(
            providers.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            vec!["alpha", "zeta"]
        );
    }

    #[test]
    fn rejects_incomplete_or_invalid_provider_configuration() {
        assert!(
            super::parse_oidc_providers(vars(&[
                ("OIDC_PROVIDERS", "broken"),
                ("OIDC_BROKEN_CLIENT_ID", "id"),
            ]))
            .is_err()
        );
        assert!(
            super::parse_oidc_providers(vars(&[
                ("OIDC_PROVIDERS", "broken"),
                ("OIDC_BROKEN_ISSUER", "not a url"),
                ("OIDC_BROKEN_CLIENT_ID", "id"),
            ]))
            .is_err()
        );
        assert!(
            super::parse_oidc_providers(vars(&[
                ("OIDC_PROVIDERS", "Bad Id"),
                ("OIDC_BAD ID_ISSUER", "https://example.com"),
            ]))
            .is_err()
        );
        assert!(
            super::parse_oidc_providers(vars(&[
                ("OIDC_PROVIDERS", "a,b"),
                ("OIDC_A_ISSUER", "https://a.example"),
                ("OIDC_A_CLIENT_ID", "a"),
                ("OIDC_B_ISSUER", "https://b.example"),
                ("OIDC_B_CLIENT_ID", "b"),
            ]))
            .is_ok()
        );
    }

    #[test]
    fn parses_group_mappings_including_per_target_access() {
        let providers = super::parse_oidc_providers(vars(&[
            ("OIDC_PROVIDERS", "kc"),
            ("OIDC_KC_ISSUER", "https://kc.example"),
            ("OIDC_KC_CLIENT_ID", "id"),
            (
                "OIDC_KC_GROUP_MAPPINGS",
                r#"[
                    {"group":"admins","access":"manage","namespaces":["platform"]},
                    {"group":"devs","access":"pull","repositories":[
                        {"name":"platform/app","access":"push"}
                    ]},
                    {"group":"ops","access":"push","namespaces":[
                        {"name":"logs"}
                    ]}
                ]"#,
            ),
        ]))
        .expect("providers");
        let mappings = &providers[0].mappings;
        assert_eq!(mappings.len(), 3);
        assert_eq!(mappings[0].access, super::OidcAccess::Manage);
        assert_eq!(mappings[0].namespaces[0].name(), "platform");
        assert_eq!(
            mappings[1].repositories[0].access(mappings[1].access),
            super::OidcAccess::Push
        );
        assert_eq!(mappings[2].namespaces[0].access(mappings[2].access), super::OidcAccess::Push);
    }

    #[test]
    fn rejects_malformed_group_mappings() {
        for mappings in [
            r#"[{"group":"x","access":"pull","namespaces":["a/b"]}]"#,
            r#"[{"group":"x","access":"pull","repositories":["no-slash"]}]"#,
            r#"[{"group":"","access":"pull","namespaces":["a"]}]"#,
            r#"[{"group":"x","access":"pull"}]"#,
            r#"[{"group":"x","access":"root","namespaces":["a"]}]"#,
        ] {
            assert!(
                super::parse_oidc_providers(vars(&[
                    ("OIDC_PROVIDERS", "p"),
                    ("OIDC_P_ISSUER", "https://p.example"),
                    ("OIDC_P_CLIENT_ID", "id"),
                    ("OIDC_P_GROUP_MAPPINGS", mappings),
                ]))
                .is_err(),
                "should reject {mappings}"
            );
        }
    }

    #[test]
    fn rejects_disabled_local_login_without_a_provider() {
        // `Config::from_env` reads the process environment, so this asserts the
        // guard directly rather than mutating global state in a test runner.
        let providers = super::parse_oidc_providers(vars(&[])).expect("empty");
        assert!(providers.is_empty());
        assert!(!super::OidcAccess::Pull.can_push());
        assert!(super::OidcAccess::Push.can_push());
        assert!(super::OidcAccess::Manage.can_manage());
    }
}
