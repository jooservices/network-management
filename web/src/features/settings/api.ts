import { api } from '@/api/client'

export type SettingType = 'int' | 'string' | 'enum' | 'bool'
export type SettingSource = 'default' | 'custom' | 'server'
export type SettingValue = string | number | boolean

export type SettingItem = {
  key: string
  section: string
  type: SettingType
  default: SettingValue
  min?: number
  max?: number
  options?: string[]
  unit?: string
  description: string
  value: SettingValue
  source: SettingSource
  editable: boolean
}

export type SettingsSection = { id: string; title: string; items: SettingItem[] }
export type SettingsResponse = { sections: SettingsSection[] }

export const settingsKey = ['settings'] as const

export function fetchSettings(): Promise<SettingsResponse> {
  return api.request<SettingsResponse>('/api/v1/settings')
}

export function patchSettings(values: Record<string, SettingValue | null>) {
  return api.request<SettingsResponse>('/api/v1/settings', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ values }),
  })
}

export type Version = { version: string; commit: string; built: string }

export function fetchVersion(): Promise<Version> {
  return api.request<Version>('/api/v1/version')
}

export type SystemInfo = {
  uptimeSeconds: number
  dbSizeBytes: number
  jobQueueDepth: number
  pollerLagSeconds: number
  checkerLagSeconds: number
  sinkStatus: 'ok' | 'failing' | 'not_configured'
  lastBackupAt: string | null
}

export function fetchSystemInfo(): Promise<SystemInfo> {
  return api.request<SystemInfo>('/api/v1/system/info')
}

export type VaultStatus = {
  unlocked: boolean
  unlocked_until: string | null
  kek_id: string
  credentials: number
  rotation_overdue: number
  last_reveal_at: string | null
}

export function fetchVaultStatus(): Promise<VaultStatus> {
  return api.request<VaultStatus>('/api/v1/vault/status')
}

export type Schedule = {
  name: string
  kind: string
  description: string
  every_seconds: number
  enabled: boolean
  next_run_at: string
  last_run_at: string | null
  last_job_id: string | null
  last_result: string
  last_duration_ms: number | null
  last_error?: string
}

export type Job = {
  id: string
  kind: string
  state: string
  attempts: number
  max_attempts: number
  progress_pct: number
  progress_msg: string
  last_error: string
  created_by: string
  created_at: string
  started_at: string | null
  finished_at: string | null
}

export const schedulesKey = ['jobs', 'schedules'] as const
export const failedJobsKey = ['jobs', 'failed'] as const

export function fetchSchedules(): Promise<{ items: Schedule[] }> {
  return api.request('/api/v1/jobs/schedules')
}

export function toggleSchedule(name: string, enabled: boolean): Promise<void> {
  return api.request(`/api/v1/jobs/schedules/${encodeURIComponent(name)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  })
}

export function runSchedule(name: string): Promise<{ jobId: string }> {
  return api.request(`/api/v1/jobs/schedules/${encodeURIComponent(name)}/run`, { method: 'POST' })
}

export function fetchJob(id: string): Promise<Job> {
  return api.request(`/api/v1/jobs/${encodeURIComponent(id)}`)
}

export function fetchFailedJobs(): Promise<{ items: Job[] }> {
  return api.request('/api/v1/jobs?state=failed&state2=dead')
}

export function retryJob(id: string): Promise<void> {
  return api.request(`/api/v1/jobs/${encodeURIComponent(id)}/retry`, { method: 'POST' })
}
