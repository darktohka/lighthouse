-- Lighthouse — administration plane.
--
-- Adds account suspension, the administrator audit trail and the persisted
-- record of maintenance tasks. `users` is only ALTERed (many tables reference
-- it); the two new tables are leaves.

-------------------------------------------------------------------------------
-- Account suspension
-------------------------------------------------------------------------------

-- NULL means active. A suspended account cannot authenticate through any path:
-- password login, two-factor completion, OpenID Connect, session refresh,
-- app passwords, service-account tokens or registry refresh tokens.
ALTER TABLE users ADD COLUMN disabled_at TEXT;
ALTER TABLE users ADD COLUMN disabled_reason TEXT;
ALTER TABLE users ADD COLUMN disabled_by_user_id INTEGER REFERENCES users (id) ON DELETE SET NULL;

-- Set when an administrator assigns a temporary password. The web UI forces a
-- change before the account can use the control plane normally.
ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;

-------------------------------------------------------------------------------
-- Administrator audit trail
-------------------------------------------------------------------------------

CREATE TABLE admin_audit (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    -- Nullable so the trail survives account deletion; the username snapshot
    -- keeps the entry readable either way.
    actor_user_id     INTEGER REFERENCES users (id) ON DELETE SET NULL,
    actor_username    TEXT    NOT NULL,
    action            TEXT    NOT NULL,
    target_kind       TEXT    NOT NULL,
    target_id         INTEGER,
    target_label      TEXT    NOT NULL,
    summary           TEXT    NOT NULL,
    metadata          TEXT,
    ip                TEXT,
    user_agent        TEXT,
    success           INTEGER NOT NULL DEFAULT 1,
    error             TEXT,
    created_at        TEXT    NOT NULL
);

CREATE INDEX idx_admin_audit_created ON admin_audit (created_at DESC);
CREATE INDEX idx_admin_audit_actor ON admin_audit (actor_user_id, created_at DESC);
CREATE INDEX idx_admin_audit_action ON admin_audit (action, created_at DESC);
CREATE INDEX idx_admin_audit_target ON admin_audit (target_kind, target_id);

-------------------------------------------------------------------------------
-- Maintenance task history
-------------------------------------------------------------------------------

CREATE TABLE admin_tasks (
    id              TEXT    PRIMARY KEY,
    kind            TEXT    NOT NULL,
    -- queued | running | succeeded | failed
    status          TEXT    NOT NULL,
    params          TEXT,
    result          TEXT,
    error           TEXT,
    actor_user_id   INTEGER REFERENCES users (id) ON DELETE SET NULL,
    actor_username  TEXT,
    created_at      TEXT    NOT NULL,
    started_at      TEXT,
    finished_at     TEXT
);

CREATE INDEX idx_admin_tasks_created ON admin_tasks (created_at DESC);
CREATE INDEX idx_admin_tasks_kind ON admin_tasks (kind, created_at DESC);

-------------------------------------------------------------------------------
-- Global audit browsing
-------------------------------------------------------------------------------

-- The existing indexes are account-scoped; the admin pages page through every
-- event in reverse chronological order.
CREATE INDEX idx_login_events_created ON login_events (created_at DESC);
CREATE INDEX idx_registry_events_created ON registry_events (created_at DESC);
