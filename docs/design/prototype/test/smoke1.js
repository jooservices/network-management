const { launch, open, suite, setup, SHOTS } = require('./lib');
(async () => {
  const b = await launch(); const s = suite('demo1 smoke'); const { page, errors, reqs } = await open(b, 'demo1-console.html');
  await s.try('setup wizard', async () => { await page.getByTestId('setup').waitFor(); await setup(page); await page.getByTestId('nav-dashboard').waitFor(); s.ok(true, 'reached the app'); });
  const pages = ['dashboard', 'inventory', 'topology', 'metrics', 'discovery', 'vmsync', 'vault', 'audit', 'users', 'tokens', 'catalog', 'settings'];
  for (const p of pages) await s.try('page ' + p, async () => { await page.goto(page.url().split('#')[0] + '#/' + p); await page.waitForTimeout(500); const h = await page.locator('main h1, main h2').first().innerText(); s.ok(h.length > 0, p + ' shows a heading: ' + h); });
  await page.screenshot({ path: SHOTS + '/d1-smoke.png' });
  console.log('console errors:', errors.length ? errors : 'none'); console.log('external requests:', reqs.length ? reqs : 'none');
  s.ok(errors.length === 0, 'no console errors'); s.ok(reqs.length === 0, 'no network requests');
  const f = s.done(); await b.close(); process.exit(f ? 1 : 0);
})();
