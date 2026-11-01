-- +goose Up
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;

-- Lower-case, accent-free text for searching. Wrapped so it can be used in an index.
-- +goose StatementBegin
CREATE FUNCTION nm_norm(t text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT lower(public.unaccent('public.unaccent'::regdictionary, coalesce(t, ''))) $$;
-- +goose StatementEnd

-- Pack rows are shared (org_id NULL, source 'pack'); local rows belong to one organisation (source 'local', slug starts with local/).
CREATE TABLE catalog_vendors (
    id           uuid PRIMARY KEY,
    org_id       uuid REFERENCES orgs(id) ON DELETE CASCADE,
    source       text NOT NULL CHECK (source IN ('pack','local')),
    slug         text NOT NULL,
    name         text NOT NULL,
    aliases      text[] NOT NULL DEFAULT '{}',
    pack_version text NOT NULL DEFAULT '',
    needs_review boolean NOT NULL DEFAULT false,
    retired_at   timestamptz,
    name_norm    text NOT NULL,
    aliases_norm text[] NOT NULL DEFAULT '{}',
    search       text NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    CHECK ((source = 'pack' AND org_id IS NULL) OR (source = 'local' AND org_id IS NOT NULL))
);
CREATE UNIQUE INDEX catalog_vendors_slug ON catalog_vendors (source, coalesce(org_id, '00000000-0000-0000-0000-000000000000'), slug);
CREATE INDEX catalog_vendors_trgm ON catalog_vendors USING gin (search public.gin_trgm_ops);

CREATE TABLE catalog_platforms (
    id           uuid PRIMARY KEY,
    org_id       uuid REFERENCES orgs(id) ON DELETE CASCADE,
    source       text NOT NULL CHECK (source IN ('pack','local')),
    slug         text NOT NULL,
    vendor_id    uuid REFERENCES catalog_vendors(id) ON DELETE SET NULL,
    name         text NOT NULL,
    aliases      text[] NOT NULL DEFAULT '{}',
    pack_version text NOT NULL DEFAULT '',
    needs_review boolean NOT NULL DEFAULT false,
    retired_at   timestamptz,
    name_norm    text NOT NULL,
    aliases_norm text[] NOT NULL DEFAULT '{}',
    search       text NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    CHECK ((source = 'pack' AND org_id IS NULL) OR (source = 'local' AND org_id IS NOT NULL))
);
CREATE UNIQUE INDEX catalog_platforms_slug ON catalog_platforms (source, coalesce(org_id, '00000000-0000-0000-0000-000000000000'), slug);
CREATE INDEX catalog_platforms_trgm ON catalog_platforms USING gin (search public.gin_trgm_ops);

CREATE TABLE catalog_series (
    id           uuid PRIMARY KEY,
    org_id       uuid REFERENCES orgs(id) ON DELETE CASCADE,
    source       text NOT NULL CHECK (source IN ('pack','local')),
    slug         text NOT NULL,
    vendor_id    uuid NOT NULL REFERENCES catalog_vendors(id) ON DELETE CASCADE,
    name         text NOT NULL,
    aliases      text[] NOT NULL DEFAULT '{}',
    pack_version text NOT NULL DEFAULT '',
    needs_review boolean NOT NULL DEFAULT false,
    retired_at   timestamptz,
    name_norm    text NOT NULL,
    aliases_norm text[] NOT NULL DEFAULT '{}',
    search       text NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    CHECK ((source = 'pack' AND org_id IS NULL) OR (source = 'local' AND org_id IS NOT NULL))
);
CREATE UNIQUE INDEX catalog_series_slug ON catalog_series (source, coalesce(org_id, '00000000-0000-0000-0000-000000000000'), slug);
CREATE INDEX catalog_series_trgm ON catalog_series USING gin (search public.gin_trgm_ops);

CREATE TABLE catalog_models (
    id                 uuid PRIMARY KEY,
    org_id             uuid REFERENCES orgs(id) ON DELETE CASCADE,
    source             text NOT NULL CHECK (source IN ('pack','local')),
    slug               text NOT NULL,
    vendor_id          uuid NOT NULL REFERENCES catalog_vendors(id) ON DELETE CASCADE,
    series_id          uuid REFERENCES catalog_series(id) ON DELETE SET NULL,
    default_platform_id uuid REFERENCES catalog_platforms(id) ON DELETE SET NULL,
    name               text NOT NULL,
    aliases            text[] NOT NULL DEFAULT '{}',
    category           text NOT NULL CHECK (category IN ('router','switch','firewall','ap','nas','hypervisor','server','mini-pc','ups','printer','iot','other')),
    form_factor        text NOT NULL DEFAULT '',
    ports              jsonb NOT NULL DEFAULT '[]',          -- [{"type":"RJ45","speed":"1G","count":8}]
    sysobjectid_prefixes text[] NOT NULL DEFAULT '{}',
    lldp_strings       text[] NOT NULL DEFAULT '{}',
    oui_hints          text[] NOT NULL DEFAULT '{}',
    image_ref          text NOT NULL DEFAULT '',
    pack_version       text NOT NULL DEFAULT '',
    needs_review       boolean NOT NULL DEFAULT false,
    retired_at         timestamptz,
    name_norm          text NOT NULL,
    aliases_norm       text[] NOT NULL DEFAULT '{}',
    search             text NOT NULL,
    created_at         timestamptz NOT NULL DEFAULT now(),
    CHECK ((source = 'pack' AND org_id IS NULL) OR (source = 'local' AND org_id IS NOT NULL))
);
CREATE UNIQUE INDEX catalog_models_slug ON catalog_models (source, coalesce(org_id, '00000000-0000-0000-0000-000000000000'), slug);
CREATE INDEX catalog_models_trgm ON catalog_models USING gin (search public.gin_trgm_ops);
CREATE INDEX catalog_models_vendor ON catalog_models (vendor_id, series_id);

UPDATE roles SET permissions = array_append(permissions, 'catalog.read') WHERE NOT 'catalog.read' = ANY(permissions);

-- +goose Down
DROP TABLE catalog_models, catalog_series, catalog_platforms, catalog_vendors;
DROP FUNCTION nm_norm(text);
UPDATE roles SET permissions = array_remove(permissions, 'catalog.read');
