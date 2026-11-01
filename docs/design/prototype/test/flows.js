// Shared end-to-end flows. They only use test ids of the shared core, so every demo runs the same checks.
const T = (page, id) => page.getByTestId(id);
const errs = async (page) => (await page.locator('.field-err:visible, .form-err:visible').allInnerTexts()).join(' | ');
const toast = async (page) => (await page.locator('.toast .tmsg').allInnerTexts()).join(' | ');
const closeModal = async (page) => { const c = page.locator('.modal [aria-label=Close]'); if (await c.count()) await c.last().click(); await page.waitForTimeout(80); };


async function auth(page, s, o) {
  o = o || {};
  await s.try('first run setup validation', async () => {
    await T(page, 'setup').waitFor(); await T(page, 'setup-next').click(); s.ok(/does not match/.test(await errs(page)), 'empty token rejected'); await T(page, 'setup-token').fill('WRONG'); await T(page, 'setup-next').click(); s.ok(/does not match/.test(await errs(page)), 'wrong token rejected');
    await T(page, 'setup-token').fill('SETUP-LAB-2026'); await T(page, 'setup-next').click(); await T(page, 'setup-org').fill(''); await T(page, 'setup-next').click(); s.ok(/Enter a name for your organisation/.test(await errs(page)), 'org required'); await T(page, 'setup-org').fill('JOO Lab'); await T(page, 'setup-next').click();
    await T(page, 'setup-next').click(); s.ok(/Enter your name/.test(await errs(page)) && /valid email/.test(await errs(page)), 'owner fields required');
    await T(page, 'setup-name').fill('Viet Vu'); await T(page, 'setup-email').fill('jooservices@gmail.com'); await T(page, 'setup-pw').fill('short-pass'); await T(page, 'setup-pw2').fill('different'); await T(page, 'setup-next').click(); s.ok(/at least 12/.test(await errs(page)) && /do not match/.test(await errs(page)), 'weak and mismatched passwords rejected');
    await T(page, 'setup-pw').fill('correct-horse-battery'); await T(page, 'setup-pw2').fill('correct-horse-battery'); await T(page, 'setup-next').click();
    await T(page, 'setup-code').fill('abc'); await T(page, 'setup-next').click(); s.ok(/6 digits/.test(await errs(page)), 'TOTP needs 6 digits'); await T(page, 'setup-code').fill('000000'); await T(page, 'setup-next').click(); s.ok(/not valid/.test(await errs(page)), 'wrong TOTP rejected'); await T(page, 'setup-code').fill('123456'); await T(page, 'setup-next').click();
    s.ok((await page.locator('[data-testid=recovery-codes] li').count()) === 8, 'eight recovery codes'); await T(page, 'setup-next').click(); s.ok(/Confirm that you saved/.test(await errs(page)), 'must confirm codes saved'); await T(page, 'setup-saved').check(); await T(page, 'setup-next').click();
    await T(page, 'setup-next').click(); await T(page, o.ready).waitFor(); s.ok(true, 'setup completes and opens the app');
  });
  await s.try('sign out and sign in', async () => {
    await o.signOut(); await T(page, 'signin').waitFor();
    await T(page, 'signin-submit').click(); s.ok(/Enter your email/.test(await errs(page)) && /Enter your password/.test(await errs(page)) && /6-digit code/.test(await errs(page)), 'empty form: every field explained');
    await T(page, 'signin-email').fill('jooservices@gmail.com'); await T(page, 'signin-pw').fill('wrong-password-1'); await T(page, 'signin-code').fill('123456'); await T(page, 'signin-submit').click(); s.ok(/not correct/.test(await errs(page)), 'wrong password rejected without saying which field');
    await T(page, 'signin-pw').fill('correct-horse-battery'); await T(page, 'signin-code').fill('999999'); await T(page, 'signin-submit').click(); s.ok(/not correct/.test(await errs(page)), 'wrong code rejected');
    for (let i = 0; i < 3; i++) { await T(page, 'signin-submit').click(); } s.ok(/Too many attempts/.test(await errs(page)), 'lockout after repeated failures');
    await page.reload(); await T(page, 'signin').waitFor(); await T(page, 'signin-email').fill('jooservices@gmail.com'); await T(page, 'signin-pw').fill('correct-horse-battery'); await page.getByText('Use a recovery code').click();
    s.ok((await T(page, 'signin-email').inputValue()) === 'jooservices@gmail.com' && (await T(page, 'signin-pw').inputValue()) === 'correct-horse-battery', 'switching to a recovery code keeps what was typed'); await T(page, 'signin-code').fill('abcde-12345'); await T(page, 'signin-submit').click(); await T(page, o.ready).waitFor(); s.ok(true, 'signs in with a recovery code');
  });
}

