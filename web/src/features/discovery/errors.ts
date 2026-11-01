import i18n from '@/i18n'
import { ApiError } from '@/api/client'
import { messageForError } from '@/ui/errors/messages'

// Every code of the ScanHostErrorCode enum (JOONETM-414 AC5). A unit test fails when one has no message.
export const scanHostErrorCodes = [
  'snmp_timeout',
  'snmp_auth',
  'no_profile_in_scope',
  'icmp_unprivileged',
  'tcp_refused',
  'no_such_name',
  'probe_timeout',
  'merge_conflict',
  'internal_error',
] as const

export type ScanHostErrorCode = (typeof scanHostErrorCodes)[number]

export function isKnownHostError(code: string): code is ScanHostErrorCode {
  return (scanHostErrorCodes as readonly string[]).includes(code)
}

export function hostErrorMessage(code: string): { text: string; known: boolean } {
  if (isKnownHostError(code)) {
    return { text: i18n.t(`discovery:hostErrors.${code}`), known: true }
  }
  return { text: i18n.t('discovery:hostErrors.unknown'), known: false }
}

const problemCodes = [
  'run_in_progress',
  'run_not_running',
  'target_name_taken',
  'candidate_ignored',
  'node_archived',
  'host_unreachable',
  'connection_failed',
  'host_ambiguous',
  'sync_in_progress',
  'connection_disabled',
  'connection_name_taken',
  'vault_locked',
  'version_conflict',
] as const

// Plain language for a failed request. Server codes and details never reach the screen.
export function problemText(error: unknown, params: Record<string, string> = {}): string {
  if (
    error instanceof ApiError &&
    error.code &&
    (problemCodes as readonly string[]).includes(error.code)
  ) {
    return (i18n.t as (key: string, options?: object) => string)(
      `discovery:problems.${error.code}`,
      params,
    )
  }
  return messageForError(error) ?? i18n.t('errors:generic')
}

export function fieldProblems(error: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (error instanceof ApiError) {
    for (const entry of error.errors) {
      out[entry.field] ??= entry.message
    }
  }
  return out
}
