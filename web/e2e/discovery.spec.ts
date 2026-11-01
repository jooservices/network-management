import { expect, expectScreens, uiQuality as test } from './fixtures/ui-quality'

test('targets: list, create from a suggestion, run now to completion and cancel', async ({
  page,
}) => {
  test.setTimeout(240_000)
  await page.goto('/discovery')
  await expect(page.getByRole('heading', { name: 'Discovery', level: 1 })).toBeVisible()
  const table = page.getByRole('table', { name: 'Scan targets' })
  await expect(table.getByRole('row', { name: /Lab LAN/ })).toContainText('Every 6 hours')
  await expect(table.getByRole('row', { name: /Server room/ })).toContainText('Cron 0 2 * * *')
  await expectScreens(page, 'discovery-targets')

  // Create a target from the suggested network chip.
  await page.getByRole('button', { name: 'Suggested: 10.99.2.0/24' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Add a network' })
  await expect(dialog.getByLabel('Networks (CIDR)')).toHaveValue('10.99.2.0/24')
  await dialog.getByRole('button', { name: 'Save target' }).click()
  await expect(dialog.getByText('Enter a name.')).toBeVisible()
  await dialog.getByLabel('Name', { exact: true }).fill('Guest wifi')
  await dialog.getByRole('button', { name: 'Save target' }).click()
  await expect(page.getByText('Target saved')).toBeVisible()
  await expect(table.getByRole('row', { name: /Guest wifi/ })).toBeVisible()

  // Run now opens the live view and follows it to the end.
  await table.getByRole('button', { name: 'Run now for Lab LAN' }).click()
  await expect(page.getByText('Scan started')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Scan of Lab LAN' })).toBeVisible()
  await expect(page.getByRole('progressbar', { name: 'Scan progress' })).toBeVisible()
  await expect(page.getByText('The scan finished.')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByRole('table', { name: 'Hosts found by this scan' })).toBeVisible()

  // A second run is cancelled after confirmation. (Navigating inside the app keeps the mocked server state.)
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: /^Discovery/ })
    .click()
  await table.getByRole('button', { name: 'Run now for Guest wifi' }).click()
  await expect(page.getByRole('heading', { name: 'Scan of Guest wifi' })).toBeVisible()
  await page.getByRole('button', { name: 'Cancel scan' }).click()
  const confirm = page.getByRole('dialog', { name: 'Cancel this scan?' })
  await expect(confirm.getByText('Cancel this scan? Hosts found so far are kept.')).toBeVisible()
  await confirm.getByRole('button', { name: 'Cancel scan' }).click()
  await expect(page.getByText('The scan was cancelled. Hosts found so far are kept.')).toBeVisible()
})

test('targets: busy target, empty state, error with retry and read-only hints', async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ 'x-nm-discovery': 'busy' })
  await page.goto('/discovery')
  await page.getByRole('button', { name: 'Run now for Lab LAN' }).click()
  await expect(page.getByText('A scan of this target is already running.')).toBeVisible()

  await page.setExtraHTTPHeaders({ 'x-nm-discovery': 'empty' })
  await page.goto('/discovery')
  await expect(page.getByText('No networks to scan yet.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Add a network' })).toBeVisible()

  await page.setExtraHTTPHeaders({ 'x-nm-discovery': '500' })
  await page.goto('/discovery')
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()

  await page.setExtraHTTPHeaders({ 'x-nm-persona': 'operator' })
  await page.goto('/discovery')
  const edit = page.getByRole('button', { name: 'Edit Lab LAN' })
  await expect(edit).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Run now for Lab LAN' })).toBeEnabled()
})

