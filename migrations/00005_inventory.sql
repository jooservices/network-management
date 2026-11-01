-- +goose Up
CREATE TABLE zones (
    id          uuid PRIMARY KEY,
    name        text NOT NULL,
    color       text NOT NULL DEFAULT '#64748b',
    description text NOT NULL DEFAULT '',
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX zones_name_idx ON zones (lower(name));

CREATE TABLE locations (
    id         uuid PRIMARY KEY,
    parent_id  uuid REFERENCES locations(id) ON DELETE RESTRICT,
    kind       text NOT NULL CHECK (kind IN ('site','room','rack')),
    name       text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX locations_name_idx ON locations (COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));

CREATE TABLE subnets (
    id         uuid PRIMARY KEY,
    cidr       cidr NOT NULL UNIQUE,
    vlan_id    int CHECK (vlan_id BETWEEN 1 AND 4094),
    vlan_name  text NOT NULL DEFAULT '',
    gateway    inet,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- Node types are data. fields is the list of extra fields a node of this type can carry:
-- [{"key":"poe_budget_w","label":"PoE budget (W)","type":"number","required":false}]
CREATE TABLE node_types (
    id      text PRIMARY KEY,
    label   text NOT NULL,
    icon    text NOT NULL DEFAULT 'other',
    fields  jsonb NOT NULL DEFAULT '[]',
    builtin boolean NOT NULL DEFAULT false
);

CREATE TABLE nodes (
    id              uuid PRIMARY KEY,
    name            text NOT NULL,
    type_id         text NOT NULL REFERENCES node_types(id),
    zone_id         uuid NOT NULL REFERENCES zones(id),
    location_id     uuid REFERENCES locations(id) ON DELETE SET NULL,
    vendor          text NOT NULL DEFAULT '',
    series          text NOT NULL DEFAULT '',
    model           text NOT NULL DEFAULT '',
    platform        text NOT NULL DEFAULT '',
    serial          text NOT NULL DEFAULT '',
    firmware        text NOT NULL DEFAULT '',
    asset_tag       text NOT NULL DEFAULT '',
    notes           text NOT NULL DEFAULT '',
    tags            text[] NOT NULL DEFAULT '{}',
    status          text NOT NULL DEFAULT 'unknown' CHECK (status IN ('online','degraded','offline','unknown','maintenance')),
    flags           text[] NOT NULL DEFAULT '{}',
    origin          text NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual','discovery','hypervisor','import')),
    identity_locked boolean NOT NULL DEFAULT false,
    provenance      jsonb NOT NULL DEFAULT '{}',
    custom          jsonb NOT NULL DEFAULT '{}',
    host_id         uuid REFERENCES nodes(id) ON DELETE SET NULL,
    vm_state        text NOT NULL DEFAULT '',
    pos_x           double precision,
    pos_y           double precision,
    version         int NOT NULL DEFAULT 1,
    archived_at     timestamptz,
    first_seen_at   timestamptz NOT NULL DEFAULT now(),
    last_seen_at    timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX nodes_name_zone_idx ON nodes (zone_id, lower(name)) WHERE archived_at IS NULL;
CREATE UNIQUE INDEX nodes_serial_idx ON nodes (lower(vendor), serial) WHERE serial <> '' AND archived_at IS NULL;
CREATE INDEX nodes_type_idx ON nodes (type_id) WHERE archived_at IS NULL;
CREATE INDEX nodes_status_idx ON nodes (status) WHERE archived_at IS NULL;
CREATE INDEX nodes_host_idx ON nodes (host_id) WHERE host_id IS NOT NULL;
CREATE INDEX nodes_tags_idx ON nodes USING gin (tags);

CREATE TABLE node_ips (
    node_id    uuid NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    ip         inet NOT NULL,
    is_primary boolean NOT NULL DEFAULT false,
    PRIMARY KEY (node_id, ip)
);
CREATE INDEX node_ips_ip_idx ON node_ips (ip);

CREATE TABLE interfaces (
    id       uuid PRIMARY KEY,
    node_id  uuid NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    name     text NOT NULL,
    mac      macaddr,
    speed    text NOT NULL DEFAULT '',
    oper_up  boolean NOT NULL DEFAULT false,
    UNIQUE (node_id, name)
);
CREATE INDEX interfaces_mac_idx ON interfaces (mac);

CREATE TABLE node_services (
    node_id uuid NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    port    int NOT NULL CHECK (port BETWEEN 1 AND 65535),
    proto   text NOT NULL DEFAULT 'tcp' CHECK (proto IN ('tcp','udp')),
    name    text NOT NULL DEFAULT '',
    state   text NOT NULL DEFAULT 'open',
    PRIMARY KEY (node_id, port, proto)
);

CREATE TABLE links (
    id         uuid PRIMARY KEY,
    a_node     uuid NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    b_node     uuid NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    a_port     text NOT NULL DEFAULT '',
    b_port     text NOT NULL DEFAULT '',
    speed      text NOT NULL DEFAULT '',
    kind       text NOT NULL DEFAULT 'manual' CHECK (kind IN ('lldp','fdb','manual','hypervisor')),
    confidence real NOT NULL DEFAULT 1 CHECK (confidence BETWEEN 0 AND 1),
    confirmed  boolean NOT NULL DEFAULT true,
    locked     boolean NOT NULL DEFAULT false,
    hidden     boolean NOT NULL DEFAULT false,
    down       boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (a_node <> b_node)
);
-- the same two ports are one link whichever end is written first
CREATE UNIQUE INDEX links_pair_idx ON links (LEAST(a_node, b_node), GREATEST(a_node, b_node), (CASE WHEN a_node < b_node THEN a_port ELSE b_port END), (CASE WHEN a_node < b_node THEN b_port ELSE a_port END));

CREATE TABLE saved_views (
    id         uuid PRIMARY KEY,
    user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name       text NOT NULL,
    filters    jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, name)
);

INSERT INTO zones (id, name, description) VALUES ('00000000-0000-7000-8000-000000000001', 'Unassigned', 'Devices that are not in a zone yet.');
INSERT INTO node_types (id, label, icon, builtin, fields) VALUES
 ('router', 'Router / firewall', 'router', true, '[{"key":"wan_count","label":"WAN ports","type":"number","required":false}]'),
 ('switch', 'Switch', 'switch', true, '[{"key":"port_count","label":"Ports","type":"number","required":false},{"key":"poe_budget_w","label":"PoE budget (W)","type":"number","required":false}]'),
 ('nas', 'NAS / storage', 'nas', true, '[{"key":"capacity_tb","label":"Capacity (TB)","type":"number","required":false}]'),
 ('server', 'Server', 'server', true, '[{"key":"os","label":"Operating system","type":"text","required":false}]'),
 ('hypervisor', 'Hypervisor host', 'hypervisor', true, '[{"key":"cpu_cores","label":"CPU cores","type":"number","required":false},{"key":"memory_gb","label":"Memory (GB)","type":"number","required":false}]'),
 ('vm', 'Virtual machine', 'vm', true, '[{"key":"vcpus","label":"vCPUs","type":"number","required":false},{"key":"memory_gb","label":"Memory (GB)","type":"number","required":false}]'),
 ('ap', 'Access point', 'ap', true, '[{"key":"ssid","label":"SSID","type":"text","required":false}]'),
 ('ups', 'UPS', 'ups', true, '[{"key":"runtime_min","label":"Runtime (min)","type":"number","required":false}]'),
 ('printer', 'Printer', 'printer', true, '[]'),
 ('workstation', 'Workstation', 'workstation', true, '[]'),
 ('other', 'Other device', 'other', true, '[]');

-- Deleting a node for good is an Owner action.
UPDATE roles SET permissions = array_append(permissions, 'node.delete') WHERE name = 'Owner';

-- +goose Down
UPDATE roles SET permissions = array_remove(permissions, 'node.delete') WHERE name = 'Owner';
DROP TABLE saved_views, links, node_services, interfaces, node_ips, nodes, node_types, subnets, locations, zones;