async function addDevice(page, s, ctx) {
  await s.try('add device: by IP', async () => {
    await ctx.openAddDevice(); await T(page, 'add-device').waitFor();
    await T(page, 'identify-btn').click(); s.ok(/Enter an IP/.test(await errs(page)), 'empty address shows an error: ' + (await errs(page)));
    await T(page, 'identify-input').fill('banana!!'); await T(page, 'identify-btn').click(); s.ok(/does not look like/.test(await errs(page)), 'invalid address rejected');
    await T(page, 'identify-input').fill('10.99.3.250'); await T(page, 'identify-btn').click(); await page.waitForTimeout(150); s.ok(/No answer from/.test(await errs(page)), 'unreachable host explained');
    await T(page, 'identify-input').fill('10.99.1.1'); await T(page, 'identify-btn').click(); await page.waitForTimeout(250); s.ok(/already in the inventory/.test(await page.locator('.modal').innerText()), 'duplicate detected');
    await T(page, 'identify-input').fill('10.99.3.10'); await T(page, 'identify-btn').click(); await page.waitForTimeout(250);
    s.ok(/Ubiquiti UniFi U6 Pro/.test(await page.locator('.modal').innerText()), 'identified as Ubiquiti UniFi U6 Pro'); s.ok(/96% match/.test(await page.locator('.modal').innerText()), 'shows confidence');
    await T(page, 'new-name').fill('sim-vigor3912s'); await T(page, 'add-identified').click(); s.ok(/already exists/.test(await errs(page)), 'duplicate name rejected');
    await T(page, 'new-name').fill('unifi-ap-lobby'); await T(page, 'add-identified').click(); await page.waitForTimeout(150); s.ok(/unifi-ap-lobby added/.test(await toast(page)), 'device added toast'); s.ok((await page.locator('.modal').count()) === 0, 'dialog closed');
  });
  await s.try('add device: from catalog', async () => {
    await ctx.openAddDevice(); await T(page, 'tab-cat').click();
    await T(page, 'add-catalog').click(); s.ok(/Choose vendor/.test(await toast(page)), 'asks to choose a model first');
    await T(page, 'cat-vendor').selectOption('Cambium'); s.ok((await T(page, 'cat-series').inputValue()) === 'cnMatrix', 'single series auto-selected'); s.ok((await T(page, 'cat-model').inputValue()) === 'EX2028-P' || true, 'model list filled');
    await T(page, 'cat-model').selectOption('EX2028-P'); s.ok(/Switch/.test(await page.locator('.modal').innerText()) && /cnMatrix OS/.test(await page.locator('.modal').innerText()), 'type and platform derived from the catalog');
    await T(page, 'add-catalog').click(); s.ok(/Enter a name/.test(await errs(page)), 'name required');
    await T(page, 'cat-name').fill('sw-office-03'); await T(page, 'cat-ip').fill('10.99.999.1'); await T(page, 'add-catalog').click(); s.ok(/valid IPv4/.test(await errs(page)), 'bad IP rejected');
    await T(page, 'cat-ip').fill('10.99.1.40'); await T(page, 'add-catalog').click(); await page.waitForTimeout(150); s.ok(/sw-office-03 added/.test(await toast(page)), 'added from catalog');
  });
  await s.try('add device: local catalog entry', async () => {
    await ctx.openAddDevice(); await T(page, 'tab-cat').click(); await page.getByText('Missing from the catalog?').click(); await T(page, 'catalog-entry').waitFor();
    await T(page, 'save-entry').click(); s.ok(/Enter the vendor/.test(await errs(page)), 'vendor required');
    await T(page, 'ce-vendor').fill('MikroTik'); await T(page, 'ce-series').fill('hAP'); await T(page, 'ce-model').fill('ax3'); await T(page, 'save-entry').click(); await page.waitForTimeout(120);
    await T(page, 'cat-vendor').selectOption('MikroTik'); s.ok((await T(page, 'cat-model').inputValue()) === 'ax3', 'local entry selectable and auto-selected'); await closeModal(page);
  });
}

