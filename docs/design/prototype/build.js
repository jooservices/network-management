// Builds the approved Console prototype (docs/design/prototype-v1.html) into a single self-contained HTML file (no build step needed to open it).
const fs = require('fs');
const path = require('path');
const root = __dirname;
const src = (f) => fs.readFileSync(path.join(root, 'src', f), 'utf8');
const core = ['core-util.js', 'core-data.js', 'core-graph.js', 'core-ui.js', 'core-features.js', 'core-views.js'].map(src).join('\n');
if (/<\/script/i.test(core)) throw new Error('core contains a closing script tag');
const css = src('base.css');
for (const f of fs.readdirSync(path.join(root, 'src')).filter((x) => /^demo1.*\.src\.html$/.test(x))) {
  let html = src(f);
  html = html.replace('/*CORE_CSS*/', () => css).replace('/*CORE_JS*/', () => core);
  const out = 'prototype-v1.html';
  fs.writeFileSync(path.join(root, '..', out), html);
  console.log('built', out, (html.length / 1024).toFixed(0) + ' KB');
}
