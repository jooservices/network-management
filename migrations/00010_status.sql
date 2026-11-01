-- +goose Up
-- Current state of every node as the checker sees it. nodes.status and nodes.flags are kept in step for the inventory list.
CREATE TABLE node_status (
    node_id       uuid PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE,
    memory        jsonb NOT NULL DEFAULT '{}',   -- state machine memory (confirmed state, streaks, flap changes)
    state         text NOT NULL DEFAULT 'unknown',
    flags         text[] NOT NULL DEFAULT '{}',
    reason        text NOT NULL DEFAULT 'never_checked',
    reason_detail text NOT NULL DEFAULT '',
    since         timestamptz NOT NULL DEFAULT now(),
    last_check_at timestamptz,
    next_check_at timestamptz NOT NULL DEFAULT now(),
    unhealthy     text NOT NULL DEFAULT '',      -- connector health signal ("Pool tank degraded"), empty when healthy
    power         text NOT NULL DEFAULT ''       -- on | off | suspended, from the hypervisor
);
CREATE INDEX node_status_due ON node_status (next_check_at);

-- Raw results of single checks (kept retention.check_results_days).
CREATE TABLE check_results (
    id         bigserial PRIMARY KEY,
    node_id    uuid NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    kind       text NOT NULL,
    port       int NOT NULL DEFAULT 0,
    ok         boolean NOT NULL,
    latency_ms double precision,
    reason     text NOT NULL DEFAULT '',
    at         timestamptz NOT NULL
);
CREATE INDEX check_results_node_at ON check_results (node_id, at DESC);

-- One row per period spent in a displayed state; ended_at is NULL for the current one (kept retention.status_events_days).
CREATE TABLE status_events (
    id         bigserial PRIMARY KEY,
    node_id    uuid NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    state      text NOT NULL,
    flags      text[] NOT NULL DEFAULT '{}',
    reason     text NOT NULL DEFAULT '',
    detail     text NOT NULL DEFAULT '',
    started_at timestamptz NOT NULL,
    ended_at   timestamptz
);
CREATE INDEX status_events_node ON status_events (node_id, started_at DESC);
CREATE UNIQUE INDEX status_events_open ON status_events (node_id) WHERE ended_at IS NULL;

-- Overrides of the default check set (the defaults are derived from the node, so only changes are stored).
CREATE TABLE node_checks (
    node_id          uuid NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    kind             text NOT NULL CHECK (kind IN ('icmp','tcp','snmp')),
    port             int NOT NULL DEFAULT 0,
    critical         boolean,
    interval_seconds int CHECK (interval_seconds BETWEEN 10 AND 600),
    disabled         boolean NOT NULL DEFAULT false,
    PRIMARY KEY (node_id, kind, port)
);

CREATE TABLE maintenance_windows (
    id               uuid PRIMARY KEY,
    scope_type       text NOT NULL CHECK (scope_type IN ('node','tag','zone')),
    scope_value      text NOT NULL,
    kind             text NOT NULL CHECK (kind IN ('once','recurring')),
    starts_at        timestamptz,
    ends_at          timestamptz,
    cron             text NOT NULL DEFAULT '',
    duration_minutes int,
    note             text NOT NULL DEFAULT '',
    created_by       text NOT NULL DEFAULT '',
    created_at       timestamptz NOT NULL DEFAULT now(),
    ended_early_at   timestamptz,
    CHECK ((kind = 'once' AND starts_at IS NOT NULL AND ends_at IS NOT NULL AND ends_at > starts_at)
        OR (kind = 'recurring' AND cron <> '' AND duration_minutes BETWEEN 1 AND 10080))
);

-- +goose Down
DROP TABLE maintenance_windows, node_checks, status_events, check_results, node_status;