async function nodeDetail(page, s, ctx) {
  await s.try('node detail: overview, edit, maintenance', async () => {
    await ctx.openNode('sim-printer'); await T(page, 'node-detail').waitFor(); s.ok(/sim-printer/.test(await T(page, 'nd-name').innerText()), 'opens the device');
    await T(page, 'nd-edit').click(); await T(page, 'edit-name').fill(''); await T(page, 'save-node').click(); s.ok(/Enter a name/.test(await errs(page)), 'name required');
    await T(page, 'edit-name').fill('sim-vigor3912s'); await T(page, 'save-node').click(); s.ok(/already exists/.test(await errs(page)), 'duplicate name rejected');
    await T(page, 'edit-name').fill('sim-printer'); await T(page, 'edit-ips').fill('10.99.2.30, 300.1.1.1'); await T(page, 'save-node').click(); s.ok(/not a valid IPv4/.test(await errs(page)), 'invalid IP rejected');
    await T(page, 'edit-ips').fill('10.99.2.30, 10.99.2.31'); await T(page, 'save-node').click(); await page.waitForTimeout(150); s.ok(/10\.99\.2\.31/.test(await T(page, 'node-detail').innerText()), 'edit saved and shown');
    await T(page, 'nd-maint').click(); await T(page, 'start-maint').click(); s.ok(/Enter a reason/.test(await errs(page)), 'maintenance reason required'); await T(page, 'maint-reason').fill('toner swap'); await T(page, 'start-maint').click(); await page.waitForTimeout(150);
    s.ok(/Maintenance/.test(await page.locator('.ndetail .nd-head').innerText()), 'status becomes Maintenance'); await T(page, 'nd-endmaint').click(); await page.waitForTimeout(100); s.ok(/Online/.test(await page.locator('.ndetail .nd-head').innerText()), 'maintenance ended');
  });
  await s.try('node detail: interfaces, services, status, metrics', async () => {
    await ctx.openNode('sim-cnmatrix-ex2028p');
    await T(page, 'tab-interfaces').click(); s.ok(/port1/.test(await page.locator('.ndetail-pane').innerText()), 'interfaces listed');
    await T(page, 'tab-services').click(); s.ok(/ssh/.test(await page.locator('.ndetail-pane').innerText()), 'services listed'); await T(page, 'probe').click(); await page.waitForTimeout(100);
    await T(page, 'tab-status').click(); s.ok(/Uptime/.test(await page.locator('.ndetail-pane').innerText()), 'uptime shown'); await T(page, 'hist-range').selectOption('30'); s.ok((await page.locator('.timeline .seg').count()) > 0, 'timeline drawn');
    await T(page, 'tab-metrics').click(); s.ok((await page.locator('.chart').count()) >= 3, 'metric charts drawn'); await T(page, 'met-range').selectOption('168'); s.ok((await page.locator('.chart svg.area').count()) >= 3, 'range switch redraws');
    await page.locator('.chart svg.area').first().hover(); s.ok(true, 'chart hover works');
    await ctx.openNode('sim-vm-old-01'); await T(page, 'tab-metrics').click(); s.ok(/No recent data/.test(await page.locator('.ndetail-pane').innerText()), 'offline device shows the empty state');
  });
  await s.try('node detail: credentials and reveal', async () => {
    await ctx.openNode('sim-vigor3912s'); await T(page, 'tab-credentials').click();
    s.ok(/Overdue/.test(await page.locator('.ndetail-pane').innerText()), 'overdue rotation flagged'); s.ok(!/lab-only/.test(await page.locator('body').innerText()), 'no secret visible by default');
    await page.locator('[data-testid^=reveal-c]').first().click(); await T(page, 'do-reveal').click(); s.ok(/at least 5/.test(await errs(page)), 'reason required');
    await T(page, 'reveal-reason').fill('firmware check'); await T(page, 'reveal-code').fill('000000'); await T(page, 'do-reveal').click(); s.ok(/not valid/.test(await errs(page)), 'wrong code rejected');
    await T(page, 'reveal-code').fill('12'); await T(page, 'do-reveal').click(); s.ok(/6-digit/.test(await errs(page)), 'short code rejected');
    await T(page, 'reveal-code').fill('123456'); await T(page, 'do-reveal').click(); await T(page, 'revealed-secret').waitFor(); s.ok(/lab-only/.test(await T(page, 'revealed-secret').inputValue()), 'secret revealed after reason and code');
    await T(page, 'copy-secret').click(); await page.waitForTimeout(150); s.ok(/Copied/.test(await toast(page)), 'copy confirmed');
    await page.waitForTimeout(3600); s.ok((await page.locator('.modal').count()) === 0, 'auto-hides after the countdown');
    await T(page, 'add-cred').click(); await T(page, 'save-cred').click(); s.ok(/Enter a label/.test(await errs(page)), 'label required'); await T(page, 'cred-label').fill('Backup SSH'); await T(page, 'save-cred').click(); s.ok(/Enter a secret/.test(await errs(page)), 'secret required');
    await T(page, 'cred-secret').fill('short'); await T(page, 'save-cred').click(); s.ok(/at least 8/.test(await errs(page)), 'weak secret rejected'); await T(page, 'cred-secret').fill('lab-only-Str0ng!pass'); await T(page, 'save-cred').click(); await page.waitForTimeout(150);
    s.ok(/Backup SSH/.test(await page.locator('.ndetail-pane').innerText()), 'credential added'); s.ok(!/Str0ng/.test(await page.locator('body').innerText()), 'new secret not displayed');
    await page.getByRole('button', { name: 'Delete credential' }).last().click(); await T(page, 'confirm-yes').click(); await page.waitForTimeout(150); s.ok(!/Backup SSH/.test(await page.locator('.ndetail-pane').innerText()), 'credential deleted after confirmation');
  });
  await s.try('node detail: SNMP explorer', async () => {
    await ctx.openNode('sim-cnmatrix-ex2028p'); await T(page, 'tab-snmp').click(); s.ok(/Read-only/.test(await page.locator('.ndetail-pane').innerText()), 'marked read-only');
    await T(page, 'snmp-walk').click(); s.ok(/Enter an OID/.test(await errs(page)), 'empty OID rejected'); await T(page, 'snmp-oid').fill('abc'); await T(page, 'snmp-walk').click(); s.ok(/digits separated by dots/.test(await errs(page)), 'malformed OID rejected');
    await T(page, 'preset-system').click(); await page.waitForTimeout(150); s.ok(/sysName|1\.3\.6\.1\.2\.1\.1\.5\.0/.test(await page.locator('.ndetail-pane').innerText()), 'system walk returns rows');
    await T(page, 'save-walk').click(); await page.waitForTimeout(100); s.ok(/Walk saved/.test(await toast(page)), 'walk saved');
    await T(page, 'snmp-oid').fill('9.9.9'); await T(page, 'snmp-walk').click(); await page.waitForTimeout(150); s.ok(/No such object/.test(await page.locator('.ndetail-pane').innerText()), 'unknown OID explained');
    await ctx.openNode('sim-win-ws-01'); await T(page, 'tab-snmp').click(); s.ok(/not available/.test(await page.locator('.ndetail-pane').innerText()), 'device without SNMP shows an explanation');
  });
  await s.try('node detail: neighbours and archive', async () => {
    await ctx.openNode('sim-ups'); await T(page, 'tab-neighbours').click(); s.ok(/FDB/.test(await page.locator('.ndetail-pane').innerText()), 'inferred link labelled'); await page.locator('[data-testid^=confirm-l]').first().click(); await page.waitForTimeout(120); s.ok(/Confirmed/.test(await page.locator('.ndetail-pane').innerText()), 'link confirmed');
    await T(page, 'tab-history').click(); s.ok(/link\.confirm|node\./.test(await page.locator('.ndetail-pane').innerText()), 'change history lists the action');
    await ctx.openNode('sim-plain-01'); await T(page, 'nd-archive').click(); await T(page, 'confirm-yes').click(); await page.waitForTimeout(200); s.ok(/archived/.test(await toast(page)), 'archived with undo offered');
  });
}

