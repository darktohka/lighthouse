-- OpenID Connect identity linking, login flow state and group-derived grants.
--
-- `oidc_identities` links a (provider, subject) pair — the only stable OIDC
-- identifier — to a local user. `oidc_login_states` holds the short-lived
-- state/nonce/PKCE values for one authorization-code round trip.
-- `oidc_login_tickets` hands the refresh token to the browser through the
-- callback redirect. `oidc_grants` is the reconciled result of the configured
-- group mappings; it is rewritten from scratch on every successful login so a
-- user loses access as soon as the provider stops reporting the group.
--
-- Grants reference namespaces and repositories by *name* rather than id so a
-- mapping can grant `team/app` before the repository exists; the permission
-- resolver matches names case-insensitively.

CREATE TABLE oidc_identities (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id             INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    provider            TEXT    NOT NULL,
    subject             TEXT    NOT NULL,
    email               TEXT,
    preferred_username  TEXT,
    groups              TEXT    NOT NULL DEFAULT '[]',
    last_login_at       TEXT,
    created_at          TEXT    NOT NULL,
    updated_at          TEXT    NOT NULL
);

-- One local account may hold at most one identity per provider.
CREATE UNIQUE INDEX idx_oidc_identities_subject ON oidc_identities (provider, subject);
CREATE UNIQUE INDEX idx_oidc_identities_user ON oidc_identities (user_id, provider);
CREATE INDEX idx_oidc_identities_email ON oidc_identities (email COLLATE NOCASE);

CREATE TABLE oidc_login_states (
    state          TEXT    PRIMARY KEY,
    provider       TEXT    NOT NULL,
    nonce          TEXT    NOT NULL,
    pkce_verifier  TEXT    NOT NULL,
    return_to      TEXT,
    created_at     TEXT    NOT NULL,
    expires_at     TEXT    NOT NULL
);

CREATE INDEX idx_oidc_login_states_expires ON oidc_login_states (expires_at);

CREATE TABLE oidc_login_tickets (
    ticket         TEXT    PRIMARY KEY,
    user_id        INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    refresh_token  TEXT    NOT NULL,
    created_at     TEXT    NOT NULL,
    expires_at     TEXT    NOT NULL,
    used_at        TEXT
);

CREATE INDEX idx_oidc_login_tickets_expires ON oidc_login_tickets (expires_at);

CREATE TABLE oidc_grants (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id          INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    provider         TEXT    NOT NULL,
    group_name       TEXT    NOT NULL,
    namespace_name   TEXT    COLLATE NOCASE,
    repository_name  TEXT    COLLATE NOCASE,
    access           TEXT    NOT NULL CHECK (access IN ('pull', 'push', 'manage')),
    created_at       TEXT    NOT NULL,
    -- Exactly one target: a whole namespace or a single repository.
    CHECK ((namespace_name IS NULL) <> (repository_name IS NULL))
);

CREATE INDEX idx_oidc_grants_user ON oidc_grants (user_id);
CREATE INDEX idx_oidc_grants_namespace ON oidc_grants (namespace_name COLLATE NOCASE);
CREATE INDEX idx_oidc_grants_repository ON oidc_grants (repository_name COLLATE NOCASE);
