import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, expect, it, vi } from 'vitest'
import { operatorMe, ownerMe } from '@/mocks/personas'
import { server } from '@/mocks/server'
import { renderAt, resetSettingsTest } from './testing/render'

const fetchMe = vi.hoisted(() => vi.fn())

vi.mock('@/api/me', async () => {
  const actual = await vi.importActual<typeof import('@/api/me')>('@/api/me')
  return { ...actual, fetchMe }
})
vi.mock('@/api/setup', () => ({
  fetchSetupStatus: vi.fn().mockResolvedValue({ setup_required: false }),
}))

beforeEach(() => resetSettingsTest(fetchMe, ownerMe))

const problem500 = () =>
  HttpResponse.json(
    { status: 500 },
    {
      status: 500,
      headers: { 'X-Request-ID': 'req-9', 'content-type': 'application/problem+json' },
    },
  )

it('About shows version, commit, build time and the licences placeholder', async () => {
  renderAt('/settings/about')
  expect(await screen.findByText('0.0.0-dev')).toBeInTheDocument()
  expect(screen.getByText('9f3c2ab')).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Licences' })).toBeInTheDocument()
})

it.each(['system', 'vault', 'jobs'])(
  '%s shows the no-permission state for an Operator',
  async (page) => {
    resetSettingsTest(fetchMe, operatorMe)
    renderAt(`/settings/${page}`)
    expect(await screen.findByText('Requires permission settings.write')).toBeInTheDocument()
  },
)

it('System shows the values, "Not configured" backup and a plain sink message', async () => {
  server.use(
    http.get('/api/v1/system/info', () =>
      HttpResponse.json({
        uptimeSeconds: 90_000,
        dbSizeBytes: 2048,
        jobQueueDepth: 1,
        pollerLagSeconds: 0,
        checkerLagSeconds: 3.2,
        sinkStatus: 'failing',
        lastBackupAt: null,
      }),
    ),
  )
  renderAt('/settings/system')
  expect(await screen.findByText('1 d 1 h')).toBeInTheDocument()
  expect(screen.getByText('2.0 KB')).toBeInTheDocument()
  expect(screen.getByText('Cannot reach Prometheus')).toBeInTheDocument()
  expect(screen.getByText('Not configured')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Version and licences' })).toHaveAttribute(
    'href',
    '/settings/about',
  )
})

it('System shows an error with a request id and retries', async () => {
  let fail = true
  server.use(
    http.get('/api/v1/system/info', () =>
      fail
        ? problem500()
        : HttpResponse.json({
            uptimeSeconds: 60,
            dbSizeBytes: 1,
            jobQueueDepth: 0,
            pollerLagSeconds: 0,
            checkerLagSeconds: 0,
            sinkStatus: 'ok',
            lastBackupAt: null,
          }),
    ),
  )
  const user = userEvent.setup()
  renderAt('/settings/system')
  expect(await screen.findByText(/Request id req-9/)).toBeInTheDocument()
  fail = false
  await user.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await screen.findByText('Sending metrics')).toBeInTheDocument()
})

it('Vault shows unlocked state, key id and counts', async () => {
  renderAt('/settings/vault')
  expect(await screen.findByText('Unlocked')).toBeInTheDocument()
  expect(screen.getByText('kek-2026-01')).toBeInTheDocument()
  expect(screen.getByText('14')).toBeInTheDocument()
})

it('Vault explains a locked vault', async () => {
  server.use(
    http.get('/api/v1/vault/status', () =>
      HttpResponse.json({
        unlocked: false,
        unlocked_until: null,
        kek_id: 'k1',
        credentials: 0,
        rotation_overdue: 0,
        last_reveal_at: null,
      }),
    ),
  )
  renderAt('/settings/vault')
  expect(await screen.findByText('Locked')).toBeInTheDocument()
  expect(screen.getByText(/has not unlocked the vault/)).toBeInTheDocument()
  expect(screen.getByText('Never')).toBeInTheDocument()
})

it('Jobs lists schedules and failed jobs, toggles a schedule and retries a job', async () => {
  const user = userEvent.setup()
  renderAt('/settings/jobs')
  const row = await screen.findByTestId('schedule-discovery-default')
  const toggle = within(row).getByRole('switch', { name: 'Enabled: discovery-default' })
  expect(toggle).not.toBeChecked()
  await user.click(toggle)
  await waitFor(() =>
    expect(
      within(screen.getByTestId('schedule-discovery-default')).getByRole('switch'),
    ).toBeChecked(),
  )

  const failed = await screen.findByTestId('failed-job-failed-1')
  await user.click(within(failed).getByText('Details'))
  expect(within(failed).getByText(/i\/o timeout/)).toBeInTheDocument()
  await user.click(within(failed).getByRole('button', { name: 'Retry discovery.scan' }))
  expect(await screen.findByText('Retry queued')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByTestId('failed-job-failed-1')).not.toBeInTheDocument())
})

it('Jobs runs a schedule now after confirmation and polls until the job finishes', async () => {
  const user = userEvent.setup()
  renderAt('/settings/jobs')
  const row = await screen.findByTestId('schedule-status-checks')
  await user.click(within(row).getByRole('button', { name: 'Run now: status-checks' }))
  const dialog = await screen.findByRole('dialog', { name: 'Run status-checks now?' })
  await user.click(within(dialog).getByRole('button', { name: 'Run now' }))
  expect(await screen.findByText('Job started')).toBeInTheDocument()
  expect(
    await within(screen.getByTestId('schedule-status-checks')).findByRole('status'),
  ).toHaveTextContent('Running…')
  expect(await screen.findByText('Job finished', undefined, { timeout: 8000 })).toBeInTheDocument()
}, 15_000)

it('Jobs shows both empty states', async () => {
  server.use(
    http.get('/api/v1/jobs/schedules', () => HttpResponse.json({ items: [] })),
    http.get('/api/v1/jobs', () => HttpResponse.json({ items: [] })),
  )
  renderAt('/settings/jobs')
  expect(await screen.findByText('No background jobs are scheduled yet')).toBeInTheDocument()
  expect(await screen.findByText('No failed jobs — everything ran fine')).toBeInTheDocument()
})

it('Jobs shows an error for the failed list with retry', async () => {
  server.use(http.get('/api/v1/jobs', problem500))
  renderAt('/settings/jobs')
  expect(await screen.findByText(/Request id req-9/)).toBeInTheDocument()
})