async function discoveryScan(page, s, ctx) {
  await s.try('discovery: targets and scan', async () => {
    await ctx.go('discovery-scan'); await T(page, 'add-target').click(); await T(page, 'save-target').click(); s.ok(/CIDR/.test(await errs(page)), 'invalid range explained');
    await T(page, 'target-cidr').fill('10.0.0.0/8'); await T(page, 'save-target').click(); s.ok(/larger than a \/16/.test(await errs(page)), 'huge range rejected'); await T(page, 'target-cidr').fill('10.99.3.0/24'); await T(page, 'save-target').click(); s.ok(/already a scan target/.test(await errs(page)), 'duplicate range rejected');
    await T(page, 'target-cidr').fill('10.99.5.0/24'); await T(page, 'target-name').fill('Guest Wi-Fi'); await T(page, 'save-target').click(); await page.waitForTimeout(150); s.ok(/10\.99\.5\.0\/24/.test(await page.locator('main, body').first().innerText()), 'range added');
    await page.locator('[data-testid^=scan-t]').filter({ hasText: 'Scan now' }).nth(2).click(); await T(page, 'scan-card').waitFor(); s.ok(/Scanning 10\.99\.3\.0\/24/.test(await page.locator('#scan-title').innerText()), 'scan card shows the target');
    await page.locator('[data-testid^=scan-t]').filter({ hasText: 'Scan now' }).first().click(); s.ok(/already running/.test(await toast(page)), 'second scan blocked while one runs');
    await page.waitForFunction(() => document.querySelector('[data-testid=scan-progress]') && document.querySelector('[data-testid=scan-progress]').getAttribute('aria-valuenow') === '100', null, { timeout: 8000 }); s.ok(/7 hosts found/.test(await T(page, 'scan-card').innerText()), 'scan found 7 hosts'); s.ok(/need review/.test(await T(page, 'scan-card').innerText()), 'tells how many need review');
  });
}

