-- +goose Up
CREATE TABLE orgs (
    id         uuid PRIMARY KEY,
    name       text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- Roles are data. permissions lists names from the permission catalogue (internal/identity/authz.go).
CREATE TABLE roles (
    name          text PRIMARY KEY,
    description   text NOT NULL,
    permissions   text[] NOT NULL,
    requires_totp boolean NOT NULL DEFAULT false
);

CREATE TABLE users (
    id                uuid PRIMARY KEY,
    org_id            uuid NOT NULL REFERENCES orgs(id),
    email             text NOT NULL,
    display_name      text NOT NULL,
    password_hash     text NOT NULL DEFAULT '',
    totp_secret       bytea,
    totp_enabled      boolean NOT NULL DEFAULT false,
    state             text NOT NULL DEFAULT 'active' CHECK (state IN ('active','invited','disabled')),
    failed_attempts   int NOT NULL DEFAULT 0,
    first_failed_at   timestamptz,
    locked_until      timestamptz,
    invite_hash       bytea,
    invite_expires_at timestamptz,
    created_at        timestamptz NOT NULL DEFAULT now(),
    last_sign_in_at   timestamptz
);
CREATE UNIQUE INDEX users_email_idx ON users (lower(email));

CREATE TABLE role_assignments (
    id          bigserial PRIMARY KEY,
    user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role        text NOT NULL REFERENCES roles(name),
    scope_type  text NOT NULL DEFAULT 'all' CHECK (scope_type IN ('all','zone')),
    scope_value text NOT NULL DEFAULT ''
);
CREATE INDEX role_assignments_user_idx ON role_assignments (user_id);

CREATE TABLE recovery_codes (
    id        bigserial PRIMARY KEY,
    user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash text NOT NULL,
    used_at   timestamptz
);
CREATE INDEX recovery_codes_user_idx ON recovery_codes (user_id);

CREATE TABLE setup_tokens (
    token_hash     bytea PRIMARY KEY,
    created_at     timestamptz NOT NULL DEFAULT now(),
    invalidated_at timestamptz
);

CREATE TABLE setup_pending (
    id                 uuid PRIMARY KEY,
    org_name           text NOT NULL,
    owner_display_name text NOT NULL,
    email              text NOT NULL,
    password_hash      text NOT NULL,
    totp_secret        bytea NOT NULL,
    attempts           int NOT NULL DEFAULT 0,
    expires_at         timestamptz NOT NULL
);

CREATE TABLE sessions (
    id_hash                 bytea PRIMARY KEY,
    user_id                 uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at              timestamptz NOT NULL DEFAULT now(),
    last_seen_at            timestamptz NOT NULL DEFAULT now(),
    expires_at              timestamptz NOT NULL,
    ip                      text NOT NULL DEFAULT '',
    user_agent              text NOT NULL DEFAULT '',
    revoked_at              timestamptz,
    csrf_hash               bytea NOT NULL DEFAULT ''::bytea
);
CREATE INDEX sessions_user_idx ON sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE login_challenges (
    hash       bytea PRIMARY KEY,
    user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);

INSERT INTO roles (name, description, permissions, requires_totp) VALUES
 ('Owner', 'Everything, including users, tokens, settings and the vault.', ARRAY[
   'node.read','node.write','link.write','credential.read','credential.write','credential.reveal','vault.admin','discovery.run','discovery.review',
   'hypervisor.sync','catalog.write','import','export','audit.read','status.read','metrics.read','users.read','users.write','tokens.manage','settings.read','settings.write'], true),
 ('Operator', 'Edit the inventory, run scans, store and reveal credentials. No users, tokens or settings.', ARRAY[
   'node.read','node.write','link.write','credential.read','credential.write','credential.reveal','discovery.run','discovery.review',
   'hypervisor.sync','catalog.write','import','export','audit.read','status.read','metrics.read','users.read','settings.read'], true),
 ('Viewer', 'Read only.', ARRAY['node.read','credential.read','export','audit.read','status.read','metrics.read','settings.read'], false);

-- +goose Down
DROP TABLE login_challenges, sessions, setup_pending, setup_tokens, recovery_codes, role_assignments, users, roles, orgs;
