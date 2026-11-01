const { launch, open, setup, SHOTS } = require('./lib');
(async () => {
  const b = await launch(); const { page } = await open(b, 'demo1-console.html');
  await page.getByTestId('setup').waitFor(); await setup(page); await page.getByTestId('nav-dashboard').waitFor();
  const base = page.url().split('#')[0];
  for (const [p, n] of [['dashboard','dash'],['inventory','inv'],['topology','topo'],['discovery','disc']]) { await page.goto(base + '#/' + p); await page.waitForTimeout(700); await page.screenshot({ path: SHOTS + '/d1-' + n + '-light.png' }); }
  await page.getByTestId('theme-toggle').click();
  for (const [p, n] of [['dashboard','dash'],['topology','topo']]) { await page.goto(base + '#/' + p); await page.waitForTimeout(700); await page.screenshot({ path: SHOTS + '/d1-' + n + '-dark.png' }); }
  await b.close();
})();
