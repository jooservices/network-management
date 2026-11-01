import { execFileSync } from 'node:child_process'
import { apiJson, axeClean, AUTH_FILE, expect, test } from './helpers'

test.use({ storageState: AUTH_FILE })
test.describe.configure({ mode: 'serial' })

// Failed jobs cannot be produced through the API, so they are inserted with SQL through a helper that the harness provides.
const SQL = process.env.E2E_SQL

function sql(statement: string) {
  execFileSync(SQL!, [statement])
}

const SCHEDULE = 'platform.retention'

test('the schedules table lists what the server schedules', async ({ page }) => {
  const api = await apiJson(page, 'GET', '/jobs/schedules')
  expect(api.status).toBe(200)
  expect(api.body.items.length).toBeGreaterThan(0)
  await page.goto('/settings/jobs')
  await expect(page.getByRole('heading', { name: 'Schedules' })).toBeVisible()
  for (const s of api.body.items as Array<{ name: string; enabled: boolean }>) {
    const row = page.getByTestId(`schedule-${s.name}`)
    await expect(row).toBeVisible()
    await expect(row.getByRole('switch')).toBeChecked({ checked: s.enabled })
  }
  await expect(page.getByTestId(`schedule-${SCHEDULE}`)).toContainText('Every 1 d')
  await axeClean(page, 'jobs')
})

test('a schedule can be switched off and on again, and the audit log records it', async ({
  page,
}) => {
  await page.goto('/settings/jobs')
  const toggle = page.getByTestId(`schedule-${SCHEDULE}`).getByRole('switch')
  await toggle.uncheck()
  await expect
    .poll(
      async () =>
        (await apiJson(page, 'GET', '/jobs/schedules')).body.items.find(
          (s: { name: string }) => s.name === SCHEDULE,
        ).enabled,
    )
    .toBe(false)
  await page.reload()
  await expect(page.getByTestId(`schedule-${SCHEDULE}`).getByRole('switch')).not.toBeChecked()
  await page.getByTestId(`schedule-${SCHEDULE}`).getByRole('switch').check()
  await expect
    .poll(
      async () =>
        (await apiJson(page, 'GET', '/jobs/schedules')).body.items.find(
          (s: { name: string }) => s.name === SCHEDULE,
        ).enabled,
    )
    .toBe(true)
  const audit = await apiJson(page, 'GET', '/audit?action=job.schedule.disabled')
  expect(JSON.stringify(audit.body)).toContain(SCHEDULE)
})

test('Run now asks first, then shows Running and the result of the job', async ({ page }) => {
  await page.goto('/settings/jobs')
  const row = page.getByTestId(`schedule-${SCHEDULE}`)
  const started: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/run')) started.push(r.url())
  })
  await row.getByRole('button', { name: `Run now: ${SCHEDULE}` }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText(`Run ${SCHEDULE} now?`)
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  expect(started).toEqual([])
  await row.getByRole('button', { name: `Run now: ${SCHEDULE}` }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Run now' }).click()
  expect(started).toHaveLength(1)
  await expect(page.getByText('Job started')).toBeVisible()
  await expect(page.getByText('Job finished')).toBeVisible({ timeout: 30_000 })
  await expect(row).toContainText('Succeeded')
  const jobs = await apiJson(page, 'GET', `/jobs?kind=${SCHEDULE}&limit=1`)
  expect(jobs.body.items[0].state).toBe('succeeded')
  const audit = await apiJson(page, 'GET', '/audit?action=job.run_now')
  expect(JSON.stringify(audit.body)).toContain(SCHEDULE)
})

test('the failed jobs list is empty when nothing failed', async ({ page }) => {
  test.skip(!SQL, 'needs E2E_SQL to clean up failed jobs')
  sql(`DELETE FROM jobs WHERE state IN ('failed','dead')`)
  await page.goto('/settings/jobs')
  await expect(page.getByText('No failed jobs — everything ran fine')).toBeVisible()
})

test('a failed job shows its error under Details and Retry queues it again', async ({ page }) => {
  test.skip(!SQL, 'needs E2E_SQL to insert a failed job')
  const id = '00000000-0000-4000-8000-000000000a01'
  sql(`DELETE FROM jobs WHERE id='${id}'`)
  sql(
    `INSERT INTO jobs (id, kind, state, attempts, max_attempts, last_error, created_by, finished_at) VALUES ('${id}', 'e2e.broken', 'dead', 3, 3, 'dial tcp 10.0.0.1:443: connect: connection refused', 'e2e', now())`,
  )
  await page.goto('/settings/jobs')
  const row = page.getByTestId(`failed-${id}`)
  await expect(row).toContainText('e2e.broken')
  await expect(row).toContainText('3 of 3')
  await row.getByText('Details').click()
  await expect(row.locator('pre')).toContainText('connection refused')
  await axeClean(page, 'failed jobs')
  await row.getByRole('button', { name: 'Retry e2e.broken' }).click()
  await expect(page.getByText('Retry queued')).toBeVisible()
  const api = await apiJson(page, 'GET', `/jobs/${id}`)
  expect(['queued', 'running', 'failed', 'dead']).toContain(api.body.state)
  const audit = await apiJson(page, 'GET', '/audit?action=job.retried')
  expect(JSON.stringify(audit.body)).toContain(id)
  sql(`DELETE FROM jobs WHERE id='${id}'`)
})

test('a job that cannot be retried gets a plain explanation', async ({ page }) => {
  const jobs = await apiJson(page, 'GET', '/jobs?state=succeeded&limit=1')
  const ok = jobs.body.items[0]
  const r = await apiJson(page, 'POST', `/jobs/${ok.id}/retry`)
  expect(r.status).toBe(409)
  expect(JSON.stringify(r.body)).toContain('Only failed jobs can be retried')
})
