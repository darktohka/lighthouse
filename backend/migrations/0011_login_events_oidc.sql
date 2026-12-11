-- Allow OpenID Connect sign-ins in the account's login history.
--
-- The OIDC callback already records an event through the shared session
-- helper (`establish_session(..., "oidc")`), but `login_events.kind` never
-- allowed the value, so the best-effort insert failed with a CHECK violation
-- and only a warning was logged. SQLite cannot alter a CHECK constraint in
-- place, so rebuild the leaf table (nothing references `login_events`).

CREATE TABLE login_events_new (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id             INTEGER REFERENCES users (id) ON DELETE CASCADE,
    service_account_id  INTEGER REFERENCES service_accounts (id) ON DELETE SET NULL,
    username_attempted  TEXT,
    success             INTEGER NOT NULL,
    kind                TEXT    NOT NULL CHECK (kind IN (
        'password', 'service_token', 'refresh', 'app_password', 'two_factor', 'registry_token', 'oidc'
    )),
    ip                  TEXT,
    user_agent          TEXT,
    created_at          TEXT    NOT NULL
);

INSERT INTO login_events_new
    (id, user_id, service_account_id, username_attempted, success, kind, ip, user_agent, created_at)
SELECT
    id, user_id, service_account_id, username_attempted, success, kind, ip, user_agent, created_at
FROM login_events;

DROP TABLE login_events;

ALTER TABLE login_events_new RENAME TO login_events;

CREATE INDEX idx_login_events_user ON login_events (user_id, created_at DESC);