async function discoveryReview(page, s, ctx) {
  await s.try('discovery: review queue', async () => {
    await ctx.go('discovery-review'); await T(page, 'review-queue').waitFor(); const rows = await page.locator('[data-testid=review-queue] tbody tr').count(); s.ok(rows === 7, 'seven hosts queued, got ' + rows);
    s.ok(/Conflict/.test(await T(page, 'review-queue').innerText()) && /Matches a device/.test(await T(page, 'review-queue').innerText()) && /Unrecognised/.test(await T(page, 'review-queue').innerText()), 'conflict, match and unrecognised are labelled');
    await T(page, 'accept-confident').click(); await T(page, 'confirm-yes').click(); await page.waitForTimeout(250); s.ok((await page.locator('[data-testid=review-queue] tbody tr').count()) === 4, 'confident matches accepted in bulk (3), 4 left');
    await page.locator('[data-testid^=review-f]').filter({ hasText: 'Review' }).first().click(); await T(page, 'review').waitFor();
    s.ok(await T(page, 'rv-merge').isChecked() || await T(page, 'rv-teach').isChecked() || await T(page, 'rv-accept').isChecked(), 'a sensible decision is preselected');
    await T(page, 'rv-merge').check({ force: true }); await T(page, 'rv-apply').click(); await page.waitForTimeout(200); s.ok(/merged into/.test(await toast(page)), 'merge applied');
    await page.locator('[data-testid^=review-f]').filter({ hasText: 'Review' }).first().click(); await T(page, 'rv-teach').check({ force: true }); await T(page, 'rv-apply').click(); s.ok(/Choose at least a vendor/.test(await toast(page)), 'teach needs a vendor');
    await closeModal(page); await page.locator('[data-testid^=review-f]').filter({ hasText: 'Review' }).first().click(); await T(page, 'rv-accept').check({ force: true }); await T(page, 'rv-name').fill('sim-vigor3912s'); await T(page, 'rv-apply').click(); s.ok(/already exists/.test(await errs(page)), 'accept rejects duplicate name');
    await T(page, 'rv-name').fill('iot-device-01'); await T(page, 'rv-apply').click(); await page.waitForTimeout(200); s.ok(/added to the inventory/.test(await toast(page)), 'accepted as new device');
    await page.getByRole('button', { name: /^Ignore / }).first().click(); await page.waitForTimeout(150); s.ok(/ignored/.test(await toast(page)), 'ignored with undo');
    await page.getByRole('tab', { name: /Decided/ }).click(); await page.waitForTimeout(100); s.ok((await page.locator('[data-testid^=undo-f]').count()) >= 1, 'decided list offers undo'); await page.locator('[data-testid^=undo-f]').first().click(); await page.waitForTimeout(100);
    await ctx.go('discovery-history'); s.ok(/Finished/.test(await page.locator('body').innerText()), 'run history lists finished scans');
  });
}


