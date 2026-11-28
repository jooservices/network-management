const path = require('path');
// the browser tools come from web/node_modules (run `npm ci` in web/); NM_NODE_MODULES points to another folder
const FE = process.env.NM_NODE_MODULES || path.join(__dirname, '..', '..', '..', '..', 'web', 'node_modules');
const { chromium } = require(FE + '/playwright');
const DIST = path.join(__dirname, '..', '..');
const SHOTS = path.join(__dirname, '..', 'shots');
require('fs').mkdirSync(SHOTS, { recursive: true });

async function launch() { return chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] }); }
async function open(browser, file, o) {
  o = o || {};
  const ctx = await browser.newContext({ viewport: { width: o.w || 1440, height: o.h || 900 }, colorScheme: o.scheme || 'light', permissions: ['clipboard-read', 'clipboard-write'], acceptDownloads: true });
  const page = await ctx.newPage(); page.setDefaultTimeout(o.timeout || 6000); const errors = []; const reqs = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.type() + ': ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('request', (r) => { const u = r.url(); if (!u.startsWith('file:') && !u.startsWith('data:') && !u.startsWith('blob:')) reqs.push(u); });
  await page.goto('file://' + path.join(DIST, file) + (o.q || '?fast&static&setup'));
  return { ctx, page, errors, reqs };
}
// check helper that records results instead of throwing, so one run reports every failure
function suite(name, page) {
  const res = []; let cur = '';
  return {
    step(s) { cur = s; }, ok(c, m) { res.push({ ok: !!c, m: cur + ': ' + m }); if (!c) console.log('  FAIL', cur + ': ' + m); },
    async try(label, fn) { cur = label; if (page) { for (let i = 0; i < 4; i++) { try { if (await page.locator('.modal-back').count()) { await page.keyboard.press('Escape'); await page.waitForTimeout(80); } else break; } catch (e) { break; } } } try { await fn(); } catch (e) { const em = String(e.message).split('\n').filter((x) => x.trim()).slice(0, 3).join(' | ').slice(0, 260); res.push({ ok: false, m: label + ': EXCEPTION ' + em }); console.log('  FAIL', label, '->', em); } },
    done() { const f = res.filter((r) => !r.ok); console.log(name + ': ' + (res.length - f.length) + '/' + res.length + ' checks passed'); return f.length; },
  };
}
async function setup(page, o) {
  o = o || {};
  await page.getByTestId('setup-token').fill('SETUP-LAB-2026'); await page.getByTestId('setup-next').click();
  await page.getByTestId('setup-org').fill('JOO Lab'); await page.getByTestId('setup-next').click();
  await page.getByTestId('setup-name').fill('Viet Vu'); await page.getByTestId('setup-email').fill('owner@example.com');
  await page.getByTestId('setup-pw').fill('correct-horse-battery'); await page.getByTestId('setup-pw2').fill('correct-horse-battery'); await page.getByTestId('setup-next').click();
  await page.getByTestId('setup-code').fill('123456'); await page.getByTestId('setup-next').click();
  await page.getByTestId('setup-saved').check(); await page.getByTestId('setup-next').click();
  if (o.noSample) await page.getByTestId('setup-sample').uncheck();
  await page.getByTestId('setup-next').click();
}
module.exports = { launch, open, suite, setup, SHOTS, DIST, FE };
