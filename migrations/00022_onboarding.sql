-- +goose Up
CREATE TABLE onboarding_state (
    org_id              uuid PRIMARY KEY REFERENCES orgs(id) ON DELETE CASCADE,
    dismissed           boolean NOT NULL DEFAULT false,
    hypervisors_skipped boolean NOT NULL DEFAULT false
);

-- +goose Down
DROP TABLE onboarding_state;
