// End-user review: visit the main screens of every demo at the widths in the ticket (1280, 1440, 1920, 768), in both themes,
// report horizontal overflow and clipped controls, and save screenshots for a visual look.
const { launch, open, setup, SHOTS } = require('./lib');
const DEMOS = {
  d1: { file: 'demo1-console.html', pages: ['dashboard', 'inventory', 'topology', 'discovery', 'vault', 'settings'], ready: 'nav-dashboard', url: (b, p) => b + '#/' + p },
  d2: { file: 'demo2-atlas.html', pages: ['map', 'inventory', 'discovery', 'vault', 'settings'], ready: 'atlas', url: (b, p) => b + '#/' + p },
  d3: { file: 'demo3-signal.html', pages: ['board', 'devices/n10', 'map', 'discovery', 'vault', 'settings'], ready: 'nav-board', url: (b, p) => b + '#/' + p },
};
(async () => {
  const b = await launch(); let issues = 0; const seen = {};
  for (const [k, d] of Object.entries(DEMOS)) {
    for (const theme of ['light', 'dark']) for (const w of [1280, 1440, 1920, 768]) {
      const h = w === 768 ? 1024 : w === 1920 ? 1080 : 800; const { page, errors } = await open(b, d.file, { w, h, scheme: theme, q: '?fast&static&sample' }); await page.getByTestId(d.ready).waitFor(); await page.waitForTimeout(500);
      const base = page.url().split('#')[0]; await page.evaluate((t) => window.NM.theme.set(t), theme);
      for (const p of d.pages) {
        await page.goto(d.url(base, p)); await page.waitForTimeout(450);
        const r = await page.evaluate(() => {
          const out = { overflow: document.documentElement.scrollWidth - window.innerWidth, clipped: [] };
          document.querySelectorAll('button,a,.badge,.chip,h1,h2,h3,label,th,td').forEach((el) => { if (el.closest('.graph-svg,.tbl-wrap,.tiles,svg,[hidden],.menu,.toasts,.sr-only') || el.classList.contains('sr-only')) return; const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); if (!r.width || !r.height || cs.visibility === 'hidden' || cs.display === 'none') return; if (el.scrollWidth > el.clientWidth + 2 && (cs.overflow === 'hidden' || cs.textOverflow === 'ellipsis') && !el.title) out.clipped.push((el.textContent || '').trim().slice(0, 30)); });
          out.tiny = Array.from(document.querySelectorAll('button:not([hidden]),a[href],input,select')).filter((el) => { if (el.classList.contains('sr-only')) return false; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && cs.visibility !== 'hidden' && el.offsetParent !== null && !el.closest('.graph-svg') && (r.height < 24 || r.width < 24) && !(el.type === 'checkbox' || el.type === 'radio' || el.closest('label')); }).map((el) => (el.getAttribute('aria-label') || el.textContent || el.className).toString().trim().slice(0, 24) + ' ' + Math.round(el.getBoundingClientRect().width) + 'x' + Math.round(el.getBoundingClientRect().height));
          return out;
        });
        const bad = r.overflow > 2 || r.clipped.length; if (bad) { issues++; console.log(`${k} ${theme} ${w}px ${p}: overflow ${r.overflow}px, clipped text without tooltip: ${JSON.stringify(r.clipped.slice(0, 5))}`); }
        if (r.tiny.length) { const key = k + ' ' + p + ' ' + r.tiny.join(','); (seen[key] = seen[key] || []).push(theme[0] + w); }
        if (theme === 'light' && w === 1280 || (theme === 'dark' && w === 1440) || w === 768 && theme === 'light') await page.screenshot({ path: `${SHOTS}/rv-${k}-${p.replace(/\W/g, '_')}-${theme}-${w}.png` });
      }
      if (errors.length) { issues++; console.log(k, theme, w, 'console errors', errors.slice(0, 3)); }
      await page.context().close();
    }
  }
  Object.entries(seen).forEach(([k, v]) => console.log('SMALL ' + k + '  [' + v.join(' ') + ']')); console.log('review done, issues:', issues); await b.close();
})();
