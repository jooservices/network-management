-- +goose Up
-- Background jobs (queue) and recurring schedules. See internal/platform/jobs.
CREATE TABLE jobs (
    id               uuid PRIMARY KEY,
    kind             text NOT NULL,
    payload          jsonb NOT NULL DEFAULT '{}',
    state            text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','succeeded','failed','dead','cancelled')),
    priority         int NOT NULL DEFAULT 0,
    attempts         int NOT NULL DEFAULT 0,
    max_attempts     int NOT NULL DEFAULT 3,
    run_at           timestamptz NOT NULL DEFAULT now(),
    lease_owner      text,
    lease_until      timestamptz,
    cancel_requested boolean NOT NULL DEFAULT false,
    progress_pct     int NOT NULL DEFAULT 0 CHECK (progress_pct BETWEEN 0 AND 100),
    progress_msg     text NOT NULL DEFAULT '',
    last_error       text NOT NULL DEFAULT '',
    created_by       text NOT NULL DEFAULT '',
    created_at       timestamptz NOT NULL DEFAULT now(),
    started_at       timestamptz,
    finished_at      timestamptz
);
CREATE INDEX jobs_claim_idx ON jobs (priority DESC, run_at) WHERE state = 'queued';
CREATE INDEX jobs_lease_idx ON jobs (lease_until) WHERE state = 'running';
CREATE INDEX jobs_kind_idx ON jobs (kind, created_at DESC);

CREATE TABLE schedules (
    name         text PRIMARY KEY,
    job_kind     text NOT NULL,
    payload      jsonb NOT NULL DEFAULT '{}',
    every_secs   int NOT NULL CHECK (every_secs >= 1),
    enabled      boolean NOT NULL DEFAULT true,
    next_run_at  timestamptz NOT NULL DEFAULT now(),
    last_run_at  timestamptz,
    last_job_id  uuid REFERENCES jobs(id) ON DELETE SET NULL,
    description  text NOT NULL DEFAULT ''
);

-- +goose Down
DROP TABLE schedules;
DROP TABLE jobs;