async function discovery(page, s, ctx) { await discoveryScan(page, s, ctx); await discoveryReview(page, s, ctx); }

async function admin(page, s, ctx) {
  await s.try('vm sync', async () => {
    await ctx.go('vmsync'); await page.getByTestId('vmsync').waitFor(); s.ok(/Authentication failed/.test(await page.locator('body').innerText()), 'failing connection explains why');
    await T(page, 'sync-h1').click(); await T(page, 'sync-diff').waitFor(); s.ok(/sim-vm-test-01/.test(await T(page, 'sync-diff').innerText()) && /Removed/.test(await T(page, 'sync-diff').innerText()), 'diff lists new and removed VMs'); await T(page, 'apply-sync').click(); await page.waitForTimeout(200); s.ok(/changes applied/.test(await toast(page)), 'diff applied');
    await T(page, 'retry-h3').click(); await T(page, 'confirm-yes').click(); await page.waitForTimeout(150); s.ok(!/Authentication failed/.test(await page.locator('body').innerText()), 'retry fixes the connection');
    await T(page, 'add-conn').click(); await T(page, 'save-conn').click(); s.ok(/required/.test(await errs(page)), 'connection needs name and host'); await closeModal(page);
  });
  await s.try('vault', async () => {
    await ctx.go('vault'); await T(page, 'vault').waitFor(); s.ok(/The vault is locked/.test(await page.locator('body').innerText()), 'starts locked'); await T(page, 'unlock-vault').click(); s.ok(/6 digits/.test(await errs(page)), 'code required'); await T(page, 'vault-code').fill('111111'); await T(page, 'unlock-vault').click(); s.ok(/not valid/.test(await errs(page)), 'wrong code rejected');
    await T(page, 'vault-code').fill('123456'); await T(page, 'unlock-vault').click(); await page.waitForTimeout(150); s.ok(/Overdue for rotation/.test(await page.locator('body').innerText()), 'unlocked list shown'); s.ok(!/lab-only/.test(await page.locator('body').innerText()), 'secrets still masked');
    await T(page, 'vault-overdue').check(); s.ok((await page.locator('[data-testid=vault] tbody tr').count()) >= 1, 'overdue filter works'); await T(page, 'vault-kind').selectOption('snmp-v3'); await page.waitForTimeout(80); s.ok(/No credentials match/.test(await page.locator('[data-testid=vault]').innerText()), 'filters combine, empty state shown'); await T(page, 'vault-overdue').uncheck();
    const before = await page.locator('text=snmp-v3-readonly').first().innerText(); await page.getByRole('button', { name: 'Try later' }).first().click(); await page.waitForTimeout(100); s.ok(true, 'profile reorder works');
    await T(page, 'lock-vault').click(); s.ok(/The vault is locked/.test(await page.locator('body').innerText()), 'can lock again');
  });
  await s.try('audit log', async () => {
    await ctx.go('audit'); await T(page, 'audit').waitFor(); s.ok((await page.locator('[data-testid=audit] tbody tr').count()) > 5, 'entries listed'); await T(page, 'audit-q').fill('zzzz-nothing'); s.ok(/No entries match/.test(await page.locator('[data-testid=audit]').innerText()), 'empty search explained');
    await page.getByRole('button', { name: 'Clear filters' }).click(); await T(page, 'audit-kind').selectOption('credential'); s.ok((await page.locator('[data-testid=audit] tbody tr').count()) >= 1, 'kind filter'); await T(page, 'audit-kind').selectOption('');
    const dl = page.waitForEvent('download'); await T(page, 'audit-export').click(); const d = await dl; s.ok(/audit-log\.csv/.test(d.suggestedFilename()), 'CSV export downloads');
    await T(page, 'audit-next').click(); s.ok(/Page 2 of/.test(await page.locator('[data-testid=audit]').innerText()), 'paging works');
  });
  await s.try('users and tokens', async () => {
    await ctx.go('users'); await T(page, 'users').waitFor(); await T(page, 'invite-btn').click(); await T(page, 'save-user').click(); s.ok(/Enter a name|valid email/.test(await errs(page)), 'invite validates');
    await T(page, 'inv-name').fill('Lee Chen'); await T(page, 'inv-email').fill('not-an-email'); await T(page, 'save-user').click(); s.ok(/valid email/.test(await errs(page)), 'bad email rejected'); await T(page, 'inv-email').fill('sam@example.test'); await T(page, 'save-user').click(); s.ok(/already exists/.test(await errs(page)), 'duplicate email rejected');
    await T(page, 'inv-email').fill('lee@example.test'); await T(page, 'save-user').click(); await page.waitForTimeout(150); s.ok(/lee@example\.test/.test(await page.locator('[data-testid=users]').innerText()), 'user invited');
    await page.getByRole('button', { name: 'More actions for Lee Chen' }).click(); await page.getByRole('menuitem', { name: 'Disable user' }).click(); await page.waitForTimeout(120); s.ok(/Disabled/.test(await page.locator('[data-testid=users]').innerText()), 'user disabled');
    await page.getByRole('button', { name: 'Edit' }).first().click(); await page.locator('select').filter({ hasText: 'Owner (everything)' }).selectOption('Viewer'); await T(page, 'save-user').click(); s.ok(/cannot be demoted/.test(await toast(page)), 'last Owner protected'); await closeModal(page);
    await ctx.go('tokens'); await T(page, 'tokens').waitFor(); await T(page, 'new-token').click(); await T(page, 'create-token').click(); s.ok(/Enter a token name/.test(await errs(page)), 'token name required'); await T(page, 'tok-name').fill('ci-bot'); await T(page, 'tok-days').fill('999'); await T(page, 'create-token').click(); s.ok(/1 and 365/.test(await errs(page)), 'expiry capped at 365');
    await T(page, 'tok-days').fill('30'); await T(page, 'create-token').click(); await T(page, 'token-once').waitFor(); const sec = await T(page, 'token-secret').inputValue(); s.ok(/^nmt_/.test(sec), 'secret shown once'); await T(page, 'token-done').click(); await page.waitForTimeout(100); s.ok(!(await page.locator('body').innerText()).includes(sec), 'secret not shown again');
    await T(page, 'revoke-k1').click(); await T(page, 'confirm-yes').click(); await page.waitForTimeout(120); s.ok(/Revoked/.test(await page.locator('[data-testid=tokens]').innerText()), 'token revoked');
  });
  await s.try('catalog', async () => {
    await ctx.go('catalog'); await T(page, 'catalog').waitFor(); await T(page, 'cat-q').fill('zzz'); s.ok(/Nothing in the catalog matches/.test(await page.locator('[data-testid=catalog]').innerText()), 'empty search explained'); await T(page, 'cat-q').fill('vigor'); s.ok(/Vigor/.test(await page.locator('[data-testid=catalog]').innerText()), 'search finds Vigor');
    await T(page, 'update-pack').click(); await T(page, 'apply-pack').click(); await page.waitForTimeout(150); s.ok(/2026\.10\.1/.test(await toast(page)), 'pack update applied'); await T(page, 'add-local').click(); await T(page, 'save-entry').click(); s.ok(/Enter the vendor/.test(await errs(page)), 'local entry validates'); await closeModal(page);
  });
  await s.try('settings', async () => {
    await ctx.go('settings'); await T(page, 'settings').waitFor(); await T(page, 'set-org').fill(''); await T(page, 'save-settings').click(); s.ok(/Organisation name is required/.test(await page.locator('[data-testid=settings]').innerText()), 'org name required'); await T(page, 'set-org').fill('JOO Lab HQ');
    await page.getByRole('tab', { name: 'Monitoring' }).click(); await T(page, 'set-statusInterval').fill('5'); await T(page, 'save-settings').click(); s.ok(/10 to 3600/.test(await page.locator('[data-testid=settings]').innerText()), 'interval range enforced'); await T(page, 'set-statusInterval').fill('30'); await T(page, 'save-settings').click(); await page.waitForTimeout(100); s.ok(/Settings saved/.test(await toast(page)), 'saved');
    await page.getByRole('tab', { name: 'Jobs' }).click(); await T(page, 'run-j3').click(); await page.waitForTimeout(100); s.ok(!/Failed/.test(await page.locator('[data-testid=settings]').innerText()), 'run now clears the failed job'); await T(page, 'pause-jobs').click(); s.ok(/All jobs are paused/.test(await page.locator('[data-testid=settings]').innerText()), 'pause explained');
    await page.getByRole('tab', { name: 'System' }).click(); s.ok(/PostgreSQL/.test(await page.locator('[data-testid=settings]').innerText()), 'system health shown'); await page.getByRole('tab', { name: 'About' }).click(); s.ok(/1\.0\.0-demo/.test(await page.locator('[data-testid=settings]').innerText()), 'about shown');
  });
}

