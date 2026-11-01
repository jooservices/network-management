-- +goose Up
ALTER TABLE users ADD COLUMN totp_last_step bigint NOT NULL DEFAULT 0;           -- a code is accepted once (no replay inside its window)
ALTER TABLE sessions ADD COLUMN vault_unlocked_until timestamptz;               -- the vault page needs a recent authenticator code

CREATE TABLE credentials (
    id               uuid PRIMARY KEY,
    node_id          uuid NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    label            text NOT NULL,
    kind             text NOT NULL CHECK (kind IN ('ssh','web','snmp-v3','snmp-v2c','api')),
    username         text NOT NULL DEFAULT '',
    version          int NOT NULL DEFAULT 1,
    secret           bytea NOT NULL,                  -- sealed envelope, see internal/platform/crypto
    created_at       timestamptz NOT NULL DEFAULT now(),
    rotated_at       timestamptz NOT NULL DEFAULT now(),
    last_revealed_at timestamptz,
    last_revealed_by text NOT NULL DEFAULT '',
    UNIQUE (node_id, label)
);
CREATE UNIQUE INDEX credentials_node_label_ci ON credentials (node_id, lower(label));

-- Every version keeps its own sealed secret so a rotation can be undone.
CREATE TABLE credential_versions (
    credential_id uuid NOT NULL REFERENCES credentials(id) ON DELETE CASCADE,
    version       int NOT NULL,
    secret        bytea NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    created_by    text NOT NULL DEFAULT '',
    PRIMARY KEY (credential_id, version)
);

-- Credentials the app itself uses to read devices (never shown). Tried in priority order, newest protocol first.
CREATE TABLE credential_profiles (
    id         uuid PRIMARY KEY,
    name       text NOT NULL UNIQUE,
    kind       text NOT NULL CHECK (kind IN ('snmp-v3','snmp-v2c','ssh','hypervisor-api')),
    zone_scope text NOT NULL DEFAULT '',
    priority   int NOT NULL DEFAULT 100,
    username   text NOT NULL DEFAULT '',
    params     jsonb NOT NULL DEFAULT '{}',
    secret     bytea NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    rotated_at timestamptz NOT NULL DEFAULT now()
);

-- +goose Down
DROP TABLE credential_profiles, credential_versions, credentials;
ALTER TABLE sessions DROP COLUMN vault_unlocked_until;
ALTER TABLE users DROP COLUMN totp_last_step;
