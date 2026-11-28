-- +goose Up
-- Responses of POST requests that carried an Idempotency-Key, kept 24 hours so a retry gets the same answer (JOONETM-582).
-- response is the sealed (envelope-encrypted) status, headers and body: some answers hold secrets, and a database dump must not show them.
CREATE TABLE idempotency_keys (
    actor       text        NOT NULL,
    key         text        NOT NULL,
    org_id      uuid        REFERENCES orgs(id) ON DELETE CASCADE,
    method      text        NOT NULL,
    path        text        NOT NULL,
    body_sha256 bytea       NOT NULL,
    state       text        NOT NULL CHECK (state IN ('in_progress', 'completed')),
    status      integer,
    response    bytea,
    created_at  timestamptz NOT NULL,
    expires_at  timestamptz NOT NULL,
    PRIMARY KEY (actor, key),
    CHECK ((state = 'completed') = (response IS NOT NULL))
);
CREATE INDEX idempotency_keys_expires_idx ON idempotency_keys (expires_at);

-- +goose Down
DROP TABLE idempotency_keys;
