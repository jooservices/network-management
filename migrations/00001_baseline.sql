-- +goose Up
-- Baseline: a small key/value table the service uses for facts about itself (for example the schema generation).
CREATE TABLE app_meta (
    key        text PRIMARY KEY,
    value      text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO app_meta (key, value) VALUES ('schema_generation', '1');

-- +goose Down
DROP TABLE app_meta;
