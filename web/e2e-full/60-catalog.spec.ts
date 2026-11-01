import { apiJson, axeClean, AUTH_FILE, expect, test } from './helpers'

test.use({ storageState: AUTH_FILE })

const run = Date.now().toString(36)

test.describe.configure({ mode: 'serial' })

test('Models tab lists the pack, searches by alias and ignores accents', async ({ page }) => {
  await page.goto('/catalog')
  await expect(page.getByRole('heading', { name: 'Catalog' })).toBeVisible()
  const table = page.getByRole('table')
  await expect(table.getByRole('button', { name: /Vigor 3912S/ })).toBeVisible()
  const search = page.getByRole('searchbox', { name: 'Search the catalog' })
  await search.fill('vigor')
  await expect(page).toHaveURL(/q=vigor/)
  await expect(table.getByRole('button', { name: /Vigor 3912S/ })).toBeVisible()
  // accent-insensitive: the API folds accents, so a accented query still finds the model
  await search.fill('vígór 3912')
  await expect(table.getByRole('button', { name: /Vigor 3912S/ })).toBeVisible()
  await search.fill('zzzz-no-such-model')
  await expect(page.getByText('No catalog entries match "zzzz-no-such-model"')).toBeVisible()
  await page.getByRole('button', { name: 'Clear search' }).click()
  await expect(table.getByRole('button', { name: /Vigor 3912S/ })).toBeVisible()
  await axeClean(page, 'catalog models')
})

test('model detail panel shows specs and is read-only for pack entries', async ({ page }) => {
  await page.goto('/catalog?q=vigor+3912')
  await page
    .getByRole('button', { name: /Vigor 3912S/ })
    .first()
    .click()
  const panel = page.getByRole('complementary', { name: /Details of/ })
  await expect(panel).toBeVisible()
  await expect(panel.getByText('Pack entry, read-only')).toBeVisible()
  await expect(panel.getByText('sysObjectID prefixes')).toBeVisible()
  await expect(panel.getByText('1.3.6.1.4.1.7367')).toBeVisible()
  await expect(panel.getByText('DrayTek', { exact: true })).toBeVisible()
  await expect(page).toHaveURL(/entry=/)
  // pack rows offer no retire button
  await expect(page.getByRole('button', { name: /^Retire / })).toHaveCount(0)
  await panel.getByRole('button', { name: 'Close details' }).click()
  await expect(panel).toBeHidden()
})

test('vendors and series show counts; used filter and Used-by link work', async ({ page }) => {
  await page.goto('/catalog?tab=vendors')
  await expect(page.getByRole('cell', { name: /\d+ series · \d+ models/ }).first()).toBeVisible()
  await page.goto('/catalog?tab=series')
  await expect(page.getByRole('cell', { name: /\d+ models/ }).first()).toBeVisible()
  // sample lab devices use catalog models
  const used = await apiJson(page, 'GET', '/catalog/models?used=true')
  expect(used.body.total).toBeGreaterThan(0)
  await page.goto('/catalog?used=1')
  await expect(page.getByLabel('Used by devices')).toBeChecked()
  const row = page.getByRole('row').nth(1)
  await row.getByRole('button').first().click()
  const link = page.getByRole('link', { name: 'Show these devices' })
  await expect(link).toBeVisible()
  await link.click()
  await expect(page).toHaveURL(/\/inventory\?q=/)
  await expect(page.getByRole('heading', { name: 'Inventory' })).toBeVisible()
})

test('Pack tab shows the loaded pack version and counts', async ({ page }) => {
  const info = await apiJson(page, 'GET', '/catalog/pack')
  expect(info.status).toBe(200)
  await page.goto('/catalog?tab=pack')
  await expect(page.getByTestId('pack-version')).toHaveText(info.body.version)
  await expect(page.getByTestId('pack-count-models')).toHaveText(String(info.body.counts.models))
  await axeClean(page, 'catalog pack')
})

