import type { NodeType } from '@/ui/display/NodeTypeIcon'
import type { ProvenanceKind } from '@/ui/display/ProvenanceIcon'
import type { StatusFlag, StatusName } from '@/ui/display/StatusBadge'

export type GalleryDevice = {
  id: string
  name: string
  type: NodeType
  status: StatusName
  flags: readonly StatusFlag[]
  address: string
  zone: string
  seen: string
  provenance: ProvenanceKind
}

export const galleryNow = '2026-11-01T09:30:00.000Z'

export const galleryDevices: readonly GalleryDevice[] = [
  {
    id: 'n1',
    name: 'sim-vigor3912s',
    type: 'router',
    status: 'online',
    flags: [],
    address: '10.99.1.1',
    zone: 'Lab LAN',
    seen: '2026-11-01T09:28:00.000Z',
    provenance: 'manual',
  },
  {
    id: 'n2',
    name: 'sim-cnmatrix-ex2028p',
    type: 'switch',
    status: 'online',
    flags: [],
    address: '10.99.1.2',
    zone: 'Lab LAN',
    seen: '2026-11-01T06:30:00.000Z',
    provenance: 'discovered',
  },
  {
    id: 'n3',
    name: 'sim-printer',
    type: 'printer',
    status: 'degraded',
    flags: ['flapping'],
    address: '10.99.2.30',
    zone: 'Workstations',
    seen: '2026-11-01T09:25:00.000Z',
    provenance: 'imported',
  },
  {
    id: 'n4',
    name: 'sim-plain-01',
    type: 'other',
    status: 'unknown',
    flags: [],
    address: '10.99.2.50',
    zone: 'Workstations',
    seen: '2026-10-31T09:30:00.000Z',
    provenance: 'manual',
  },
  {
    id: 'n5',
    name: 'sim-esxi-02',
    type: 'hypervisor',
    status: 'maintenance',
    flags: [],
    address: '10.99.10.4',
    zone: 'Servers',
    seen: '2026-10-20T09:30:00.000Z',
    provenance: 'hypervisor',
  },
  {
    id: 'n6',
    name: 'sim-vm-old-01',
    type: 'vm',
    status: 'offline',
    flags: ['unreachable'],
    address: '10.99.10.26',
    zone: 'Servers',
    seen: '2026-10-13T09:30:00.000Z',
    provenance: 'hypervisor',
  },
]

export const inventoryFilterKeys = ['q', 'status'] as const
