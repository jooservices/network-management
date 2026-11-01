import type { InventoryNode, NodeStatus, NodeType } from './api'

type Seed = Pick<
  InventoryNode,
  'name' | 'type' | 'zone' | 'status' | 'ips' | 'vendor' | 'model' | 'tags'
>

const samples: Seed[] = [
  {
    name: 'sim-vigor3912s',
    type: 'router',
    zone: 'Lab LAN',
    status: 'online',
    ips: ['10.99.1.1'],
    vendor: 'DrayTek',
    model: 'Vigor 3912S',
    tags: ['edge', 'core'],
  },
  {
    name: 'sim-cnmatrix-ex2028p',
    type: 'switch',
    zone: 'Lab LAN',
    status: 'online',
    ips: ['10.99.1.2'],
    vendor: 'Cambium',
    model: 'cnMatrix EX2028-P',
    tags: ['core', 'poe'],
  },
  {
    name: 'sim-ds925',
    type: 'nas',
    zone: 'Lab LAN',
    status: 'online',
    ips: ['10.99.1.4'],
    vendor: 'Synology',
    model: 'DiskStation DS925+',
    tags: ['storage', 'backup'],
  },
  {
    name: 'sim-esxi-01',
    type: 'hypervisor',
    zone: 'Servers',
    status: 'online',
    ips: ['10.99.10.2'],
    vendor: 'VMware',
    model: 'ESXi 8.0',
    tags: ['hypervisor'],
  },
  {
    name: 'sim-esxi-02',
    type: 'hypervisor',
    zone: 'Servers',
    status: 'maintenance',
    ips: [],
    vendor: 'VMware',
    model: 'ESXi 8.0',
    tags: ['hypervisor', 'migration-target'],
  },
  {
    name: 'sim-linux-01',
    type: 'server',
    zone: 'Servers',
    status: 'online',
    ips: ['10.99.10.10'],
    vendor: '',
    model: '',
    tags: ['monitoring'],
  },
  {
    name: 'sim-plain-01',
    type: 'other',
    zone: 'Workstations',
    status: 'unknown',
    ips: ['10.99.2.50'],
    vendor: '',
    model: '',
    tags: ['unidentified'],
  },
  {
    name: 'sim-printer',
    type: 'printer',
    zone: 'Workstations',
    status: 'degraded',
    ips: ['10.99.2.30'],
    vendor: 'HP',
    model: 'LaserJet M404dn',
    tags: ['office'],
  },
  {
    name: 'sim-rpi-jump-01',
    type: 'server',
    zone: 'Remote',
    status: 'online',
    ips: ['10.99.30.10'],
    vendor: 'Raspberry Pi',
    model: '4 Model B',
    tags: ['jump-host'],
  },
  {
    name: 'sim-rpi-jump-02',
    type: 'server',
    zone: 'Remote',
    status: 'online',
    ips: ['10.99.30.11'],
    vendor: 'Raspberry Pi',
    model: '4 Model B',
    tags: ['jump-host'],
  },
  {
    name: 'sim-snmpd-v3matrix',
    type: 'server',
    zone: 'Servers',
    status: 'online',
    ips: ['10.99.10.50'],
    vendor: '',
    model: '',
    tags: ['test'],
  },
  {
    name: 'sim-switch-generic',
    type: 'switch',
    zone: 'Lab LAN',
    status: 'online',
    ips: ['10.99.1.3'],
    vendor: '',
    model: '',
    tags: ['unrecognised'],
  },
  {
    name: 'sim-truenas',
    type: 'nas',
    zone: 'Lab LAN',
    status: 'online',
    ips: ['10.99.1.7'],
    vendor: 'AOOSTAR',
    model: 'WTR Pro',
    tags: ['storage'],
  },
  {
    name: 'sim-ups',
    type: 'ups',
    zone: 'Lab LAN',
    status: 'online',
    ips: ['10.99.1.20'],
    vendor: 'APC',
    model: 'Smart-UPS SMT1500',
    tags: ['power'],
  },
  {
    name: 'sim-vbox-01',
    type: 'server',
    zone: 'Servers',
    status: 'online',
    ips: ['10.99.10.30'],
    vendor: '',
    model: '',
    tags: ['virtualbox'],
  },
  {
    name: 'sim-vcsim',
    type: 'server',
    zone: 'Servers',
    status: 'online',
    ips: ['10.99.10.3'],
    vendor: 'VMware',
    model: '',
    tags: ['api'],
  },
  {
    name: 'sim-vm-grafana',
    type: 'vm',
    zone: 'Servers',
    status: 'online',
    ips: ['10.99.10.41'],
    vendor: 'Ubuntu',
    model: '24.04 LTS',
    tags: ['monitoring', 'web'],
  },
]

