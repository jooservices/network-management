/* Shared core: sample lab data, state, permissions, audit, actions, scan and sync simulation. */
(function () {
  'use strict';
  const NM = window.NM;
  const T = NM.NOW, MIN = 60000, HOUR = 3600000, DAY = 86400000;

  NM.STATUS = {
    online: { label: 'Online', cls: 'ok', icon: 'check' },
    degraded: { label: 'Degraded', cls: 'warn', icon: 'alert' },
    offline: { label: 'Offline', cls: 'bad', icon: 'x' },
    unknown: { label: 'Unknown', cls: 'muted', icon: 'info' },
    maintenance: { label: 'Maintenance', cls: 'info', icon: 'settings' },
  };
  NM.TYPES = {
    router: 'Router / firewall', switch: 'Switch', nas: 'NAS / storage', server: 'Server', hypervisor: 'Hypervisor host', vm: 'Virtual machine',
    ap: 'Access point', ups: 'UPS', printer: 'Printer', workstation: 'Workstation', other: 'Other device',
  };
  NM.CATALOG = {
    DrayTek: { Vigor: { '3912S': { type: 'router', platform: 'DrayOS' }, '2927': { type: 'router', platform: 'DrayOS' }, '2865': { type: 'router', platform: 'DrayOS' } } },
    Cambium: { cnMatrix: { 'EX2028-P': { type: 'switch', platform: 'cnMatrix OS' }, 'EX2052-P': { type: 'switch', platform: 'cnMatrix OS' } } },
    Synology: { DiskStation: { 'DS925+': { type: 'nas', platform: 'DSM 7.2' }, 'DS220+': { type: 'nas', platform: 'DSM 7.2' } } },
    AOOSTAR: { WTR: { 'WTR Pro': { type: 'nas', platform: 'TrueNAS SCALE' } } },
    VMware: { ESXi: { '8.0': { type: 'hypervisor', platform: 'ESXi 8.0' }, '7.0': { type: 'hypervisor', platform: 'ESXi 7.0' } } },
    APC: { 'Smart-UPS': { 'SMT1500': { type: 'ups', platform: 'APC firmware' } } },
    HP: { LaserJet: { 'M404dn': { type: 'printer', platform: 'HP firmware' } } },
    Ubiquiti: { UniFi: { 'U6 Pro': { type: 'ap', platform: 'UniFi OS' }, 'U6 Lite': { type: 'ap', platform: 'UniFi OS' } } },
    'Raspberry Pi': { '4': { 'Model B': { type: 'server', platform: 'Debian 12' } } },
  };
  NM.ZONES = ['Lab LAN', 'Workstations', 'Servers', 'Remote'];
  NM.VLANS = { '10.99.1': { id: 10, name: 'Infrastructure' }, '10.99.2': { id: 20, name: 'Workstations' }, '10.99.3': { id: 30, name: 'IoT' }, '10.99.10': { id: 100, name: 'Servers' }, '10.98.1': { id: 200, name: 'Remote' } };
  NM.subnetOf = (ip) => (ip ? ip.split('.').slice(0, 3).join('.') : '');

  const ROLE_ACTIONS = {
    Owner: ['*'],
    Operator: ['node.write', 'link.write', 'cred.write', 'cred.reveal', 'scan.run', 'review.decide', 'import', 'export', 'vmsync.run', 'catalog.write'],
    Viewer: ['export'],
  };
  const ACTION_LABEL = {
    'node.write': 'change devices', 'link.write': 'change links', 'cred.write': 'change credentials', 'cred.reveal': 'reveal secrets', 'scan.run': 'run scans',
    'review.decide': 'decide on discovered devices', import: 'import data', export: 'export data', 'vmsync.run': 'run VM sync', 'catalog.write': 'edit the catalog',
    'users.write': 'manage users', 'tokens.write': 'manage API tokens', 'settings.write': 'change settings',
  };
  NM.can = (action) => { const r = NM.state.role; const a = ROLE_ACTIONS[r] || []; return a.includes('*') || a.includes(action); };
  NM.hint = (action) => (NM.can(action) ? '' : 'Your role (' + NM.state.role + ') cannot ' + (ACTION_LABEL[action] || action) + '. Ask an Owner.');
  NM.guard = (action, fn) => { if (NM.can(action)) return fn(); NM.ui && NM.ui.toast(NM.hint(action), 'warn'); };

  // ---------- seed
  function mkNode(o) {
    const n = Object.assign({
      id: '', name: '', type: 'other', vendor: '', series: '', model: '', platform: '', ips: [], mac: '', serial: '', zone: 'Lab LAN',
      status: 'online', flags: [], tags: [], hostId: null, site: 'Home lab', room: '', rack: '', archived: false, locked: false, notes: '',
      source: 'manual', provenance: {}, vmState: null, firstSeen: T - 40 * DAY, lastSeen: T - 2 * MIN, pos: null,
    }, o);
    n.ips = n.ips.slice();
    return n;
  }
  const MACS = (i) => '02:99:' + ['a1', 'b2', 'c3', 'd4', 'e5', 'f6'][i % 6] + ':' + (10 + i).toString(16).padStart(2, '0') + ':' + (40 + i * 3).toString(16).padStart(2, '0') + ':' + (90 - i).toString(16).padStart(2, '0');
  function seedNodes() {
    const a = [
      { name: 'sim-vigor3912s', type: 'router', vendor: 'DrayTek', series: 'Vigor', model: '3912S', platform: 'DrayOS 4.4.7', ips: ['10.99.1.1', '10.99.10.1'], rack: 'Rack A', room: 'Server room', tags: ['core', 'edge'], serial: 'DT3912-0001' },
      { name: 'sim-cnmatrix-ex2028p', type: 'switch', vendor: 'Cambium', series: 'cnMatrix', model: 'EX2028-P', platform: 'cnMatrix OS', ips: ['10.99.1.2'], rack: 'Rack A', room: 'Server room', tags: ['core', 'poe'], serial: 'CB2028-4412' },
      { name: 'sim-switch-generic', type: 'switch', vendor: '', series: '', model: '', platform: '', ips: ['10.99.1.3'], rack: 'Rack A', room: 'Server room', tags: ['unrecognised'], status: 'online', notes: 'Generic switch. LLDP, FDB and ARP only; not identified by the catalog.' },
      { name: 'sim-ds925', type: 'nas', vendor: 'Synology', series: 'DiskStation', model: 'DS925+', platform: 'DSM 7.2', ips: ['10.99.1.4'], rack: 'Rack A', room: 'Server room', tags: ['storage', 'backup'], serial: 'SY925-7781' },
      { name: 'sim-truenas', type: 'nas', vendor: 'AOOSTAR', series: 'WTR', model: 'WTR Pro', platform: 'TrueNAS SCALE', ips: ['10.99.1.7'], rack: 'Rack A', room: 'Server room', tags: ['storage'] },
      { name: 'sim-ups', type: 'ups', vendor: 'APC', series: 'Smart-UPS', model: 'SMT1500', platform: 'APC firmware', ips: ['10.99.1.20'], rack: 'Rack A', room: 'Server room', tags: ['power'] },
      { name: 'sim-win-ws-01', type: 'workstation', vendor: '', series: '', model: '', platform: 'Windows 11', ips: ['10.99.2.10'], zone: 'Workstations', room: 'Office', tags: ['staff'] },
      { name: 'sim-printer', type: 'printer', vendor: 'HP', series: 'LaserJet', model: 'M404dn', platform: 'HP firmware', ips: ['10.99.2.30'], zone: 'Workstations', room: 'Office', status: 'degraded', tags: ['office'], notes: 'Toner low reported over SNMP.' },
      { name: 'sim-plain-01', type: 'other', vendor: '', series: '', model: '', platform: '', ips: ['10.99.2.50'], zone: 'Workstations', room: 'Office', status: 'unknown', tags: ['unidentified'], notes: 'Responds to ping only. No identity.' },
      { name: 'sim-esxi-01', type: 'hypervisor', vendor: 'VMware', series: 'ESXi', model: '8.0', platform: 'ESXi 8.0', ips: ['10.99.10.2'], zone: 'Servers', rack: 'Rack B', room: 'Server room', tags: ['hypervisor'] },
      { name: 'sim-esxi-02', type: 'hypervisor', vendor: 'VMware', series: 'ESXi', model: '8.0', platform: 'ESXi 8.0', ips: [], zone: 'Servers', rack: 'Rack B', room: 'Server room', status: 'maintenance', tags: ['hypervisor', 'migration-target'], notes: 'Migration target. No address assigned yet.' },
      { name: 'sim-vcsim', type: 'server', vendor: 'VMware', series: '', model: '', platform: 'vCenter API endpoint', ips: ['10.99.10.3'], zone: 'Servers', tags: ['api'] },
      { name: 'sim-linux-01', type: 'server', vendor: '', series: '', model: '', platform: 'Ubuntu 24.04', ips: ['10.99.10.10'], zone: 'Servers', rack: 'Rack B', room: 'Server room', tags: ['monitoring'] },
      { name: 'sim-vm-db-01', type: 'vm', platform: 'Ubuntu 24.04', ips: ['10.99.10.21'], zone: 'Servers', hostId: 'n10', tags: ['mariadb'], vmState: 'running', source: 'vm-sync' },
      { name: 'sim-vm-db-02', type: 'vm', platform: 'Ubuntu 24.04', ips: ['10.99.10.22'], zone: 'Servers', hostId: 'n10', tags: ['postgres'], vmState: 'running', source: 'vm-sync' },
      { name: 'sim-vm-monitor-01', type: 'vm', platform: 'Ubuntu 24.04', ips: ['10.99.10.23'], zone: 'Servers', hostId: 'n10', tags: ['monitoring'], vmState: 'running', source: 'vm-sync' },
      { name: 'sim-vm-web-01', type: 'vm', platform: 'Ubuntu 24.04', ips: ['10.99.10.24'], zone: 'Servers', hostId: 'n10', tags: ['web'], vmState: 'running', source: 'vm-sync' },
      { name: 'sim-vm-app-01', type: 'vm', platform: 'Ubuntu 24.04', ips: ['10.99.10.25'], zone: 'Servers', hostId: 'n10', tags: ['redis', 'rabbitmq'], vmState: 'running', source: 'vm-sync' },
      { name: 'sim-vm-old-01', type: 'vm', platform: 'Ubuntu 22.04', ips: ['10.99.10.26'], zone: 'Servers', hostId: 'n10', tags: ['legacy'], vmState: 'powered-off', status: 'offline', source: 'vm-sync', lastSeen: T - 19 * DAY },
      { name: 'sim-vbox-01', type: 'server', vendor: '', series: '', model: '', platform: 'Linux + VirtualBox', ips: ['10.99.10.30'], zone: 'Servers', tags: ['virtualbox'], notes: 'Hosts 3 guests, synced read-only over SSH.' },
      { name: 'sim-snmpd-v3matrix', type: 'server', vendor: '', series: '', model: '', platform: 'net-snmp (SNMPv3 test agent)', ips: ['10.99.10.50'], zone: 'Servers', tags: ['test'] },
      { name: 'sim-rpi-jump-01', type: 'server', vendor: 'Raspberry Pi', series: '4', model: 'Model B', platform: 'Debian 12', ips: ['10.98.1.10'], zone: 'Remote', site: 'Remote site', room: 'Closet', tags: ['jump-host'] },
      { name: 'sim-rpi-jump-02', type: 'server', vendor: 'Raspberry Pi', series: '4', model: 'Model B', platform: 'Debian 12', ips: ['10.98.1.11'], zone: 'Remote', site: 'Remote site', room: 'Closet', status: 'degraded', flags: ['flapping'], tags: ['jump-host'], lastSeen: T - 9 * MIN },
    ];
    return a.map((o, i) => mkNode(Object.assign({ id: 'n' + (i + 1), mac: o.ips.length ? MACS(i) : '' }, o)));
  }
  const L = (id, a, b, ap, bp, speed, kind, conf, extra) => Object.assign({ id: 'l' + id, a, b, aPort: ap, bPort: bp, speed, kind, conf: conf == null ? 1 : conf, hidden: false, locked: false, confirmed: kind !== 'fdb', down: false }, extra || {});
  function seedLinks() {
    return [
      L(1, 'n1', 'n2', 'lan1', 'port1', '10G', 'lldp'), L(2, 'n2', 'n3', 'port2', 'ge1', '1G', 'lldp'), L(3, 'n2', 'n4', 'port3', 'eth0', '1G', 'lldp'),
      L(4, 'n2', 'n5', 'port4', 'eno1', '2.5G', 'lldp'), L(5, 'n2', 'n6', 'port5', 'nic', '100M', 'fdb', 0.74), L(6, 'n2', 'n10', 'port9', 'vmnic0', '10G', 'lldp'),
      L(7, 'n2', 'n11', 'port10', 'vmnic0', '10G', 'lldp', 1, { down: true }), L(8, 'n2', 'n13', 'port11', 'ens1', '1G', 'lldp'), L(9, 'n2', 'n20', 'port12', 'eth0', '1G', 'fdb', 0.81),
      L(10, 'n2', 'n21', 'port13', 'eth0', '1G', 'fdb', 0.66), L(11, 'n3', 'n7', 'ge3', 'Ethernet', '1G', 'fdb', 0.88), L(12, 'n3', 'n8', 'ge4', 'eth0', '100M', 'fdb', 0.79),
      L(13, 'n3', 'n9', 'ge5', 'eth0', '100M', 'fdb', 0.58), L(14, 'n10', 'n12', 'vnet0', 'eth0', 'virtual', 'hypervisor', 1), L(15, 'n1', 'n22', 'wan2', 'eth0', 'VPN', 'manual', 1, { locked: true }),
      L(16, 'n1', 'n23', 'wan3', 'eth0', 'VPN', 'manual', 1),
    ].concat([14, 15, 16, 17, 18, 19].map((nid, i) => L(20 + i, 'n10', 'n' + nid, 'vSwitch0', 'vnic0', 'virtual', 'hypervisor', 1)));
  }
  function seedCreds() {
    const mk = (id, nodeId, label, kind, user, secret, ageDays, profile) => ({ id: 'c' + id, nodeId, label, kind, username: user, secret, profile: profile || '', updated: T - ageDays * DAY, versions: [{ v: 1, at: T - (ageDays + 120) * DAY, by: 'Viet Vu' }, { v: 2, at: T - ageDays * DAY, by: 'Viet Vu' }], lastRevealed: null });
    return [
      mk(1, 'n1', 'Admin SSH', 'ssh', 'admin', 'lab-only-DrAy!4471', 130), mk(2, 'n1', 'Web admin', 'web', 'admin', 'lab-only-W3bAdm#92', 130), mk(3, 'n2', 'Switch SSH', 'ssh', 'admin', 'lab-only-cnMx$208', 40),
      mk(4, 'n2', 'SNMPv3 monitor', 'snmp-v3', 'nm-monitor', 'lab-only-Snmp3~auth', 12, 'snmp-v3-readonly'), mk(5, 'n4', 'DSM admin', 'web', 'admin', 'lab-only-Dsm&7781', 95),
      mk(6, 'n10', 'ESXi root', 'api', 'root', 'lab-only-Esx!8001', 210), mk(7, 'n13', 'Linux SSH', 'ssh', 'ops', 'lab-only-Ubnt24#55', 33), mk(8, 'n5', 'TrueNAS API key', 'api', 'api', 'lab-only-Tn-key-0b7f', 77),
    ];
  }
  function seedProfiles() {
    return [
      { id: 'p1', name: 'snmp-v3-readonly', kind: 'SNMP v3', scope: 'All zones', order: 1, user: 'nm-monitor', auth: 'SHA-256', priv: 'AES-128' },
      { id: 'p2', name: 'snmp-v2c-public', kind: 'SNMP v2c', scope: 'Workstations', order: 2, user: 'community', auth: '-', priv: '-' },
      { id: 'p3', name: 'ssh-ops', kind: 'SSH', scope: 'Servers', order: 3, user: 'ops', auth: 'key', priv: '-' },
      { id: 'p4', name: 'esxi-api', kind: 'Hypervisor API', scope: 'Servers', order: 4, user: 'root', auth: 'password', priv: '-' },
    ];
  }
  const FIND = (id, ip, mac, host, ev, guess, conf, state, extra) => Object.assign({ id: 'f' + id, ip, mac, host, evidence: ev, guess, conf, state, decision: null, matchNode: null }, extra || {});
  NM.FINDING_POOL = () => [
    FIND(1, '10.99.3.10', 'f0:9f:c2:11:aa:01', 'unifi-ap-01', ['ICMP reply 1 ms', 'ARP entry', 'OUI Ubiquiti Inc.', 'HTTP title "UniFi OS"', 'TLS cert CN=unifi-ap-01'], { vendor: 'Ubiquiti', series: 'UniFi', model: 'U6 Pro', platform: 'UniFi OS', type: 'ap' }, 0.96, 'new'),
    FIND(2, '10.99.3.12', 'c0:56:e3:7d:12:02', 'cam-lobby', ['ICMP reply 3 ms', 'ARP entry', 'OUI Hikvision', 'HTTP title "Network Camera"'], { vendor: 'Hikvision', series: 'DS-2CD', model: '', platform: '', type: 'other' }, 0.62, 'new'),
    FIND(3, '10.99.3.15', '3c:71:bf:55:90:03', '', ['ICMP reply 8 ms', 'ARP entry', 'OUI Espressif Inc.', 'HTTP title "ESPHome"'], { vendor: '', series: '', model: '', platform: '', type: 'other' }, 0.35, 'new'),
    FIND(4, '10.99.2.30', MACS(7), 'sim-printer', ['ICMP reply 2 ms', 'ARP entry', 'SNMP sysName sim-printer', 'MAC matches existing node'], { vendor: 'HP', series: 'LaserJet', model: 'M404dn', platform: 'HP firmware', type: 'printer' }, 0.98, 'matches', { matchNode: 'n8' }),
    FIND(5, '10.99.2.50', 'b8:27:eb:90:21:05', 'plain-host', ['ICMP reply 1 ms', 'ARP entry', 'OUI Raspberry Pi Trading', 'SSH banner OpenSSH_9.2 Debian'], { vendor: 'Raspberry Pi', series: '4', model: 'Model B', platform: 'Debian 12', type: 'server' }, 0.71, 'conflict', { matchNode: 'n9', conflict: 'Same address as sim-plain-01 but a different MAC address.' }),
    FIND(6, '10.99.3.30', 'dc:a6:32:44:0f:06', 'rpi-sensor-01', ['ICMP reply 4 ms', 'ARP entry', 'OUI Raspberry Pi Trading', 'SSH banner OpenSSH_9.2 Debian'], { vendor: 'Raspberry Pi', series: '4', model: 'Model B', platform: 'Debian 12', type: 'server' }, 0.88, 'new'),
    FIND(7, '10.99.3.31', '00:11:32:aa:55:07', 'ds220', ['ICMP reply 2 ms', 'ARP entry', 'SNMP sysDescr "Synology DS220+"', 'OUI Synology Inc.'], { vendor: 'Synology', series: 'DiskStation', model: 'DS220+', platform: 'DSM 7.2', type: 'nas' }, 0.91, 'new'),
  ];
  const AUD = (ago, actor, action, target, detail) => ({ id: 'a' + Math.random().toString(36).slice(2, 8), t: T - ago, actor, action, target, detail });
  function seedAudit() {
    return [
      AUD(3 * DAY, 'Viet Vu', 'node.create', 'sim-vigor3912s', 'Imported from sample lab seed'), AUD(2 * DAY + 3 * HOUR, 'Viet Vu', 'credential.reveal', 'Vigor router, Admin SSH', 'Reason: firmware check'),
      AUD(26 * HOUR, 'System', 'scan.run', 'Lab LAN 10.99.1.0/24', '23 hosts seen, 0 new'), AUD(20 * HOUR, 'Sam Okafor', 'link.confirm', 'sim-cnmatrix-ex2028p port5 - sim-ups', 'Confirmed by operator'),
      AUD(9 * HOUR, 'System', 'vmsync.run', 'vCenter sim-vcsim', '6 VMs, 1 powered off'), AUD(5 * HOUR, 'Viet Vu', 'user.invite', 'Priya Nair', 'Role Viewer, scope zone Workstations'),
      AUD(95 * MIN, 'System', 'status.change', 'sim-rpi-jump-02', 'online to degraded (flapping)'), AUD(40 * MIN, 'Sam Okafor', 'node.update', 'sim-printer', 'Changed tags'),
    ].sort((x, y) => y.t - x.t);
  }
  function seed() {
    return {
      v: 3, setupDone: false, signedIn: false, role: 'Owner', session: { name: 'Viet Vu', email: 'jooservices@gmail.com' }, org: { name: 'JOO Lab', tz: 'UTC' },
      nodes: [], links: [], creds: seedCreds(), profiles: seedProfiles(), audit: [], findings: [], runs: [], views: [], seq: 100,
      targets: [
        { id: 't1', cidr: '10.99.1.0/24', name: 'Lab LAN', schedule: 'Every 6 hours', rate: 'Normal', enabled: true, lastRun: T - 26 * HOUR },
        { id: 't2', cidr: '10.99.10.0/24', name: 'Servers', schedule: 'Every 6 hours', rate: 'Gentle', enabled: true, lastRun: T - 26 * HOUR },
        { id: 't3', cidr: '10.99.3.0/24', name: 'IoT (new range)', schedule: 'Manual only', rate: 'Gentle', enabled: true, lastRun: null },
      ],
      connections: [
        { id: 'h1', name: 'vCenter sim-vcsim', type: 'VMware vCenter', host: '10.99.10.3', status: 'connected', lastSync: T - 9 * HOUR, vms: 6, cred: 'c6' },
        { id: 'h2', name: 'TrueNAS sim-truenas', type: 'TrueNAS', host: '10.99.1.7', status: 'connected', lastSync: T - 9 * HOUR, vms: 0, cred: 'c8' },
        { id: 'h3', name: 'Synology sim-ds925', type: 'Synology', host: '10.99.1.4', status: 'error', lastSync: T - 3 * DAY, vms: 0, cred: 'c5', error: 'Authentication failed (HTTP 401). Check the credential.' },
        { id: 'h4', name: 'VirtualBox sim-vbox-01', type: 'VirtualBox (SSH)', host: '10.99.10.30', status: 'connected', lastSync: T - 9 * HOUR, vms: 3, cred: 'c7' },
      ],
      users: [
        { id: 'u1', name: 'Viet Vu', email: 'jooservices@gmail.com', role: 'Owner', scope: 'All', status: 'active', totp: true, last: T - 5 * MIN },
        { id: 'u2', name: 'Sam Okafor', email: 'sam@example.test', role: 'Operator', scope: 'Zone: Servers', status: 'active', totp: true, last: T - 2 * HOUR },
        { id: 'u3', name: 'Priya Nair', email: 'priya@example.test', role: 'Viewer', scope: 'Zone: Workstations', status: 'invited', totp: false, last: null },
      ],
      tokens: [
        { id: 'k1', name: 'grafana-readonly', scopes: 'read', expires: T + 200 * DAY, lastUsed: T - 3 * MIN, revoked: false, prefix: 'nmt_7f3a' },
        { id: 'k2', name: 'ansible-sync', scopes: 'read, write inventory', expires: T + 30 * DAY, lastUsed: T - 4 * DAY, revoked: false, prefix: 'nmt_91bc' },
      ],
      settings: { org: 'JOO Lab', tz: 'UTC', statusInterval: 60, pingTimeout: 2, degradedLatency: 150, flapCount: 4, retentionDays: 90, requireTotp: true, sessionMinutes: 60, jobsPaused: false },
      jobs: [
        { id: 'j1', name: 'Status checker', every: '1 min', last: T - 1 * MIN, state: 'ok' }, { id: 'j2', name: 'Scheduled discovery', every: '6 h', last: T - 4 * HOUR, state: 'ok' },
        { id: 'j3', name: 'VM sync', every: '1 h', last: T - 9 * HOUR, state: 'error' }, { id: 'j4', name: 'Retention cleanup', every: '24 h', last: T - 5 * HOUR, state: 'ok' },
      ],
      checklist: { loaded: false, range: false, scanned: false, reviewed: false, topology: false },
      maint: [{ id: 'm1', nodeId: 'n11', until: T + 2 * DAY, reason: 'ESXi 8.0 U3 patching' }],
    };
  }
  const KEY = 'nm-demo-state-v3-' + (document.title || 'demo');
  NM.loadSample = (st) => { st.nodes = seedNodes(); st.links = seedLinks(); st.audit = seedAudit(); st.findings = []; st.runs = [{ id: 'r1', target: 'Lab LAN 10.99.1.0/24', at: T - 26 * HOUR, found: 23, fresh: 0, state: 'done' }, { id: 'r2', target: 'Servers 10.99.10.0/24', at: T - 26 * HOUR, found: 12, fresh: 0, state: 'done' }]; st.checklist.loaded = true; };
  NM.seedForReview = (st) => {
    NM.loadSample(st); st.setupDone = true; st.signedIn = true; st.auth = { email: st.session.email, password: 'password' };
    st.findings = NM.FINDING_POOL(); st.runs.unshift({ id: 'r-seed', target: 'IoT (new range) 10.99.3.0/24', at: T - 25 * MIN, found: st.findings.length, fresh: st.findings.length, state: 'done' });
    const t3 = st.targets.find((x) => x.id === 't3'); if (t3) t3.lastRun = T - 25 * MIN;
    st.audit.unshift({ id: 'a-seed1', t: T - 25 * MIN, actor: 'System', action: 'scan.run', target: '10.99.3.0/24', detail: st.findings.length + ' hosts found' });
    st.checklist.range = true; st.checklist.scanned = true;
  };
  NM.init = () => {
    let st = null;
    const raw = NM.store.sget(KEY);
    if (raw) { try { st = JSON.parse(raw); if (st.v !== 3) st = null; } catch (e) { st = null; } }
    NM.state = st || seed();
    // Opens ready to review: signed in, sample lab loaded, one scan already waiting in the review queue. Add ?setup to see the first-run wizard instead.
    if (!st && !/[?&]setup/.test(location.search)) { NM.seedForReview(NM.state); }
    NM.layout(false);
  };
  let saveT = 0;
  NM.save = () => { clearTimeout(saveT); saveT = setTimeout(() => NM.store.sset(KEY, JSON.stringify(NM.state)), 80); };
  NM.reset = () => { NM.store.sdel(KEY); location.hash = ''; location.reload(); };
  NM.change = (what) => { NM.save(); NM.emit('change', what || 'all'); };

  // ---------- queries
  NM.node = (id) => NM.state.nodes.find((n) => n.id === id);
  NM.nodes = () => NM.state.nodes.filter((n) => !n.archived);
  NM.linksOf = (id) => NM.state.links.filter((l) => !l.hidden && (l.a === id || l.b === id));
  NM.neighbours = (id) => NM.linksOf(id).map((l) => ({ link: l, node: NM.node(l.a === id ? l.b : l.a), port: l.a === id ? l.aPort : l.bPort, remote: l.a === id ? l.bPort : l.aPort })).filter((x) => x.node && !x.node.archived);
  NM.credsOf = (id) => NM.state.creds.filter((c) => c.nodeId === id);
  NM.identity = (n) => [n.vendor, n.series, n.model].filter(Boolean).join(' ') || 'Not identified';
  NM.problems = () => {
    const out = [];
    NM.nodes().forEach((n) => {
      if (n.status === 'offline' && n.vmState !== 'powered-off') out.push({ sev: 3, node: n, text: 'Offline since ' + NM.ago(n.lastSeen) });
      else if (n.status === 'offline') out.push({ sev: 1, node: n, text: 'Powered off for ' + NM.ago(n.lastSeen).replace(' ago', '') });
      if (n.status === 'degraded') out.push({ sev: 2, node: n, text: n.flags.includes('flapping') ? 'Flapping: ' + (n.notes || 'status changes repeatedly') : (n.notes || 'Degraded') });
      if (n.status === 'unknown') out.push({ sev: 1, node: n, text: 'Status unknown; no probe answers' });
    });
    NM.state.links.filter((l) => l.down && !l.hidden).forEach((l) => out.push({ sev: 3, link: l, node: NM.node(l.b), text: 'Link down: ' + NM.node(l.a).name + ' to ' + NM.node(l.b).name }));
    NM.state.creds.forEach((c) => { const d = Math.round((T - c.updated) / DAY); if (d > 90) out.push({ sev: 1, node: NM.node(c.nodeId), cred: c, text: 'Credential "' + c.label + '" not rotated for ' + d + ' days' }); });
    return out.sort((a, b) => b.sev - a.sev);
  };
  NM.summary = () => { const c = { online: 0, degraded: 0, offline: 0, unknown: 0, maintenance: 0 }; NM.nodes().forEach((n) => c[n.status]++); return c; };

  // deterministic metrics + history
  NM.series = (id, metric, n, base) => {
    const r = NM.rng(NM.hash(id + metric)); const out = []; let v = (base == null ? 30 + r() * 40 : base);
    for (let i = 0; i < n; i++) { v += (r() - 0.5) * 12; v = Math.max(3, Math.min(97, v)); out.push(Math.round(v * 10) / 10); }
    return out;
  };
  NM.history = (node, days) => {
    const r = NM.rng(NM.hash(node.id + 'hist')); const segs = []; let t = T - days * DAY, st = 'online';
    while (t < T) {
      let len = (0.5 + r() * 2.5) * DAY; if (t + len > T) len = T - t;
      segs.push({ from: t, to: t + len, state: st }); t += len;
      st = node.status === 'offline' && t + 1.2 * DAY > T ? 'offline' : r() > 0.78 ? 'degraded' : r() > 0.94 ? 'offline' : 'online';
      if (st !== 'online' && r() > 0.3) { const l2 = Math.min(r() * 5 * HOUR + 10 * MIN, T - t); if (l2 > 0) { segs.push({ from: t, to: t + l2, state: st }); t += l2; st = 'online'; } }
    }
    if (node.status !== 'online' && segs.length) { const s = segs[segs.length - 1]; s.state = node.status; }
    const tot = segs.reduce((s, x) => s + (x.to - x.from), 0), up = segs.filter((x) => x.state === 'online').reduce((s, x) => s + (x.to - x.from), 0);
    return { segs, uptime: Math.round((up / tot) * 1000) / 10, from: T - days * DAY };
  };
  NM.ifaces = (n) => {
    const nb = NM.neighbours(n.id);
    const names = { router: ['wan1', 'wan2', 'wan3', 'lan1', 'lan2'], switch: ['port1', 'port2', 'port3', 'port4'], nas: ['eth0', 'eth1'], hypervisor: ['vmnic0', 'vmnic1'], server: ['eth0'], vm: ['vnic0'], ups: ['nic'], printer: ['eth0'], workstation: ['Ethernet'], ap: ['eth0'], other: ['eth0'] }[n.type] || ['eth0'];
    const used = new Set(nb.map((x) => x.port)); const all = Array.from(new Set(nb.map((x) => x.port).concat(names)));
    return all.map((nm, i) => { const x = nb.find((q) => q.port === nm); return { name: nm, mac: n.mac ? n.mac.slice(0, -2) + (10 + i).toString(16).padStart(2, '0') : '', ip: i === 0 && n.ips[0] ? n.ips[0] : (n.ips[1] && i === 1 ? n.ips[1] : ''), speed: x ? x.link.speed : used.has(nm) ? '1G' : '-', up: x ? !x.link.down : false, peer: x ? x.node.name + ' ' + x.remote : '' }; });
  };
  NM.services = (n) => {
    const base = { router: [[22, 'tcp', 'ssh'], [443, 'tcp', 'https'], [161, 'udp', 'snmp']], switch: [[22, 'tcp', 'ssh'], [443, 'tcp', 'https'], [161, 'udp', 'snmp']], nas: [[22, 'tcp', 'ssh'], [443, 'tcp', 'https'], [445, 'tcp', 'smb'], [161, 'udp', 'snmp']], hypervisor: [[443, 'tcp', 'https'], [902, 'tcp', 'vmware-auth'], [22, 'tcp', 'ssh']], server: [[22, 'tcp', 'ssh'], [161, 'udp', 'snmp']], vm: [[22, 'tcp', 'ssh']], printer: [[80, 'tcp', 'http'], [9100, 'tcp', 'jetdirect'], [161, 'udp', 'snmp']], ups: [[80, 'tcp', 'http'], [161, 'udp', 'snmp']], workstation: [[3389, 'tcp', 'rdp'], [445, 'tcp', 'smb']], ap: [[22, 'tcp', 'ssh'], [443, 'tcp', 'https']], other: [] }[n.type] || [];
    const extra = []; if (n.tags.includes('mariadb')) extra.push([3306, 'tcp', 'mariadb']); if (n.tags.includes('postgres')) extra.push([5432, 'tcp', 'postgresql']); if (n.tags.includes('web')) extra.push([80, 'tcp', 'http'], [443, 'tcp', 'https']); if (n.tags.includes('redis')) extra.push([6379, 'tcp', 'redis']); if (n.tags.includes('rabbitmq')) extra.push([5672, 'tcp', 'amqp']); if (n.tags.includes('monitoring')) extra.push([9090, 'tcp', 'prometheus']);
    return base.concat(extra).map((s) => ({ port: s[0], proto: s[1], name: s[2], state: n.status === 'offline' ? 'unknown' : 'open' }));
  };
  NM.metricProfile = (n) => ({ router: ['CPU', 'Memory', 'WAN throughput', 'Sessions'], switch: ['CPU', 'Memory', 'PoE draw', 'Port errors'], nas: ['CPU', 'Memory', 'Volume used', 'Disk temperature'], hypervisor: ['CPU', 'Memory', 'Datastore used', 'VM count'], vm: ['CPU', 'Memory', 'Disk', 'Network'], ups: ['Battery', 'Load', 'Runtime', 'Input voltage'] }[n.type] || ['CPU', 'Memory', 'Disk', 'Network']);

  // ---------- layout: one block per zone, blocks in a 2-wide grid, so zones never overlap
  NM.layout = (force) => {
    const nodes = NM.nodes(); if (!nodes.length) return;
    if (!force && nodes.every((n) => n.pos)) return;
    const CW = 226, CH = 92, GX = 120, GY = 140; const order = { router: 0, switch: 1, nas: 2, ups: 3, hypervisor: 4, server: 5, vm: 6, ap: 7, workstation: 8, printer: 9, other: 10 };
    const zones = NM.ZONES.filter((z) => nodes.some((n) => n.zone === z));
    const blocks = zones.map((z) => { const mem = nodes.filter((n) => n.zone === z).sort((a, b) => (order[a.type] - order[b.type]) || a.name.localeCompare(b.name)); const cols = mem.length <= 2 ? mem.length : mem.length <= 4 ? 2 : 3; const rows = Math.ceil(mem.length / cols); return { mem, cols, rows, w: (cols - 1) * CW + 184, h: (rows - 1) * CH + 54 }; });
    let y = 60; for (let i = 0; i < blocks.length; i += 2) {
      const row = blocks.slice(i, i + 2); let x = 60;
      row.forEach((bl) => { bl.mem.forEach((n, k) => { n.pos = { x: x + 92 + (k % bl.cols) * CW, y: y + 27 + Math.floor(k / bl.cols) * CH }; }); x += bl.w + GX; });
      y += Math.max.apply(null, row.map((bl) => bl.h)) + GY;
    }
    NM.state.layoutAt = Date.now();
  };

  // ---------- audit + actions
  NM.audit = (action, target, detail) => { NM.state.audit.unshift({ id: NM.uid('a'), t: NM.NOW + (NM.state.seq++) * 1000, actor: NM.state.session.name, action, target, detail: detail || '' }); };
  const A = (NM.act = {});
  A.addNode = (d) => {
    const st = NM.state; const n = mkNode(Object.assign({ id: 'n' + st.seq++, source: 'manual', firstSeen: NM.NOW, lastSeen: NM.NOW, status: d.status || 'unknown' }, d));
    if (!n.mac && n.ips.length) n.mac = MACS(st.nodes.length + 3);
    const near = st.nodes.filter((x) => !x.archived && x.zone === n.zone && x.pos); const all = st.nodes.filter((x) => !x.archived && x.pos);
    let px, py; if (near.length) { px = Math.min.apply(null, near.map((q) => q.pos.x)); py = Math.max.apply(null, near.map((q) => q.pos.y)) + 92; } else { px = all.length ? Math.max.apply(null, all.map((q) => q.pos.x)) + 260 : 300; py = 120; }
    while (all.some((q) => Math.abs(q.pos.x - px) < 100 && Math.abs(q.pos.y - py) < 40)) px += 226;
    n.pos = { x: px, y: py }; st.nodes.push(n);
    NM.audit('node.create', n.name, NM.identity(n)); NM.change('nodes'); return n;
  };
  A.updateNode = (id, patch, msg) => { const n = NM.node(id); Object.assign(n, patch); NM.audit('node.update', n.name, msg || Object.keys(patch).join(', ')); NM.change('nodes'); return n; };
  A.archiveNode = (id) => { const n = NM.node(id); n.archived = true; NM.audit('node.archive', n.name, 'Archived; history kept'); NM.change('nodes'); };
  A.restoreNode = (id) => { const n = NM.node(id); n.archived = false; NM.audit('node.restore', n.name, ''); NM.change('nodes'); };
  A.addLink = (a, b, aPort, bPort, speed) => {
    const st = NM.state; if (a === b) return { err: 'A device cannot be linked to itself.' };
    if (st.links.some((l) => !l.hidden && ((l.a === a && l.b === b) || (l.a === b && l.b === a)) && l.aPort === aPort && l.bPort === bPort)) return { err: 'This link already exists.' };
    const l = { id: 'l' + st.seq++, a, b, aPort: aPort || 'eth0', bPort: bPort || 'eth0', speed: speed || '1G', kind: 'manual', conf: 1, hidden: false, locked: false, confirmed: true, down: false };
    st.links.push(l); NM.audit('link.create', NM.node(a).name + ' - ' + NM.node(b).name, aPort + ' / ' + bPort); NM.change('links'); return { link: l };
  };
  A.hideLink = (id) => { const l = NM.state.links.find((x) => x.id === id); if (l.locked) return { err: 'Locked links cannot be hidden. Unlock first.' }; l.hidden = true; NM.audit('link.hide', NM.node(l.a).name + ' - ' + NM.node(l.b).name, 'Hidden'); NM.change('links'); return {}; };
  A.confirmLink = (id) => { const l = NM.state.links.find((x) => x.id === id); l.confirmed = true; l.conf = 1; NM.audit('link.confirm', NM.node(l.a).name + ' - ' + NM.node(l.b).name, 'Confirmed by operator'); NM.change('links'); };
  A.lockLink = (id) => { const l = NM.state.links.find((x) => x.id === id); l.locked = !l.locked; NM.audit(l.locked ? 'link.lock' : 'link.unlock', NM.node(l.a).name + ' - ' + NM.node(l.b).name, ''); NM.change('links'); };
  A.setPos = (id, x, y) => { const n = NM.node(id); n.pos = { x: Math.round(x), y: Math.round(y) }; NM.save(); };

  A.addCred = (d) => { const c = Object.assign({ id: 'c' + NM.state.seq++, updated: NM.NOW, versions: [{ v: 1, at: NM.NOW, by: NM.state.session.name }], lastRevealed: null, profile: '' }, d); NM.state.creds.push(c); NM.audit('credential.create', NM.node(c.nodeId).name + ' / ' + c.label, 'Secret stored encrypted'); NM.change('creds'); return c; };
  A.updateCred = (id, d) => { const c = NM.state.creds.find((x) => x.id === id); const secretChanged = d.secret && d.secret !== c.secret; Object.assign(c, d); if (secretChanged) { c.updated = NM.NOW; c.versions.push({ v: c.versions.length + 1, at: NM.NOW, by: NM.state.session.name }); } NM.audit(secretChanged ? 'credential.rotate' : 'credential.update', NM.node(c.nodeId).name + ' / ' + c.label, secretChanged ? 'New version ' + c.versions.length : 'Metadata only'); NM.change('creds'); return c; };
  A.deleteCred = (id) => { const c = NM.state.creds.find((x) => x.id === id); NM.state.creds = NM.state.creds.filter((x) => x.id !== id); NM.audit('credential.delete', NM.node(c.nodeId).name + ' / ' + c.label, ''); NM.change('creds'); };
  A.reveal = (id, reason, totp) => {
    const c = NM.state.creds.find((x) => x.id === id);
    if (!reason || reason.trim().length < 5) return { err: 'Enter a reason of at least 5 characters.' };
    if (!/^\d{6}$/.test(totp || '')) return { err: 'Enter the 6-digit code from your authenticator app.' };
    if (totp !== '123456') return { err: 'That code is not valid. In this demo the code is 123456.' };
    c.lastRevealed = NM.NOW; NM.audit('credential.reveal', NM.node(c.nodeId).name + ' / ' + c.label, 'Reason: ' + reason.trim()); NM.change('creds'); return { secret: c.secret };
  };
  A.logCopy = (id) => { const c = NM.state.creds.find((x) => x.id === id); NM.audit('credential.copy', NM.node(c.nodeId).name + ' / ' + c.label, 'Copied to clipboard'); NM.change('audit'); };

  // targets
  A.addTarget = (d) => { const ok = /^\d{1,3}(\.\d{1,3}){3}\/(\d|[12]\d|3[0-2])$/.test(d.cidr); if (!ok) return { err: 'Use CIDR notation, for example 10.99.5.0/24.' }; const bits = +d.cidr.split('/')[1]; if (bits < 16) return { err: 'Ranges larger than a /16 are not allowed; split the range.' }; if (NM.state.targets.some((t) => t.cidr === d.cidr)) return { err: 'This range is already a scan target.' }; const t = Object.assign({ id: 't' + NM.state.seq++, enabled: true, lastRun: null }, d); NM.state.targets.push(t); NM.audit('target.create', d.cidr, d.schedule); NM.state.checklist.range = true; NM.change('targets'); return { target: t }; };
  A.removeTarget = (id) => { const t = NM.state.targets.find((x) => x.id === id); NM.state.targets = NM.state.targets.filter((x) => x.id !== id); NM.audit('target.delete', t.cidr, ''); NM.change('targets'); };
  A.toggleTarget = (id) => { const t = NM.state.targets.find((x) => x.id === id); t.enabled = !t.enabled; NM.audit('target.update', t.cidr, t.enabled ? 'Enabled' : 'Paused'); NM.change('targets'); };

  // scan simulation
  const SC = (NM.scan = { running: false, progress: 0, target: null, log: [], found: 0, timer: null });
  A.scanStart = (targetId) => {
    if (SC.running) return { err: 'A scan is already running.' };
    const t = NM.state.targets.find((x) => x.id === targetId); if (!t) return { err: 'Choose a target.' };
    if (!t.enabled) return { err: 'This target is paused. Resume it first.' };
    SC.running = true; SC.progress = 0; SC.target = t; SC.found = 0; SC.log = ['Scan started on ' + t.cidr]; SC.fresh = 0; SC.stage = 'Host discovery';
    const pool = t.cidr === '10.99.3.0/24' ? NM.FINDING_POOL().filter((f) => !NM.state.findings.some((x) => x.id === f.id)) : []; const total = NM.cfg.fast ? 1200 : 8000; const steps = 20; let i = 0;
    NM.audit('scan.run', t.cidr, 'Started'); NM.emit('scan', 'start');
    SC.timer = setInterval(() => {
      i++; SC.progress = Math.min(100, Math.round((i / steps) * 100));
      SC.stage = i < 6 ? 'Host discovery (ICMP, ARP)' : i < 12 ? 'SNMP and port probes' : i < 17 ? 'Fingerprinting' : 'Matching against inventory';
      const upto = Math.floor((i / steps) * pool.length); while (SC.found < upto) { const f = pool[SC.found]; NM.state.findings.push(f); SC.found++; SC.fresh++; SC.log.push('Found ' + f.ip + (f.host ? ' (' + f.host + ')' : '') + ' - ' + (f.conf >= 0.85 ? 'identified' : f.conf >= 0.5 ? 'low confidence' : 'unrecognised')); }
      if (i === 8) SC.log.push('SNMPv3 profile tried first, falling back to v2c where refused');
      NM.emit('scan', 'tick');
      if (i >= steps) A.scanFinish();
    }, total / steps);
    return {};
  };
  A.scanFinish = () => {
    clearInterval(SC.timer); const t = SC.target; SC.running = false; SC.progress = 100; t.lastRun = NM.NOW;
    NM.state.runs.unshift({ id: 'r' + NM.state.seq++, target: t.name + ' ' + t.cidr, at: NM.NOW, found: SC.found || (t.cidr === '10.99.3.0/24' ? 0 : 14), fresh: SC.fresh, state: 'done' });
    NM.audit('scan.run', t.cidr, SC.found + ' hosts found'); SC.log.push('Scan finished'); NM.state.checklist.scanned = true; NM.change('scan'); NM.emit('scan', 'done');
  };
  A.scanStop = () => { if (!SC.running) return; clearInterval(SC.timer); SC.running = false; SC.log.push('Scan stopped by user'); NM.state.runs.unshift({ id: 'r' + NM.state.seq++, target: SC.target.name + ' ' + SC.target.cidr, at: NM.NOW, found: SC.found, fresh: SC.fresh, state: 'stopped' }); NM.audit('scan.stop', SC.target.cidr, ''); NM.change('scan'); NM.emit('scan', 'done'); };

  // review queue
  NM.pending = () => NM.state.findings.filter((f) => !f.decision);
  A.accept = (id, overrides) => {
    const f = NM.state.findings.find((x) => x.id === id); const g = Object.assign({}, f.guess, overrides || {});
    const n = A.addNode({ name: g.name || f.host || ('host-' + f.ip.split('.').pop()), type: g.type || 'other', vendor: g.vendor, series: g.series, model: g.model, platform: g.platform, ips: [f.ip], mac: f.mac, zone: g.zone || 'Lab LAN', source: 'discovery', status: 'online', tags: ['discovered'], provenance: { identity: 'discovery ' + Math.round(f.conf * 100) + '%' } });
    f.decision = 'accepted'; f.nodeId = n.id; NM.audit('review.accept', n.name, 'Confidence ' + Math.round(f.conf * 100) + '%'); NM.state.checklist.reviewed = true; NM.change('review'); return n;
  };
  A.merge = (id, nodeId) => { const f = NM.state.findings.find((x) => x.id === id); const n = NM.node(nodeId); if (f.mac && !n.locked) n.mac = f.mac; if (!n.ips.includes(f.ip) && !n.locked) n.ips.push(f.ip); if (!n.vendor && f.guess.vendor && !n.locked) { n.vendor = f.guess.vendor; n.series = f.guess.series; n.model = f.guess.model; } n.lastSeen = NM.NOW; f.decision = 'merged'; f.nodeId = nodeId; NM.audit('review.merge', n.name, 'Merged ' + f.ip + (n.locked ? ' (identity lock respected)' : '')); NM.state.checklist.reviewed = true; NM.change('review'); return n; };
  A.ignore = (id) => { const f = NM.state.findings.find((x) => x.id === id); f.decision = 'ignored'; NM.audit('review.ignore', f.ip, 'Ignored'); NM.change('review'); };
  A.teach = (id, rule) => { const f = NM.state.findings.find((x) => x.id === id); f.guess = Object.assign({}, f.guess, rule); f.conf = 0.9; f.taught = true; NM.audit('rule.create', f.ip, 'Taught: ' + [rule.vendor, rule.series, rule.model].filter(Boolean).join(' ')); NM.change('review'); };
  A.undoDecision = (id) => { const f = NM.state.findings.find((x) => x.id === id); if (f.decision === 'accepted' && f.nodeId) { const n = NM.node(f.nodeId); if (n) n.archived = true; } f.decision = null; NM.audit('review.undo', f.ip, ''); NM.change('review'); };

  // identify by IP / hostname (instant)
  A.identify = (q) => {
    q = (q || '').trim(); if (!q) return { err: 'Enter an IP address or hostname.' };
    if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(q) && !/^[a-z0-9][a-z0-9.-]*$/i.test(q)) return { err: 'That does not look like an IP address or hostname.' };
    if (/^(\d{1,3}\.){3}\d{1,3}$/.test(q) && q.split('.').some((x) => +x > 255)) return { err: 'Each part of an IP address must be 0 to 255.' };
    const ex = NM.nodes().find((n) => n.ips.includes(q) || n.name === q); if (ex) return { exists: ex };
    const pool = NM.FINDING_POOL().find((f) => f.ip === q || f.host === q); if (pool) return { guess: pool.guess, conf: pool.conf, ip: pool.ip, mac: pool.mac, host: pool.host, evidence: pool.evidence };
    if (/\.250$|\.254$|unreach|dead/.test(q)) return { err: 'No answer from ' + q + ' (ICMP, ARP and TCP probes timed out). Check the address and that the host is on a scanned subnet.' };
    return { guess: { vendor: '', series: '', model: '', platform: 'Linux', type: 'server' }, conf: 0.42, ip: /^\d/.test(q) ? q : '10.99.3.99', mac: '02:11:22:33:44:55', host: /^\d/.test(q) ? '' : q, evidence: ['ICMP reply 5 ms', 'ARP entry', 'SSH banner OpenSSH_9.2'] };
  };

  // import
  const CSV_COLS = ['name', 'type', 'vendor', 'series', 'model', 'ip', 'mac', 'zone', 'tags'];
  A.parseImport = (text) => {
    text = (text || '').trim(); if (!text) return { err: 'Paste CSV or JSON, or choose a file.' };
    let rows = [];
    try {
      if (text[0] === '[' || text[0] === '{') { const j = JSON.parse(text); rows = (Array.isArray(j) ? j : j.nodes || []).map((o) => ({ name: o.name, type: o.type, vendor: o.vendor, series: o.series, model: o.model, ip: Array.isArray(o.ips) ? o.ips[0] : o.ip, mac: o.mac, zone: o.zone, tags: Array.isArray(o.tags) ? o.tags.join(';') : o.tags })); }
      else { const t = NM.csvParse(text); const hdr = t[0].map((x) => x.trim().toLowerCase()); if (!hdr.includes('name')) return { err: 'The first row must be a header that includes a "name" column. Expected: ' + CSV_COLS.join(', ') + '.' }; rows = t.slice(1).map((r) => { const o = {}; hdr.forEach((k, i) => (o[k] = (r[i] || '').trim())); return o; }); }
    } catch (e) { return { err: 'Could not read the data: ' + e.message }; }
    const seen = new Set(NM.nodes().map((n) => n.name)); const mine = new Set();
    const out = rows.map((r, i) => {
      const errs = []; const warn = [];
      if (!r.name) errs.push('name is required'); else if (seen.has(r.name)) warn.push('already exists, will be skipped'); else if (mine.has(r.name)) errs.push('duplicate name in file');
      if (r.name) mine.add(r.name);
      if (r.type && !NM.TYPES[r.type]) errs.push('unknown type "' + r.type + '"');
      if (r.ip && (!/^(\d{1,3}\.){3}\d{1,3}$/.test(r.ip) || r.ip.split('.').some((x) => +x > 255))) errs.push('invalid IP "' + r.ip + '"');
      if (r.mac && !/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(r.mac)) errs.push('invalid MAC "' + r.mac + '"');
      if (r.zone && !NM.ZONES.includes(r.zone)) warn.push('zone "' + r.zone + '" will be created');
      return { line: i + 2, data: r, errs, warn, skip: warn.some((w) => w.includes('skipped')) };
    });
    return { rows: out };
  };
  A.applyImport = (rows) => { let n = 0; rows.filter((r) => !r.errs.length && !r.skip).forEach((r) => { const d = r.data; if (d.zone && !NM.ZONES.includes(d.zone)) NM.ZONES.push(d.zone); A.addNode({ name: d.name, type: d.type || 'other', vendor: d.vendor || '', series: d.series || '', model: d.model || '', ips: d.ip ? [d.ip] : [], mac: d.mac || '', zone: d.zone || 'Lab LAN', tags: d.tags ? d.tags.split(/[;|]/).map((s) => s.trim()).filter(Boolean) : [], source: 'import' }); n++; }); NM.audit('import', n + ' devices', 'CSV/JSON import'); NM.change('nodes'); return n; };
  A.exportCSV = () => [CSV_COLS.join(',')].concat(NM.nodes().map((n) => [n.name, n.type, n.vendor, n.series, n.model, n.ips[0] || '', n.mac, n.zone, n.tags.join(';')].map(NM.csvEscape).join(','))).join('\n');
  A.exportJSON = () => JSON.stringify({ exported: new Date(NM.NOW).toISOString(), nodes: NM.nodes().map((n) => ({ name: n.name, type: n.type, vendor: n.vendor, series: n.series, model: n.model, platform: n.platform, ips: n.ips, mac: n.mac, zone: n.zone, tags: n.tags })), links: NM.state.links.filter((l) => !l.hidden).map((l) => ({ a: NM.node(l.a).name, b: NM.node(l.b).name, aPort: l.aPort, bPort: l.bPort, speed: l.speed, kind: l.kind })) }, null, 2);

  // VM sync
  A.syncNow = (id) => {
    const c = NM.state.connections.find((x) => x.id === id); if (!c) return { err: 'Unknown connection.' };
    if (c.status === 'error') return { err: c.error };
    const diff = { added: [], changed: [], removed: [] };
    if (c.type === 'VMware vCenter') { if (!NM.nodes().some((n) => n.name === 'sim-vm-test-01')) diff.added.push({ name: 'sim-vm-test-01', ip: '10.99.10.27', platform: 'Ubuntu 24.04', state: 'running' }); const o = NM.nodes().find((n) => n.name === 'sim-vm-web-01'); if (o && o.ips[0] === '10.99.10.24') diff.changed.push({ id: o.id, name: o.name, what: 'Memory 4 GB to 8 GB' }); const old = NM.nodes().find((n) => n.name === 'sim-vm-old-01'); if (old && !old.deletedFlag) diff.removed.push({ id: old.id, name: old.name, what: 'No longer on the host (deleted in vCenter)' }); }
    else if (c.type === 'VirtualBox (SSH)') { ['sim-vbox-guest-01', 'sim-vbox-guest-02', 'sim-vbox-guest-03'].forEach((nm, i) => { if (!NM.nodes().some((n) => n.name === nm)) diff.added.push({ name: nm, ip: '10.99.10.' + (40 + i), platform: 'Debian 12', state: i === 2 ? 'powered-off' : 'running' }); }); }
    c.pending = diff; c.lastSync = NM.NOW; NM.audit('vmsync.run', c.name, diff.added.length + ' new, ' + diff.changed.length + ' changed, ' + diff.removed.length + ' removed'); NM.change('vmsync'); return { diff };
  };
  A.applySync = (id) => {
    const c = NM.state.connections.find((x) => x.id === id); const d = c.pending; if (!d) return 0; const host = NM.nodes().find((n) => n.type === 'hypervisor' || n.name === 'sim-vbox-01');
    d.added.forEach((v) => A.addNode({ name: v.name, type: 'vm', platform: v.platform, ips: [v.ip], zone: 'Servers', hostId: c.type.startsWith('Virtual') ? 'n20' : 'n10', vmState: v.state, status: v.state === 'running' ? 'online' : 'offline', source: 'vm-sync', tags: ['synced'] }));
    d.added.forEach((v) => { const n = NM.nodes().find((x) => x.name === v.name); if (n) NM.state.links.push({ id: 'l' + NM.state.seq++, a: n.hostId, b: n.id, aPort: 'vSwitch0', bPort: 'vnic0', speed: 'virtual', kind: 'hypervisor', conf: 1, hidden: false, locked: false, confirmed: true, down: false }); });
    d.removed.forEach((v) => { const n = NM.node(v.id); n.vmState = 'deleted'; n.archived = true; });
    d.changed.forEach((v) => { NM.node(v.id).notes = v.what; });
    c.vms += d.added.length - d.removed.length; const n = d.added.length + d.changed.length + d.removed.length; c.pending = null; NM.audit('vmsync.apply', c.name, n + ' changes applied'); NM.layout(false); NM.change('vmsync'); void host; return n;
  };
  A.addConnection = (d) => { if (!d.name || !d.host) return { err: 'Name and host are required.' }; if (!/^[\w.-]+$/.test(d.host)) return { err: 'Host must be an address or hostname.' }; const c = Object.assign({ id: 'h' + NM.state.seq++, status: 'connected', lastSync: null, vms: 0 }, d); NM.state.connections.push(c); NM.audit('vmsync.connection', c.name, c.type); NM.change('vmsync'); return { c }; };
  A.retryConnection = (id) => { const c = NM.state.connections.find((x) => x.id === id); c.status = 'connected'; c.error = ''; c.lastSync = NM.NOW; NM.audit('vmsync.retry', c.name, 'Credential accepted'); NM.change('vmsync'); };

  // users / tokens / settings
  A.inviteUser = (d) => { if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email || '')) return { err: 'Enter a valid email address.' }; if (!d.name) return { err: 'Enter a name.' }; if (NM.state.users.some((u) => u.email.toLowerCase() === d.email.toLowerCase())) return { err: 'A user with this email already exists.' }; const u = Object.assign({ id: 'u' + NM.state.seq++, status: 'invited', totp: false, last: null }, d); NM.state.users.push(u); NM.audit('user.invite', u.name, 'Role ' + u.role + ', scope ' + u.scope); NM.change('users'); return { u }; };
  A.updateUser = (id, p) => { const u = NM.state.users.find((x) => x.id === id); if (u.id === 'u1' && (p.role && p.role !== 'Owner' || p.status === 'disabled')) return { err: 'The last Owner cannot be demoted or disabled.' }; Object.assign(u, p); NM.audit('user.update', u.name, Object.keys(p).join(', ')); NM.change('users'); return {}; };
  A.resetTotp = (id) => { const u = NM.state.users.find((x) => x.id === id); u.totp = false; NM.audit('user.totp-reset', u.name, 'Must enrol again'); NM.change('users'); };
  A.createToken = (d) => { if (!d.name) return { err: 'Enter a token name.' }; const days = +d.days; if (!days || days < 1 || days > 365) return { err: 'Expiry must be between 1 and 365 days.' }; const secret = 'nmt_' + Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 14); const k = { id: 'k' + NM.state.seq++, name: d.name, scopes: d.scopes, expires: NM.NOW + days * DAY, lastUsed: null, revoked: false, prefix: secret.slice(0, 8) }; NM.state.tokens.push(k); NM.audit('token.create', k.name, 'Scopes ' + k.scopes + ', ' + days + ' days'); NM.change('tokens'); return { k, secret }; };
  A.revokeToken = (id) => { const k = NM.state.tokens.find((x) => x.id === id); k.revoked = true; NM.audit('token.revoke', k.name, ''); NM.change('tokens'); };
  A.saveSettings = (p) => { const s = NM.state.settings; const bad = []; if (!(+p.statusInterval >= 10 && +p.statusInterval <= 3600)) bad.push('Status interval must be 10 to 3600 seconds.'); if (!(+p.degradedLatency >= 10)) bad.push('Degraded latency must be at least 10 ms.'); if (!(+p.retentionDays >= 7 && +p.retentionDays <= 3650)) bad.push('Retention must be 7 to 3650 days.'); if (!p.org || !p.org.trim()) bad.push('Organisation name is required.'); if (bad.length) return { err: bad.join(' ') }; Object.assign(s, p, { statusInterval: +p.statusInterval, degradedLatency: +p.degradedLatency, retentionDays: +p.retentionDays, pingTimeout: +p.pingTimeout, flapCount: +p.flapCount, sessionMinutes: +p.sessionMinutes }); NM.state.org.name = s.org; NM.audit('settings.update', 'Settings', 'Saved'); NM.change('settings'); return {}; };
  A.runJob = (id) => { const j = NM.state.jobs.find((x) => x.id === id); j.last = NM.NOW; j.state = 'ok'; NM.audit('job.run', j.name, 'Run now'); NM.change('jobs'); };
  A.addMaint = (d) => { NM.state.maint.push({ id: 'm' + NM.state.seq++, nodeId: d.nodeId, until: NM.NOW + d.hours * HOUR, reason: d.reason }); const n = NM.node(d.nodeId); n.status = 'maintenance'; NM.audit('maintenance.start', n.name, d.reason); NM.change('nodes'); };
  A.endMaint = (nodeId) => { NM.state.maint = NM.state.maint.filter((m) => m.nodeId !== nodeId); const n = NM.node(nodeId); n.status = 'online'; NM.audit('maintenance.end', n.name, ''); NM.change('nodes'); };

  // live updates (simulated). Flips a status now and then so the board feels alive.
  let liveT = 0; const liveSeq = [['n23', 'online'], ['n8', 'online'], ['n23', 'degraded'], ['n13', 'degraded'], ['n13', 'online'], ['n9', 'online']]; let li = 0;
  NM.live = {
    start() { if (!NM.cfg.live || liveT) return; liveT = setInterval(() => { if (!NM.state.signedIn || !NM.nodes().length) return; const [id, st] = liveSeq[li++ % liveSeq.length]; const n = NM.node(id); if (!n || n.status === 'maintenance') return; n.status = st; n.lastSeen = NM.NOW; if (st !== 'degraded') n.flags = []; else n.flags = ['flapping']; NM.audit('status.change', n.name, 'Now ' + NM.STATUS[st].label.toLowerCase()); NM.emit('live', n); NM.change('live'); }, 9000); },
    stop() { clearInterval(liveT); liveT = 0; },
  };
})();
