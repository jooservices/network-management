-- +goose Up
-- Only values that differ from the built-in default are stored; a missing row means "use the default".
CREATE TABLE settings (
    org_id     uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    key        text NOT NULL,
    value      jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by text NOT NULL DEFAULT '',
    PRIMARY KEY (org_id, key)
);

-- +goose Down
DROP TABLE settings;
