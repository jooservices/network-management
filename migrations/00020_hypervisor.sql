-- +goose Up
CREATE TABLE hypervisor_connections (
    id               uuid PRIMARY KEY,
    name             text NOT NULL,
    type             text NOT NULL CHECK (type IN ('esxi','vcenter','truenas','synology','virtualbox','lab')),
    endpoint         text NOT NULL,
    credential_id    uuid,                                   -- a vault credential; read through the broker only
    tls_mode         text NOT NULL DEFAULT 'verify' CHECK (tls_mode IN ('verify','pin','skip')),
    tls_pin          text NOT NULL DEFAULT '',
    interval_minutes int NOT NULL DEFAULT 5 CHECK (interval_minutes BETWEEN 1 AND 60),
    enabled          boolean NOT NULL DEFAULT true,
    host_node_id     uuid REFERENCES nodes(id) ON DELETE SET NULL,
    last_sync_at     timestamptz,
    last_status      text NOT NULL DEFAULT 'never' CHECK (last_status IN ('never','ok','failed')),
    last_duration_ms int NOT NULL DEFAULT 0,
    last_vm_count    int NOT NULL DEFAULT 0,
    last_error       text NOT NULL DEFAULT '',
    version          int NOT NULL DEFAULT 1,
    created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX hypervisor_connections_name ON hypervisor_connections (lower(name));

-- Which node stands for which VM of which connection. The external id is the hypervisor's own id, so renames do not duplicate.
CREATE TABLE hypervisor_vms (
    connection_id uuid NOT NULL REFERENCES hypervisor_connections(id) ON DELETE CASCADE,
    external_id   text NOT NULL,
    node_id       uuid NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    name          text NOT NULL,
    power         text NOT NULL DEFAULT '',
    first_seen_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at  timestamptz NOT NULL DEFAULT now(),
    missing_since timestamptz,
    PRIMARY KEY (connection_id, external_id)
);
CREATE INDEX hypervisor_vms_node ON hypervisor_vms (node_id);

CREATE TABLE hypervisor_syncs (
    id            bigserial PRIMARY KEY,
    connection_id uuid NOT NULL REFERENCES hypervisor_connections(id) ON DELETE CASCADE,
    started_at    timestamptz NOT NULL,
    finished_at   timestamptz,
    status        text NOT NULL DEFAULT 'running' CHECK (status IN ('running','ok','failed')),
    vms_seen      int NOT NULL DEFAULT 0,
    created       int NOT NULL DEFAULT 0,
    updated       int NOT NULL DEFAULT 0,
    missing       int NOT NULL DEFAULT 0,
    error         text NOT NULL DEFAULT '',
    trigger       text NOT NULL DEFAULT 'schedule'
);
CREATE INDEX hypervisor_syncs_conn ON hypervisor_syncs (connection_id, started_at DESC);

UPDATE roles SET permissions = array_append(permissions, 'hypervisor.manage') WHERE name = 'Owner' AND NOT 'hypervisor.manage' = ANY(permissions);

-- +goose Down
UPDATE roles SET permissions = array_remove(permissions, 'hypervisor.manage');
DROP TABLE hypervisor_syncs, hypervisor_vms, hypervisor_connections;