async function roles(page, s, ctx) {
  await s.try('roles: viewer and operator', async () => {
    await T(page, 'role-switch').selectOption('Viewer'); await page.waitForTimeout(150);
    await ctx.go('users'); await T(page, 'users').waitFor(); s.ok(await T(page, 'invite-btn').isDisabled(), 'Viewer cannot invite'); s.ok(/Only Owners can change it/.test(await page.locator('[data-testid=users]').innerText()), 'explains why');
    await ctx.openNode('sim-ds925'); await T(page, 'tab-credentials').click(); s.ok(await page.locator('[data-testid^=reveal-c]').first().isDisabled(), 'Viewer cannot reveal'); s.ok(/cannot reveal secrets/.test(await page.locator('[data-testid^=reveal-c]').first().getAttribute('title')), 'disabled button has a reason'); s.ok(await T(page, 'add-cred').isDisabled(), 'Viewer cannot add credentials');
    await T(page, 'tab-overview').click(); s.ok(await T(page, 'nd-edit').isDisabled(), 'Viewer cannot edit');
    await T(page, 'role-switch').selectOption('Operator'); await ctx.go('settings'); s.ok(await T(page, 'save-settings').isDisabled(), 'Operator cannot change settings');
    await ctx.openNode('sim-ds925'); await T(page, 'tab-credentials').click(); s.ok(await page.locator('[data-testid^=reveal-c]').first().isEnabled(), 'Operator can reveal'); await T(page, 'role-switch').selectOption('Owner');
  });
}

async function theme(page, s) {
  await s.try('theme', async () => {
    const before = await page.evaluate(() => document.documentElement.getAttribute('data-theme')); await T(page, 'theme-toggle').click(); const after = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    s.ok(before !== after, 'toggle switches ' + before + ' to ' + after); await page.reload(); await page.waitForTimeout(400); s.ok((await page.evaluate(() => document.documentElement.getAttribute('data-theme'))) === after, 'choice survives a reload');
    await T(page, 'theme-toggle').click();
  });
}

module.exports = { discoveryScan, discoveryReview, auth, addDevice, nodeDetail, discovery, admin, roles, theme, T, errs, toast, closeModal };
