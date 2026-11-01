-- +goose Up
CREATE TABLE api_tokens (
    id           uuid PRIMARY KEY,
    org_id       uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name         text NOT NULL,
    prefix       text NOT NULL,                 -- first characters of the token, to recognise it in lists
    hash         bytea NOT NULL UNIQUE,         -- sha-256 of the full token; the token itself is shown once and never stored
    permissions  text[] NOT NULL,
    scope        jsonb NOT NULL DEFAULT '{}',   -- {"zone":"Servers"} limits the token to one zone
    expires_at   timestamptz,                   -- NULL = never (Owners only)
    last_used_at timestamptz,
    last_used_ip text NOT NULL DEFAULT '',
    revoked_at   timestamptz,
    revoked_by   text NOT NULL DEFAULT '',
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX api_tokens_user ON api_tokens (user_id, created_at DESC);

UPDATE roles SET permissions = array_append(permissions, 'tokens.manage') WHERE name = 'Operator' AND NOT 'tokens.manage' = ANY(permissions);

-- +goose Down
UPDATE roles SET permissions = array_remove(permissions, 'tokens.manage') WHERE name = 'Operator';
DROP TABLE api_tokens;
