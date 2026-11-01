import type { Me } from '@/api/me'

const preferences = { time_zone: null, theme: 'system', ui: {} }

export const ownerPermissions = [
  'audit.read',
  'catalog.write',
  'credential.read',
  'credential.reveal',
  'credential.write',
  'discovery.manage',
  'discovery.read',
  'discovery.review',
  'discovery.run',
  'export',
  'hypervisor.manage',
  'hypervisor.sync',
  'import',
  'link.write',
  'metrics.read',
  'node.delete',
  'node.read',
  'node.write',
  'org.manage',
  'settings.read',
  'settings.write',
  'status.read',
  'tokens.manage',
  'users.read',
  'users.write',
  'vault.admin',
]

export const operatorPermissions = [
  'audit.read',
  'catalog.write',
  'credential.read',
  'credential.reveal',
  'credential.write',
  'discovery.read',
  'discovery.review',
  'discovery.run',
  'export',
  'hypervisor.sync',
  'import',
  'link.write',
  'metrics.read',
  'node.read',
  'node.write',
  'settings.read',
  'status.read',
  'users.read',
]

export const viewerPermissions = [
  'audit.read',
  'credential.read',
  'discovery.read',
  'export',
  'metrics.read',
  'node.read',
  'settings.read',
  'status.read',
]

function account(
  id: string,
  email: string,
  displayName: string,
  role: string,
  scope: string,
  permissions: string[],
): Me {
  return {
    id,
    email,
    display_name: displayName,
    state: 'active',
    totp_enabled: role !== 'Viewer',
    totp_enrolment_required: false,
    role,
    scope,
    permissions,
    preferences,
  }
}

export const ownerMe = account(
  '018f1a00-0000-7000-8000-000000000001',
  'jooservices@gmail.com',
  'Viet Vu',
  'Owner',
  'all',
  ownerPermissions,
)

export const operatorMe = account(
  '018f1a00-0000-7000-8000-000000000002',
  'sam@example.test',
  'Sam Okafor',
  'Operator',
  'zone:Servers',
  operatorPermissions,
)

export const viewerMe = account(
  '018f1a00-0000-7000-8000-000000000003',
  'priya@example.test',
  'Priya Nair',
  'Viewer',
  'zone:Workstations',
  viewerPermissions,
)

export const emptyMe = account(
  '018f1a00-0000-7000-8000-000000000004',
  'empty@example.test',
  'Empty Lab',
  'Owner',
  'all',
  ownerPermissions,
)

export function personaByName(name: string | null): Me {
  if (name === 'operator') {
    return operatorMe
  }
  if (name === 'viewer') {
    return viewerMe
  }
  if (name === 'empty') {
    return emptyMe
  }
  return ownerMe
}
