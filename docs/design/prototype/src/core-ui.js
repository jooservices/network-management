/* Shared core: UI primitives (toast, modal, drawer, menu, tabs, charts, states, theme). */
(function () {
  'use strict';
  const NM = window.NM, h = NM.h, S = NM.svg;
  const ui = (NM.ui = {});

  // ---------- theme
  NM.theme = {
    get() { return document.documentElement.getAttribute('data-theme') || 'light'; },
    set(t) { document.documentElement.setAttribute('data-theme', t); NM.store.set('nm-theme', t); NM.emit('theme', t); },
    init() { const s = NM.store.get('nm-theme'); const t = s === 'dark' || s === 'light' ? s : (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'); document.documentElement.setAttribute('data-theme', t); },
    toggle() { this.set(this.get() === 'dark' ? 'light' : 'dark'); },
  };
  ui.themeButton = (cls) => {
    const b = h('button', { class: cls || 'btn ghost icon', type: 'button', 'data-testid': 'theme-toggle' });
    const paint = () => { const dark = NM.theme.get() === 'dark'; NM.mount(b, NM.icon(dark ? 'sun' : 'moon')); b.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme'); b.title = dark ? 'Light theme' : 'Dark theme'; };
    b.addEventListener('click', () => NM.theme.toggle()); NM.on('theme', paint); paint(); return b;
  };
  ui.roleSwitch = () => {
    const sel = h('select', { class: 'select sm', 'aria-label': 'Preview the app as a role', 'data-testid': 'role-switch', onchange: () => { NM.state.role = sel.value; NM.save(); NM.emit('role', sel.value); NM.emit('change', 'role'); ui.toast('Now previewing as ' + sel.value + (sel.value === 'Owner' ? '' : '. Some actions are disabled.'), 'info'); } }, ['Owner', 'Operator', 'Viewer'].map((r) => h('option', { value: r, selected: NM.state.role === r }, r)));
    NM.on('role', () => { sel.value = NM.state.role; }); return sel;
  };

  // ---------- helpers
  ui.field = (label, wrapper, o) => { o = o || {}; const input = wrapper.input || wrapper; const id = input.id || (input.id = NM.uid('f')); const hid = id + '-h'; const err = h('div', { class: 'field-err', id: id + '-e', role: 'alert', hidden: true }); const f = h('div', { class: 'field' + (o.cls ? ' ' + o.cls : '') }, h('label', { for: id }, label, o.optional ? h('span', { class: 'opt' }, ' optional') : null), wrapper, o.hint ? h('div', { class: 'field-hint', id: hid }, o.hint) : null, err); if (o.hint) input.setAttribute('aria-describedby', hid); f.setError = (m) => { err.hidden = !m; err.textContent = m || ''; input.setAttribute('aria-invalid', m ? 'true' : 'false'); if (m) input.setAttribute('aria-describedby', (o.hint ? hid + ' ' : '') + err.id); }; return f; };
  ui.input = (o) => h('input', Object.assign({ class: 'input', type: 'text', autocomplete: 'off' }, o));
  ui.select = (opts, val, o) => h('select', Object.assign({ class: 'select' }, o), opts.map((x) => { const v = Array.isArray(x) ? x[0] : x, l = Array.isArray(x) ? x[1] : x; return h('option', { value: v, selected: v === val }, l); }));
  ui.badge = (text, cls, icon) => h('span', { class: 'badge ' + (cls || 'muted') }, icon ? NM.icon(icon, 13) : null, text);
  ui.status = (s, flags) => { const m = NM.STATUS[s]; return h('span', { class: 'badge ' + m.cls, 'data-status': s }, NM.icon(m.icon, 13), m.label, flags && flags.includes('flapping') ? h('span', { class: 'flag' }, ' · flapping') : null); };
  ui.dot = (s) => h('span', { class: 'sdot ' + NM.STATUS[s].cls, title: NM.STATUS[s].label, role: 'img', 'aria-label': NM.STATUS[s].label });
  ui.chip = (t) => h('span', { class: 'chip' }, t);
  ui.kbd = (t) => h('kbd', { class: 'kbd' }, t);
  ui.typeIcon = (type, size) => { const w = h('span', { class: 'typeico' }, NM.icon(type, size || 18)); return w; };
  ui.gate = (el, action) => { if (!NM.can(action)) { el.disabled = true; el.setAttribute('aria-disabled', 'true'); el.title = NM.hint(action); el.classList.add('gated'); } return el; };
  ui.btn = (label, o) => { o = o || {}; const b = h('button', { class: 'btn ' + (o.kind || '') + (o.sm ? ' sm' : '') + (o.icon && !label ? ' icon' : ''), type: o.type || 'button', title: o.title, 'aria-label': o.aria || (label ? null : o.title), 'data-testid': o.id, onclick: o.onClick }, o.icon ? NM.icon(o.icon, o.sm ? 15 : 17) : null, label ? h('span', null, label) : null); if (o.gate) ui.gate(b, o.gate); return b; };
  ui.copyBtn = (text, label) => ui.btn('', { icon: 'copy', kind: 'ghost', sm: true, title: label || 'Copy', onClick: async () => { const ok = await NM.copyText(text); ui.toast(ok ? 'Copied ' + (label ? label.toLowerCase() : 'to clipboard') : 'Copy is blocked by the browser. Select the text and copy it.', ok ? 'ok' : 'warn'); } });

  // ---------- toast
  let toasts;
  ui.toast = (msg, kind, o) => {
    if (!toasts) { toasts = h('div', { class: 'toasts', 'aria-live': 'polite', 'aria-atomic': 'false' }); document.body.appendChild(toasts); }
    o = o || {}; const t = h('div', { class: 'toast ' + (kind || 'ok'), role: kind === 'bad' ? 'alert' : 'status' }, NM.icon(kind === 'bad' ? 'alert' : kind === 'warn' ? 'alert' : kind === 'info' ? 'info' : 'check', 18), h('span', { class: 'tmsg' }, msg),
      o.action ? h('button', { class: 'btn sm ghost', type: 'button', onclick: () => { o.action.onClick(); close(); } }, o.action.label) : null, h('button', { class: 'btn sm ghost icon', type: 'button', 'aria-label': 'Dismiss', onclick: () => close() }, NM.icon('x', 14)));
    const close = () => { t.remove(); }; toasts.appendChild(t); while (toasts.children.length > 4) toasts.firstChild.remove(); setTimeout(close, o.ms || (kind === 'bad' || kind === 'warn' ? 7000 : 4200)); return t;
  };

  // ---------- modal / drawer
  const stack = [];
  function trap(root, e) {
    if (e.key !== 'Tab') return; const f = NM.$$('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])', root).filter((x) => x.offsetParent !== null || x === document.activeElement); if (!f.length) return;
    const first = f[0], last = f[f.length - 1]; if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
  function overlay(kind, o) {
    const prev = document.activeElement; const id = NM.uid('dlg'); const titleId = id + '-t';
    const body = h('div', { class: kind + '-body' }); const bodyContent = typeof o.body === 'function' ? o.body(api) : o.body; if (bodyContent) body.append(bodyContent);
    const foot = h('div', { class: kind + '-foot' }); const btns = {};
    (o.actions || []).forEach((a) => { const b = h('button', { class: 'btn ' + (a.kind || ''), type: 'button', 'data-testid': a.id, onclick: async () => { if (b.disabled) return; const r = a.onClick ? await a.onClick(api, b) : undefined; if (r !== false) api.close(); } }, a.label); btns[a.id || a.label] = b; foot.append(b); });
    const box = h('div', { class: kind + ' ' + (o.size || ''), role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, tabindex: '-1', 'data-testid': o.id || kind }, h('div', { class: kind + '-head' }, h('h2', { id: titleId }, o.title), h('button', { class: 'btn ghost icon', type: 'button', 'aria-label': 'Close', onclick: () => api.close() }, NM.icon('x'))), body, (o.actions || []).length ? foot : null);
    const back = h('div', { class: kind + '-back', onmousedown: (e) => { if (e.target === back && !o.sticky) api.close(); } }, box); back.addEventListener('keydown', (e) => { if (e.key === 'Escape' && stack[stack.length - 1] === api && !o.sticky) { e.stopPropagation(); api.close(); } trap(box, e); });
    const api = { el: box, body, btns, close() { if (!back.parentNode) return; back.remove(); const i = stack.indexOf(api); if (i >= 0) stack.splice(i, 1); if (!stack.length) document.documentElement.classList.remove('noscroll'); if (prev && prev.focus && document.contains(prev)) prev.focus(); if (o.onClose) o.onClose(); } };
    document.body.appendChild(back); stack.push(api); document.documentElement.classList.add('noscroll');
    setTimeout(() => { const f = o.focus ? NM.$(o.focus, box) : NM.$('input:not([type=hidden]),select,textarea', body) || NM.$('button.primary', foot) || box; if (f) f.focus(); }, 20);
    return api;
  }
  ui.modal = (o) => overlay('modal', o);
  ui.drawer = (o) => overlay('drawer', o);
  ui.closeAll = () => { stack.slice().forEach((a) => a.close()); };
  ui.confirm = (o) => new Promise((res) => { let done = false; ui.modal({ title: o.title, size: 'sm', id: 'confirm', body: h('div', null, h('p', null, o.text), o.detail ? h('p', { class: 'muted' }, o.detail) : null), actions: [{ label: o.cancel || 'Cancel', id: 'cancel', onClick: () => { if (!done) { done = true; res(false); } } }, { label: o.confirm || 'Confirm', id: 'confirm-yes', kind: o.danger ? 'danger' : 'primary', onClick: () => { done = true; res(true); } }], onClose: () => { if (!done) { done = true; res(false); } } }); });

  // ---------- menu
  ui.menu = (anchor, items) => {
    document.querySelectorAll('.menu').forEach((m) => m.remove());
    const m = h('div', { class: 'menu', role: 'menu' }); const close = () => { m.remove(); document.removeEventListener('mousedown', out, true); document.removeEventListener('keydown', key, true); if (anchor && anchor.focus && document.contains(anchor)) anchor.focus(); };
    items.forEach((it) => { if (it === '-') { m.append(h('div', { class: 'menu-sep', role: 'separator' })); return; } const b = h('button', { class: 'menu-item' + (it.danger ? ' danger' : ''), role: 'menuitem', type: 'button', disabled: it.disabled, title: it.hint || '', onclick: () => { close(); it.onClick && it.onClick(); } }, it.icon ? NM.icon(it.icon, 16) : h('span', { class: 'ico' }), h('span', null, it.label)); m.append(b); });
    document.body.appendChild(m); const r = anchor.getBoundingClientRect(); const mw = m.offsetWidth, mh = m.offsetHeight; m.style.left = Math.max(8, Math.min(window.innerWidth - mw - 8, r.right - mw)) + 'px'; m.style.top = (r.bottom + mh + 8 > window.innerHeight ? Math.max(8, r.top - mh - 4) : r.bottom + 4) + 'px';
    function out(e) { if (!m.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) close(); }
    function key(e) { const its = NM.$$('.menu-item:not([disabled])', m); const i = its.indexOf(document.activeElement); if (e.key === 'Escape') { e.stopPropagation(); close(); } else if (e.key === 'ArrowDown') { e.preventDefault(); (its[i + 1] || its[0]).focus(); } else if (e.key === 'ArrowUp') { e.preventDefault(); (its[i - 1] || its[its.length - 1]).focus(); } else if (e.key === 'Tab') close(); }
    document.addEventListener('mousedown', out, true); document.addEventListener('keydown', key, true); const f = NM.$('.menu-item:not([disabled])', m); if (f) f.focus(); return { close };
  };
  // context menu at pointer
  ui.contextMenu = (x, y, items) => { const a = h('span', { style: { position: 'fixed', left: x + 'px', top: y + 'px', width: '1px', height: '1px' } }); document.body.appendChild(a); const mm = ui.menu(a, items); const orig = mm.close; setTimeout(() => a.remove(), 0); return mm; };

  // ---------- tabs
  ui.tabs = (tabs, active, onChange, o) => {
    o = o || {}; const root = h('div', { class: 'tabs' + (o.cls ? ' ' + o.cls : ''), role: 'tablist', 'aria-label': o.label || 'Sections' }); const uid = NM.uid('tabs');
    const paint = (a) => { NM.clear(root); tabs.forEach((t, i) => { const b = h('button', { class: 'tab' + (t.id === a ? ' on' : ''), role: 'tab', type: 'button', id: uid + '-' + t.id, 'aria-selected': t.id === a ? 'true' : 'false', tabindex: t.id === a ? '0' : '-1', 'data-testid': 'tab-' + t.id, onclick: () => { paint(t.id); onChange(t.id); }, onkeydown: (e) => { const j = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : -1; if (j >= 0) { const nt = tabs[(j + tabs.length) % tabs.length]; paint(nt.id); onChange(nt.id); root.querySelector('.tab.on').focus(); } } }, t.icon ? NM.icon(t.icon, 15) : null, t.label, t.count != null ? h('span', { class: 'count' }, t.count) : null); root.append(b); }); };
    paint(active); root.set = paint; root.idFor = (id) => uid + '-' + id; return root;
  };

  // ---------- states
  ui.skeleton = (rows) => h('div', { class: 'skeleton-wrap', role: 'status', 'aria-label': 'Loading' }, Array.from({ length: rows || 5 }, (_, i) => h('div', { class: 'skeleton', style: { width: 100 - (i % 3) * 14 + '%' } })));
  ui.empty = (o) => h('div', { class: 'empty', 'data-state': 'empty' }, NM.icon(o.icon || 'box', 34), h('h3', null, o.title), o.text ? h('p', null, o.text) : null, o.action ? o.action : null);
  ui.error = (o) => h('div', { class: 'empty err', role: 'alert', 'data-state': 'error' }, NM.icon('alert', 34), h('h3', null, o.title || 'Something went wrong'), h('p', null, o.text || 'The data could not be loaded.'), ui.btn('Try again', { icon: 'refresh', onClick: o.retry }));
  ui.noperm = (action) => h('div', { class: 'empty', 'data-state': 'noperm' }, NM.icon('lock', 34), h('h3', null, 'You do not have access'), h('p', null, NM.hint(action) || 'Ask an Owner for access.'));
  ui.async = (box, build, o) => { o = o || {}; NM.mount(box, ui.skeleton(o.rows)); setTimeout(() => { try { NM.mount(box, build()); } catch (e) { console.error(e); NM.mount(box, ui.error({ retry: () => ui.async(box, build, o) })); } }, NM.cfg.fast ? 0 : (o.ms || 350)); };

  // ---------- charts
  ui.spark = (vals, o) => { o = o || {}; const w = o.w || 90, hh = o.h || 26; const mx = Math.max(...vals), mn = Math.min(...vals), r = mx - mn || 1; const pts = vals.map((v, i) => [(i / (vals.length - 1)) * (w - 2) + 1, hh - 2 - ((v - mn) / r) * (hh - 4)]); const s = S('svg', { class: 'spark', width: w, height: hh, viewBox: '0 0 ' + w + ' ' + hh, role: 'img', 'aria-label': o.label || 'Trend' }); s.append(S('polyline', { points: pts.map((p) => p.join(',')).join(' '), fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linejoin': 'round' })); return s; };
  ui.area = (vals, o) => {
    o = o || {}; const w = o.w || 360, hh = o.h || 120, pl = 30, pb = 18, unit = o.unit || '%'; const mx = o.max || 100; const x = (i) => pl + (i / (vals.length - 1)) * (w - pl - 6), y = (v) => 6 + (1 - v / mx) * (hh - pb - 6);
    const s = S('svg', { class: 'area', viewBox: '0 0 ' + w + ' ' + hh, width: '100%', role: 'img', 'aria-label': (o.label || 'Chart') + ', latest ' + vals[vals.length - 1] + unit });
    [0, 0.5, 1].forEach((f) => { const yy = 6 + (1 - f) * (hh - pb - 6); s.append(S('line', { x1: pl, x2: w - 6, y1: yy, y2: yy, class: 'grid' }), S('text', { x: pl - 4, y: yy + 3, class: 'axis', 'text-anchor': 'end', text: Math.round(mx * f) })); });
    const d = vals.map((v, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1)).join(' '); s.append(S('path', { d: d + ' L' + x(vals.length - 1) + ' ' + y(0) + ' L' + x(0) + ' ' + y(0) + ' Z', class: 'fill' }), S('path', { d, class: 'line' }));
    const cur = S('line', { class: 'cursor', y1: 6, y2: hh - pb, style: 'display:none' }), tip = S('text', { class: 'tip', 'text-anchor': 'middle', y: 12 }); const lab = (o.labels || ['older', 'now']); s.append(cur, tip, S('text', { class: 'axis', x: pl, y: hh - 4, text: lab[0] }), S('text', { class: 'axis', x: w - 6, y: hh - 4, 'text-anchor': 'end', text: lab[1] }));
    s.addEventListener('mousemove', (e) => { const r = s.getBoundingClientRect(); const px = ((e.clientX - r.left) / r.width) * w; const i = Math.max(0, Math.min(vals.length - 1, Math.round(((px - pl) / (w - pl - 6)) * (vals.length - 1)))); cur.setAttribute('x1', x(i)); cur.setAttribute('x2', x(i)); cur.style.display = ''; tip.setAttribute('x', Math.max(40, Math.min(w - 40, x(i)))); tip.textContent = vals[i] + unit; });
    s.addEventListener('mouseleave', () => { cur.style.display = 'none'; tip.textContent = ''; }); return s;
  };
  ui.timeline = (hist) => {
    const total = hist.segs[hist.segs.length - 1].to - hist.from; const bar = h('div', { class: 'timeline', role: 'img', 'aria-label': 'Status timeline, uptime ' + hist.uptime + ' percent' });
    hist.segs.forEach((sg) => { bar.append(h('span', { class: 'seg ' + NM.STATUS[sg.state].cls, style: { width: ((sg.to - sg.from) / total) * 100 + '%' }, title: NM.STATUS[sg.state].label + ' · ' + NM.fmtDate(sg.from) + ' to ' + NM.fmtDate(sg.to) })); }); return bar;
  };
  ui.stat = (label, value, o) => { o = o || {}; return h('div', { class: 'stat' + (o.cls ? ' ' + o.cls : ''), 'data-testid': o.id }, h('div', { class: 'stat-l' }, label), h('div', { class: 'stat-v' }, value), o.sub ? h('div', { class: 'stat-s' }, o.sub) : null); };
  ui.table = (cols, rows, o) => {
    o = o || {}; const t = h('table', { class: 'tbl' + (o.cls ? ' ' + o.cls : '') }); const th = h('tr'); cols.forEach((c) => th.append(h('th', { scope: 'col', class: c.cls }, c.label))); t.append(h('thead', null, th));
    const tb = h('tbody'); rows.forEach((r) => { const tr = h('tr', { class: o.rowClass ? o.rowClass(r) : '' }); cols.forEach((c) => { const v = c.render ? c.render(r) : r[c.key]; tr.append(h('td', { class: c.cls }, v)); }); tb.append(tr); }); t.append(tb); return h('div', { class: 'tbl-wrap', tabindex: '0', role: 'region', 'aria-label': o.label || 'Table' }, t);
  };
  ui.help = (text) => h('span', { class: 'help', tabindex: 0, role: 'img', 'aria-label': text, title: text }, NM.icon('info', 14));
  ui.pw = (o) => { // password input with show/hide
    const inp = h('input', Object.assign({ class: 'input', type: 'password', autocomplete: 'new-password' }, o)); const b = h('button', { class: 'btn ghost icon sm pwtoggle', type: 'button', 'aria-label': 'Show password', onclick: () => { const show = inp.type === 'password'; inp.type = show ? 'text' : 'password'; NM.mount(b, NM.icon(show ? 'eyeoff' : 'eye', 16)); b.setAttribute('aria-label', show ? 'Hide password' : 'Show password'); } }, NM.icon('eye', 16)); const w = h('div', { class: 'pwwrap' }, inp, b); w.input = inp; return w;
  };
  ui.strength = (pw) => { let s = 0; if (pw.length >= 12) s++; if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s++; if (/\d/.test(pw)) s++; if (/[^A-Za-z0-9]/.test(pw)) s++; return s; };
})();
