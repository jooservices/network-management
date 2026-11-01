-- +goose Up
CREATE TABLE topology_layouts (
    id         uuid PRIMARY KEY,
    name       text NOT NULL UNIQUE,
    positions  jsonb NOT NULL DEFAULT '{}',
    created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (jsonb_typeof(positions) = 'object')
);
CREATE INDEX topology_layouts_created_by_idx ON topology_layouts (created_by, created_at DESC);

-- +goose Down
DROP TABLE topology_layouts;