const types: NodeType[] = [
  'router',
  'switch',
  'nas',
  'server',
  'hypervisor',
  'vm',
  'ap',
  'ups',
  'printer',
  'workstation',
  'other',
]
const statuses: NodeStatus[] = ['online', 'online', 'degraded', 'offline', 'unknown', 'maintenance']
const zones = ['Lab LAN', 'Servers', 'Workstations', 'Remote']
const manufacturers = [
  ['Cisco', 'Catalyst 9200'],
  ['Dell', 'PowerEdge R650'],
  ['Ubiquiti', 'UniFi 6 Pro'],
  ['Lenovo', 'ThinkCentre M90q'],
  ['Intel', 'NUC 13 Pro'],
]

function makeNode(seed: Seed, id: string, index: number): InventoryNode {
  const ip = seed.ips[0] ?? null
  return {
    ...seed,
    id,
    primaryIp: ip,
    platform: seed.type === 'nas' ? 'DSM 7.2' : seed.type === 'hypervisor' ? 'VMware ESXi' : '',
    archived: seed.name === 'sim-vm-grafana',
    archivedAt: seed.name === 'sim-vm-grafana' ? '2026-10-30T11:00:00.000Z' : null,
    archivedBy: seed.name === 'sim-vm-grafana' ? 'Viet Vu' : null,
    version: 1,
    lastSeen: new Date(Date.UTC(2026, 10, 2, 3, 58 - (index % 12), 0)).toISOString(),
    lastDiscovery: '2026-11-02T03:55:00.000Z',
    lastDiscoveryRunId: 'run-sample-lab-001',
    identityLocked: index % 7 === 0,
    identitySource: index % 3 === 0 ? 'discovery' : 'catalog',
    catalogIdentityId:
      seed.name === 'sim-vigor3912s'
        ? 'draytek-vigor-3912s'
        : seed.name === 'sim-ds925'
          ? 'synology-ds925-plus'
          : seed.name.startsWith('sim-esxi-')
            ? 'vmware-esxi-8'
            : null,
    fieldLocks: seed.name === 'sim-vigor3912s' ? { firmware: true } : {},
    fieldProvenance: {
      vendor: { source: 'catalog', at: '2026-10-25T09:00:00.000Z' },
      model: { source: 'catalog', at: '2026-10-25T09:00:00.000Z' },
      platform: {
        source: index % 3 === 0 ? 'discovery' : 'manual',
        at: '2026-11-02T03:55:00.000Z',
      },
      serial: { source: 'manual', at: '2026-10-25T09:00:00.000Z' },
      mac: { source: 'discovery', at: '2026-11-02T03:55:00.000Z' },
    },
    mac: `02:99:${(index % 256).toString(16).padStart(2, '0')}:4d:0d:31`,
    serial: `${seed.name.toUpperCase()}-${String(index + 1).padStart(4, '0')}`,
    notes: '',
    services: [
      { port: 22, protocol: 'tcp', name: 'SSH', state: 'open' },
      { port: 443, protocol: 'tcp', name: 'HTTPS', state: 'open' },
    ],
    interfaces: [
      {
        name: 'eth0',
        mac: `02:99:${(index % 256).toString(16).padStart(2, '0')}:4d:0d:31`,
        ips: seed.ips,
        speed: '1G',
        state: 'up',
      },
    ],
    customFields:
      seed.name === 'sim-vigor3912s'
        ? { firmware: '4.4.2' }
        : seed.type === 'hypervisor'
          ? { managementVersion: '8.0.2' }
          : {},
    ...(seed.name === 'sim-vigor3912s'
      ? {
          suggestions: [
            {
              id: 'firmware-4-4-3',
              field: 'firmware',
              currentValue: '4.4.2',
              suggestedValue: '4.4.3',
              discoveredAt: '2026-11-02T03:55:00.000Z',
            },
          ],
        }
      : {}),
  }
}

const seededNodes = samples.map((sample, index) => makeNode(sample, `sample-${index + 1}`, index))
for (let index = 0; index < 5_000 - seededNodes.length; index += 1) {
  const [vendor, model] = manufacturers[index % manufacturers.length] ?? ['', '']
  const type = types[index % types.length] ?? 'other'
  const octet = (index % 250) + 2
  const third = Math.floor(index / 250) + 10
  const sample: Seed = {
    name: `sim-lab-${String(index + 1).padStart(4, '0')}`,
    type,
    zone: zones[index % zones.length] ?? 'Lab LAN',
    status: statuses[index % statuses.length] ?? 'unknown',
    ips: [`10.99.${third}.${octet}`],
    vendor,
    model,
    tags: [index % 2 === 0 ? 'lab' : 'managed', `group-${(index % 8) + 1}`],
  }
  seededNodes.push(
    makeNode(sample, `generated-${String(index + 1).padStart(5, '0')}`, samples.length + index),
  )
}

export const inventorySeed: readonly InventoryNode[] = seededNodes
export const inventorySamples: readonly InventoryNode[] = seededNodes.slice(0, samples.length)

export function resetInventoryFixtures(): InventoryNode[] {
  return seededNodes.map((node) => ({ ...node, tags: [...node.tags], ips: [...node.ips] }))
}
