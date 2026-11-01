import type { DashboardSummary } from '@/features/dashboard/api'

function minutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString()
}

const ownerProblems: DashboardSummary['problems'] = [
  {
    node_id: 'sim-esxi-02',
    node_name: 'sim-esxi-02',
    severity: 'critical',
    message: 'Link down: sim-cnmatrix-ex2028p to sim-esxi-02',
    duration_seconds: 5 * 24 * 60 * 60,
    status: 'offline',
  },
  {
    node_id: 'sim-printer',
    node_name: 'sim-printer',
    severity: 'warning',
    message: 'Toner low reported over SNMP.',
    duration_seconds: 3 * 24 * 60 * 60,
    status: 'degraded',
  },
  {
    node_id: 'sim-rpi-jump-02',
    node_name: 'sim-rpi-jump-02',
    severity: 'warning',
    message: 'Status has changed repeatedly.',
    duration_seconds: 90 * 60,
    status: 'degraded',
  },
  {
    node_id: 'sim-plain-01',
    node_name: 'sim-plain-01',
    severity: 'info',
    message: 'No status checks have answered yet.',
    duration_seconds: 30 * 60,
    status: 'unknown',
  },
]

export const ownerDashboardSummary: DashboardSummary = {
  counts: {
    total: 23,
    online: 18,
    degraded: 2,
    offline: 1,
    maintenance: 1,
    unknown: 1,
    powered_off: 1,
    unreachable: 0,
  },
  problems: ownerProblems,
  needs_attention: ownerProblems,
  by_type: [
    { label: 'Router / firewall', count: 3 },
    { label: 'Switch', count: 5 },
    { label: 'Server', count: 4 },
    { label: 'Virtual machine', count: 6 },
    { label: 'Workstation', count: 5 },
  ],
  by_zone: [
    { label: 'Lab LAN', count: 6 },
    { label: 'Servers', count: 7 },
    { label: 'Workstations', count: 6 },
    { label: 'Remote', count: 4 },
  ],
  activity: [
    {
      id: 'discovery-1',
      kind: 'discovery',
      actor: 'System',
      message: 'Found 7 hosts on 10.99.3.0/24.',
      at: minutesAgo(25),
    },
    {
      id: 'hypervisor-1',
      kind: 'hypervisor_sync',
      actor: 'System',
      message: 'Synced 6 virtual machines; 1 is powered off.',
      at: minutesAgo(9 * 60),
    },
  ],
  audit_highlights: [
    {
      id: 'audit-1',
      actor: 'Sam Okafor',
      message: 'Updated tags on sim-printer.',
      at: minutesAgo(40),
    },
    {
      id: 'audit-2',
      actor: 'Viet Vu',
      message: 'Invited Priya Nair as a Viewer.',
      at: minutesAgo(5 * 60),
    },
  ],
  review_queue: {
    unrecognised: 4,
    suggested_identities: 2,
    conflicts: 1,
    ignored: 0,
    total: 7,
  },
  tab_title: 'Dashboard',
}

export const viewerDashboardSummary: DashboardSummary = {
  counts: {
    total: 5,
    online: 4,
    degraded: 0,
    offline: 0,
    maintenance: 0,
    unknown: 1,
    powered_off: 0,
    unreachable: 0,
  },
  problems: [
    {
      node_id: 'workstation-02',
      node_name: 'workstation-02',
      severity: 'info',
      message: 'No status checks have answered yet.',
      duration_seconds: 15 * 60,
      status: 'unknown',
    },
  ],
  needs_attention: [],
  by_type: [{ label: 'Workstation', count: 5 }],
  by_zone: [{ label: 'Workstations', count: 5 }],
  activity: [],
  audit_highlights: [],
  review_queue: { unrecognised: 0, suggested_identities: 0, conflicts: 0, ignored: 0, total: 0 },
  tab_title: 'Dashboard',
}

export const emptyDashboardSummary: DashboardSummary = {
  counts: {
    total: 0,
    online: 0,
    degraded: 0,
    offline: 0,
    maintenance: 0,
    unknown: 0,
    powered_off: 0,
    unreachable: 0,
  },
  problems: [],
  needs_attention: [],
  by_type: [],
  by_zone: [],
  activity: [],
  audit_highlights: [],
  review_queue: { unrecognised: 0, suggested_identities: 0, conflicts: 0, ignored: 0, total: 0 },
  tab_title: 'Dashboard',
}