test('add a local vendor, series, model; validation, slug preview, review flag, retire and restore', async ({
  page,
}) => {
  const vendor = `E2E Vendor ${run}`
  const model = `Edge ${run} X1`
  await page.goto('/catalog?tab=vendors')
  await page.getByRole('button', { name: 'Add local entry' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add local vendor' })
  // invalid first
  await dialog.getByRole('button', { name: 'Add entry' }).click()
  await expect(dialog.getByText('Enter a name of up to 120 characters.')).toBeVisible()
  await dialog.getByLabel('Name').fill(vendor)
  await expect(dialog.getByTestId('slug-preview')).toContainText(`local/e2e-vendor-${run}`)
  await dialog.getByRole('button', { name: 'Add entry' }).click()
  await expect(page.getByText(`Added local vendor ${vendor}.`)).toBeVisible()
  await expect(dialog).toBeHidden()

  // duplicate is refused in plain words
  await page.getByRole('button', { name: 'Add local entry' }).click()
  await page.getByRole('dialog').getByLabel('Name').fill(vendor)
  await page.getByRole('dialog').getByRole('button', { name: 'Add entry' }).click()
  await expect(page.getByText('An entry with this name already exists here.')).toBeVisible()
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()

  // a model under the new vendor needs a category
  await page.goto('/catalog?tab=models')
  await page.getByRole('button', { name: 'Add local entry' }).click()
  const md = page.getByRole('dialog', { name: 'Add local model' })
  await md.getByLabel('Name').fill(model)
  await md.getByRole('button', { name: 'Add entry' }).click()
  await expect(md.getByText('Choose the vendor.')).toBeVisible()
  await expect(md.getByText('Choose a category.')).toBeVisible()
  await md.getByLabel('Vendor').selectOption({ label: vendor })
  await md.getByLabel('Category').selectOption('router')
  await md.getByLabel('sysObjectID prefixes (optional)').fill('1.3.6.1.4.1.99999')
  await md.getByLabel('Aliases (optional)').fill(`Épsilon ${run}`)
  await md.getByRole('button', { name: 'Add entry' }).click()
  await expect(page.getByText(`Added local model ${model}.`)).toBeVisible()

  // server side effect
  const found = await apiJson(page, 'GET', `/catalog/models?q=${encodeURIComponent(model)}`)
  expect(found.body.items[0].slug).toBe(`local/edge-${run}-x1`)
  expect(found.body.items[0].needs_review).toBe(true)
  expect(found.body.items[0].source).toBe('local')

  // needs-review filter finds it; alias search with accent folding works
  await page.goto('/catalog?review=1')
  await expect(page.getByRole('button', { name: model, exact: true })).toBeVisible()
  await page.goto(`/catalog?q=epsilon+${run}`)
  await expect(page.getByRole('button', { name: model, exact: true })).toBeVisible()
  await page.getByRole('button', { name: model, exact: true }).click()
  await expect(page.getByRole('complementary').getByText('Needs review')).toBeVisible()

  // retire with confirmation, then restore
  await page.getByRole('button', { name: `Retire ${model}` }).click()
  const confirm = page.getByRole('dialog', { name: `Retire ${model}?` })
  await confirm.getByRole('button', { name: 'Retire' }).click()
  await expect(page.getByText(`Retired ${model}.`)).toBeVisible()
  await expect(page.getByRole('button', { name: model, exact: true })).toHaveCount(0) // hidden from the default list
  const hidden = await apiJson(page, 'GET', `/catalog/models?q=${encodeURIComponent(model)}`)
  // the search is fuzzy, so other runs' entries may match: only this entry must be gone
  expect(hidden.body.items.map((i: { name: string }) => i.name)).not.toContain(model)
  await page.getByLabel('Show retired').check()
  await expect(page.getByRole('button', { name: model, exact: true })).toBeVisible()
  await page.getByRole('button', { name: `Restore ${model}` }).click()
  await page
    .getByRole('dialog', { name: `Restore ${model}?` })
    .getByRole('button', { name: 'Restore' })
    .click()
  await expect(page.getByText(`Restored ${model}.`)).toBeVisible()

  // audit trail
  const audit = await apiJson(page, 'GET', '/audit?action=catalog.model.retired')
  expect(audit.status).toBe(200)
})

test('pack entries cannot be retired through the API', async ({ page }) => {
  const list = await apiJson(page, 'GET', '/catalog/models?q=vigor')
  const res = await apiJson(page, 'POST', `/catalog/models/${list.body.items[0].id}/retire`)
  expect(res.status).toBe(409)
})

test('the node editor picker finds a catalog model and fills the device fields', async ({
  page,
}) => {
  await page.goto('/inventory')
  await page.getByRole('button', { name: 'Add a device' }).click()
  const dialog = page.getByRole('dialog')
  const picker = dialog.getByRole('combobox', { name: 'Catalog identity' })
  await picker.fill('vigor')
  const option = page.getByRole('option', { name: /DrayTek · .*Vigor 3912S|DrayTek · Vigor 3912S/ })
  await expect(option).toBeVisible()
  await option.click()
  await expect(dialog.getByLabel('Vendor', { exact: true })).toHaveValue('DrayTek')
  await expect(dialog.getByLabel('Model', { exact: true })).toHaveValue(/Vigor 3912S/)
  await expect(dialog.getByLabel('Platform', { exact: true })).not.toHaveValue('')
  // alias search and the free-text fallback
  await picker.fill('draytek vigor 3912')
  await expect(page.getByRole('listbox').getByRole('option').first()).toBeVisible()
  await picker.fill('zzzz-not-there')
  await expect(page.getByText('No matches')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Not in list? Add a local model' })).toBeVisible()
  await axeClean(page, 'node editor picker')
})

test('"Not in list?" adds a local model and selects it in the picker', async ({ page }) => {
  const model = `Picker ${run} P1`
  await page.goto('/inventory')
  await page.getByRole('button', { name: 'Add a device' }).click()
  const editor = page.getByRole('dialog').first()
  await editor.getByRole('button', { name: 'Not in list? Add a local model' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add local model' })
  await dialog.getByLabel('Name').fill(model)
  await dialog.getByLabel('Vendor').selectOption({ label: 'DrayTek' })
  await dialog.getByLabel('Category').selectOption('router')
  await dialog.getByRole('button', { name: 'Add entry' }).click()
  await expect(dialog).toBeHidden()
  // the node editor is still open and was not submitted
  await expect(editor.getByLabel('Model', { exact: true })).toHaveValue(model)
  await expect(editor.getByLabel('Vendor', { exact: true })).toHaveValue('DrayTek')
  await editor.getByRole('combobox', { name: 'Catalog identity' }).fill('Picker ' + run)
  await expect(page.getByRole('option', { name: new RegExp(model) })).toBeVisible()
})

test('catalog works in the dark theme without accessibility problems', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/catalog')
  await expect(page.getByRole('button', { name: /Vigor 3912S/ }).first()).toBeVisible()
  await axeClean(page, 'catalog dark')
})