test('review queue: accept two, edit-accept one, ignore by MAC, un-ignore', async ({ page }) => {
  test.setTimeout(240_000)
  await page.goto('/discovery?tab=review')
  await expect(page.getByRole('tab', { name: /Unrecognised/ })).toContainText('2')
  await page.getByRole('tab', { name: /Suggested identities/ }).click()
  await expect(page.getByRole('row', { name: /10\.99\.1\.1 / })).toContainText(
    'DrayTek Vigor 3912S',
  )
  await page.getByRole('button', { name: 'Evidence for 10.99.1.1' }).click()
  await expect(page.getByText('snmp.sysDescr: weight 60, model 3912S')).toBeVisible()
  await expectScreens(page, 'discovery-review')

  await page.getByRole('button', { name: 'Accept 10.99.1.1' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Add to inventory' }).click()
  await expect(page.getByText('Accepted 10.99.1.1 as sim-vigor3912s')).toBeVisible()

  await page.getByRole('tab', { name: /Unrecognised/ }).click()
  await page.getByRole('button', { name: 'Accept 10.99.1.45' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Add to inventory' }).click()
  await expect(page.getByText('Accepted 10.99.1.45 as host-45')).toBeVisible()

  await page.getByRole('button', { name: 'Accept 10.99.1.44' }).click()
  const edit = page.getByRole('dialog', { name: 'Accept 10.99.1.44' })
  await edit.getByLabel('Name').fill('lab-printer')
  await edit.getByLabel('Type').selectOption('printer')
  await edit.getByRole('button', { name: 'Add to inventory' }).click()
  await expect(page.getByText('Accepted 10.99.1.44 as lab-printer')).toBeVisible()
  await expect(
    page.getByText('Nothing to review. Discovery recognised everything it found.'),
  ).toBeVisible()

  await page.getByRole('tab', { name: /Conflicts/ }).click()
  await page.getByRole('button', { name: 'Ignore 10.99.1.60' }).click()
  await page.getByRole('dialog').getByLabel('This MAC address').check()
  await page.getByRole('dialog').getByRole('button', { name: 'Ignore', exact: true }).click()
  await expect(page.getByText('Ignored 10.99.1.60')).toBeVisible()

  await page.getByRole('tab', { name: /Ignored/ }).click()
  await page.getByRole('button', { name: 'Un-ignore 10.99.1.60' }).click()
  await expect(page.getByText('10.99.1.60 is back in the queue')).toBeVisible()
})

test('review queue: merge into a device and bulk accept with a result summary', async ({
  page,
}) => {
  await page.goto('/discovery?tab=unrecognised')
  await page.getByRole('button', { name: 'Merge 10.99.1.44 into a device' }).click()
  const dialog = page.getByRole('dialog', { name: 'Merge 10.99.1.44 into a device' })
  await dialog.getByRole('button', { name: /sim-nas-01/ }).click()
  await dialog.getByRole('button', { name: 'Merge', exact: true }).click()
  await expect(page.getByText('Merged 10.99.1.44 into sim-nas-01')).toBeVisible()

  await page.getByRole('checkbox', { name: 'Select all' }).check()
  await page.getByRole('button', { name: /Accept selected/ }).click()
  await expect(page.getByRole('dialog', { name: 'Result' })).toContainText('1 done, 0 failed.')
})

test('review queue: empty states and a viewer is told what is missing', async ({ page }) => {
  await page.setExtraHTTPHeaders({ 'x-nm-discovery': 'empty' })
  await page.goto('/discovery?tab=review')
  await expect(
    page.getByText('Nothing to review. Discovery recognised everything it found.'),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Run a scan' })).toBeVisible()
  await page.getByRole('tab', { name: /Ignored/ }).click()
  await expect(page.getByText('No ignored hosts.')).toBeVisible()

  await page.setExtraHTTPHeaders({ 'x-nm-persona': 'viewer' })
  await page.goto('/discovery?tab=suggested')
  await expect(page.getByText(/Requires permission/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Add by IP' })).toHaveCount(0)
})

test('runs: history filter, run detail, evidence drawer and snapshot download', async ({
  page,
}) => {
  test.setTimeout(240_000)
  await page.goto('/discovery?tab=runs')
  const history = page.getByRole('table', { name: 'Scan history' })
  await expect(history.getByRole('row')).toHaveCount(3)
  await page.getByLabel('Result').selectOption('failed')
  await expect(history.getByRole('row')).toHaveCount(2)
  await expectScreens(page, 'discovery-runs')

  await page.getByLabel('Result').selectOption('')
  await history.getByRole('link', { name: 'Lab LAN' }).first().click()
  await expect(page.getByText('The scan finished.')).toBeVisible()
  await page.getByLabel('Show').selectOption('failed')
  await expect(page.getByRole('row', { name: /10\.99\.1\.77/ })).toContainText(
    'The device did not answer SNMP',
  )
  await page.getByLabel('Show').selectOption('')
  await page.getByRole('button', { name: 'Evidence for 10.99.1.1' }).click()
  const drawer = page.getByRole('dialog', { name: 'Evidence for 10.99.1.1' })
  await expect(drawer).toContainText('snmp-lab')
  const download = page.waitForEvent('download')
  await drawer.getByRole('button', { name: 'Download snapshot' }).click()
  expect((await download).suggestedFilename()).toBe('snapshot-10.99.1.1.json')
  await expect(page.getByText('Snapshot downloaded')).toBeVisible()
  await page.getByRole('button', { name: 'Dismiss' }).click()
  await expectScreens(page, 'discovery-run')

  await drawer.getByRole('button', { name: 'Close' }).click()
  await page.getByRole('button', { name: 'Evidence for 10.99.1.20' }).click()
  await page
    .getByRole('dialog', { name: 'Evidence for 10.99.1.20' })
    .getByRole('button', { name: 'Download snapshot' })
    .click()
  await expect(
    page.getByText('This snapshot has expired (only the last 5 runs are kept)'),
  ).toBeVisible()
})

test('runs: unknown error code has a details toggle and an operator cannot download', async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ 'x-nm-persona': 'operator' })
  await page.goto('/discovery?run=run-failed')
  await expect(page.getByText('Something went wrong with this host')).toBeVisible()
  await page.getByRole('button', { name: 'Details' }).click()
  await expect(page.getByText('mystery_code')).toBeVisible()
  await page.getByRole('button', { name: 'Evidence for 10.99.1.31' }).click()
  await expect(page.getByRole('button', { name: 'Download snapshot' })).toBeDisabled()
  await expect(page.getByText('Only the Owner can download raw snapshots')).toBeVisible()
})

test('add by IP: identify a host, then accept it', async ({ page }) => {
  await page.goto('/discovery')
  await page.getByRole('button', { name: 'Add by IP' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add by IP' })
  await expect(dialog.getByText('Type an IP address or hostname')).toBeVisible()
  await dialog.getByLabel('IP address').fill('10.99.9.9')
  await dialog.getByRole('button', { name: 'Identify' }).click()
  await expect(dialog.getByRole('alert')).toContainText(
    '10.99.9.9 did not answer ping or any probed port',
  )
  await dialog.getByLabel('IP address').fill('10.99.1.2')
  await dialog.getByRole('button', { name: 'Identify' }).click()
  await expect(dialog.getByRole('region', { name: 'Identification result' })).toContainText(
    'DrayTek Vigor 3912S',
  )
  await dialog.getByRole('button', { name: 'Accept' }).click()
  await expect(page.getByText('Saved sim-vigor3912s')).toBeVisible()
})

test('vm sync: list, test before saving, sync now, history, disable and delete', async ({
  page,
}) => {
  test.setTimeout(240_000)
  await page.goto('/vm-sync')
  await expect(page.getByRole('heading', { name: 'VM sync', level: 1 })).toBeVisible()
  await expect(page.getByRole('region', { name: 'sim-truenas' })).toContainText(
    'The credential was rejected',
  )
  await expectScreens(page, 'vmsync')

  await page.getByRole('button', { name: 'Sync now for sim-vcsim' }).click()
  await expect(page.getByText('Sync started')).toBeVisible()
  await page.getByRole('button', { name: 'History of sim-vcsim' }).click()
  const drawer = page.getByRole('dialog', { name: 'Sync history of sim-vcsim' })
  await expect(drawer).toContainText('1 created, 2 updated, 0 gone, 3 unchanged')
  await drawer.getByRole('button', { name: 'Close' }).click()

  await page.getByRole('button', { name: 'Add connection' }).click()
  const wizard = page.getByRole('dialog', { name: 'Add a connection' })
  await wizard.getByLabel('Name').fill('lab-vbox')
  await wizard.getByLabel('Type').selectOption('virtualbox')
  await wizard.getByLabel('Address').fill('ssh://10.99.10.30')
  await wizard.getByRole('button', { name: 'Test connection' }).click()
  await expect(wizard.getByText('The connection works.')).toBeVisible()
  await expect(wizard.getByRole('button', { name: 'Save connection' })).toBeDisabled()
  await wizard.getByLabel('Confirm fingerprint').check()
  await wizard.getByRole('button', { name: 'Save connection' }).click()
  await expect(page.getByText('Connection saved')).toBeVisible()
  await expect(page.getByRole('region', { name: 'lab-vbox' })).toBeVisible()

  await page.getByRole('button', { name: 'Delete lab-vbox' }).click()
  const del = page.getByRole('dialog', { name: 'Delete lab-vbox?' })
  await del.getByLabel('Archive VMs').check()
  await del.getByRole('button', { name: 'Delete connection' }).click()
  await expect(page.getByText('Connection deleted')).toBeVisible()
})

test('vm sync: failed test in plain words, prefilled route, empty, locked vault and operator hints', async ({
  page,
}) => {
  await page.goto('/vm-sync/connections/new?type=truenas&endpoint=https://10.99.1.99')
  const wizard = page.getByRole('dialog', { name: 'Add a connection' })
  await expect(wizard.getByLabel('Address')).toHaveValue('https://10.99.1.99')
  await wizard.getByLabel('Name').fill('dead-nas')
  await wizard.getByRole('button', { name: 'Test connection' }).click()
  await expect(wizard.getByRole('alert')).toContainText('Could not reach https://10.99.1.99')

  await page.setExtraHTTPHeaders({ 'x-nm-hypervisor': 'empty', 'x-nm-vault': 'locked' })
  await page.goto('/vm-sync')
  await expect(page.getByText('No hypervisor connections yet')).toBeVisible()
  await page.getByRole('button', { name: 'Add connection' }).click()
  await expect(
    page.getByText('The vault is locked; connections cannot be tested or synced'),
  ).toBeVisible()

  await page.setExtraHTTPHeaders({ 'x-nm-persona': 'operator' })
  await page.goto('/vm-sync')
  await expect(page.getByRole('button', { name: 'Add connection' })).toBeDisabled()
  await expect(
    page.getByText('Only the Owner can manage connections (hypervisor.manage)').first(),
  ).toBeVisible()
})
