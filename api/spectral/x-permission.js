// Spectral custom function: x-permission must be a name of api/permissions.yaml, "public" or "authenticated".
import { readFileSync } from 'node:fs'

const names = new Set(
  readFileSync('api/permissions.yaml', 'utf8')
    .split('\n')
    .map((line) => /^- name: (\S+)$/.exec(line)?.[1])
    .filter(Boolean)
    .concat(['public', 'authenticated']),
)

export default function xPermission(value) {
  if (typeof value !== 'string' || !names.has(value)) {
    return [{ message: `x-permission "${value}" is not a name of api/permissions.yaml, "public" or "authenticated".` }]
  }
  return []
}
