-- +goose Up
-- Scan targets, their runs, per-host outcomes, the review queue and fingerprint rules.
-- A target belongs to one zone (empty means the seeded Unassigned zone, filled in by the service).

CREATE TABLE discovery_targets (
    id                     uuid PRIMARY KEY,
    name                   text NOT NULL,
    zone_id                uuid REFERENCES zones(id),
    cidrs                  text[] NOT NULL,
    excludes               text[] NOT NULL DEFAULT '{}',
    methods                jsonb NOT NULL DEFAULT '{}',
    tcp_ports              int[] NOT NULL DEFAULT '{}',
    credential_profile_ids text[] NOT NULL DEFAULT '{}',
    schedule_kind          text NOT NULL DEFAULT 'interval' CHECK (schedule_kind IN ('interval', 'cron')),
    every_minutes          int CHECK (every_minutes IS NULL OR every_minutes BETWEEN 5 AND 10080),
    cron                   text NOT NULL DEFAULT '',
    enabled                boolean NOT NULL DEFAULT true,
    max_concurrent         int NOT NULL DEFAULT 64 CHECK (max_concurrent BETWEEN 1 AND 256),
    packets_per_second     int NOT NULL DEFAULT 200 CHECK (packets_per_second BETWEEN 1 AND 1000),
    timeout_ms             int NOT NULL DEFAULT 2000 CHECK (timeout_ms BETWEEN 500 AND 30000),
    icmp_retries           int NOT NULL DEFAULT 1 CHECK (icmp_retries BETWEEN 0 AND 5),
    next_run_at            timestamptz,
    version                int NOT NULL DEFAULT 1,
    created_at             timestamptz NOT NULL DEFAULT now(),
    updated_at             timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX discovery_targets_name_idx ON discovery_targets (lower(name));

CREATE TABLE discovery_runs (
    id                  uuid PRIMARY KEY,
    target_id           uuid REFERENCES discovery_targets(id) ON DELETE SET NULL,
    state               text NOT NULL CHECK (state IN ('queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted')),
    trigger             text NOT NULL, -- user id, token id, "schedule" or "probe"
    started_at          timestamptz,
    finished_at         timestamptz,
    hosts_alive         int NOT NULL DEFAULT 0,
    hosts_new           int NOT NULL DEFAULT 0,
    hosts_updated       int NOT NULL DEFAULT 0,
    hosts_queued        int NOT NULL DEFAULT 0,
    hosts_unrecognised  int NOT NULL DEFAULT 0,
    hosts_ignored       int NOT NULL DEFAULT 0,
    hosts_errors        int NOT NULL DEFAULT 0,
    warnings            text[] NOT NULL DEFAULT '{}',
    error               text NOT NULL DEFAULT '',
    cancel_requested    boolean NOT NULL DEFAULT false,
    created_at          timestamptz NOT NULL DEFAULT now()
);
-- One active scan per target. Probe runs have no target and are not limited by this index.
CREATE UNIQUE INDEX discovery_runs_one_active ON discovery_runs (target_id)
    WHERE state IN ('queued', 'running') AND target_id IS NOT NULL;
CREATE INDEX discovery_runs_target_idx ON discovery_runs (target_id, created_at DESC);

CREATE TABLE discovery_host_outcomes (
    id         uuid PRIMARY KEY,
    run_id     uuid NOT NULL REFERENCES discovery_runs(id) ON DELETE CASCADE,
    ip         text NOT NULL,
    mac        text NOT NULL DEFAULT '',
    outcome    text NOT NULL CHECK (outcome IN ('created', 'updated', 'queued', 'ignored', 'failed')),
    error_code text NOT NULL DEFAULT '',
    node_id    uuid,
    detail     jsonb NOT NULL DEFAULT '{}',
    UNIQUE (run_id, ip)
);

-- Review queue. One row per address; tab is unrecognised, suggested, conflicts or ignored.
CREATE TABLE discovery_candidates (
    id              uuid PRIMARY KEY,
    ip              text NOT NULL,
    mac             text NOT NULL DEFAULT '',
    name_guess      text NOT NULL DEFAULT '',
    zone_id         uuid REFERENCES zones(id) ON DELETE SET NULL,
    tab             text NOT NULL CHECK (tab IN ('unrecognised', 'suggested', 'conflicts', 'ignored')),
    vendor_slug     text NOT NULL DEFAULT '',
    series_slug     text NOT NULL DEFAULT '',
    model_slug      text NOT NULL DEFAULT '',
    platform_slug   text NOT NULL DEFAULT '',
    vendor_name     text NOT NULL DEFAULT '',
    series_name     text NOT NULL DEFAULT '',
    model_name      text NOT NULL DEFAULT '',
    platform_name   text NOT NULL DEFAULT '',
    category        text NOT NULL DEFAULT '',
    confidence      int NOT NULL DEFAULT 0 CHECK (confidence BETWEEN 0 AND 100),
    firmware        text NOT NULL DEFAULT '',
    serial          text NOT NULL DEFAULT '',
    evidence        jsonb NOT NULL DEFAULT '[]',
    observation     jsonb NOT NULL DEFAULT '{}',
    conflict_reason text NOT NULL DEFAULT '',
    match_node_id   uuid,
    run_id          uuid REFERENCES discovery_runs(id) ON DELETE SET NULL,
    first_seen_at   timestamptz NOT NULL DEFAULT now(),
    last_seen_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (ip)
);
CREATE INDEX discovery_candidates_tab_idx ON discovery_candidates (tab, last_seen_at DESC);

-- Ignore is by IP or by MAC and outlives a single candidate row.
CREATE TABLE discovery_ignores (
    id         uuid PRIMARY KEY,
    kind       text NOT NULL CHECK (kind IN ('ip', 'mac')),
    value      text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (kind, value)
);

-- Fingerprint rules. Pack rows are replaced from the embedded rule set; local rows are edited by people.
CREATE TABLE discovery_rules (
    id         uuid PRIMARY KEY,
    source     text NOT NULL CHECK (source IN ('pack', 'local')),
    slug       text NOT NULL UNIQUE,
    weight     int NOT NULL CHECK (weight BETWEEN 1 AND 100),
    match      jsonb NOT NULL,
    output     jsonb NOT NULL,
    enabled    boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- Closing an address keeps the row and records when it moved away (DHCP).
ALTER TABLE node_ips ADD COLUMN last_seen_at timestamptz;

-- discovery.run is already on Owner and Operator from the identity seed. Add the read/manage split.
UPDATE roles SET permissions = array_append(permissions, 'discovery.read')
    WHERE name IN ('Owner', 'Operator', 'Viewer') AND NOT 'discovery.read' = ANY(permissions);
UPDATE roles SET permissions = array_append(permissions, 'discovery.manage')
    WHERE name IN ('Owner', 'Operator') AND NOT 'discovery.manage' = ANY(permissions);
UPDATE roles SET permissions = array_append(permissions, 'discovery.run')
    WHERE name IN ('Owner', 'Operator') AND NOT 'discovery.run' = ANY(permissions);

-- +goose Down
-- discovery.run stays: the identity seed already granted it to Owner and Operator.
UPDATE roles SET permissions = array_remove(permissions, 'discovery.manage') WHERE name IN ('Owner', 'Operator');
UPDATE roles SET permissions = array_remove(permissions, 'discovery.read') WHERE name IN ('Owner', 'Operator', 'Viewer');
ALTER TABLE node_ips DROP COLUMN last_seen_at;
DROP TABLE discovery_rules, discovery_ignores, discovery_candidates, discovery_host_outcomes, discovery_runs, discovery_targets;
