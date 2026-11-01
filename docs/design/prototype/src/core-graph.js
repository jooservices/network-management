/* Shared core: topology canvas (SVG). Physical and logical views, drag, zoom, focus, path, link mode, export. */
(function () {
  'use strict';
  const NM = window.NM, h = NM.h, S = NM.svg;
  const W = 184, H = 54;
  const ICON = { router: 'router', switch: 'switch', nas: 'nas', server: 'server', hypervisor: 'hypervisor', vm: 'vm', ap: 'ap', ups: 'ups', printer: 'printer', workstation: 'workstation', other: 'other' };

  function Graph(el, o) {
    this.el = el; this.o = Object.assign({ editable: true, onSelect() {}, onSelectLink() {}, onLinkRequest() {}, onView() {} }, o || {});
    this.view = { x: 20, y: 20, k: 1 }; this.mode = 'physical'; this.overlay = 'status'; this.sel = null; this.selLink = null;
    this.filter = { q: '', zones: null, types: null, statuses: null }; this.focusId = null; this.path = null; this.linkMode = false; this.linkFrom = null; this.showZones = true; this.showLabels = true; this.showHidden = false;
    this.svg = S('svg', { class: 'graph-svg', role: 'application', 'aria-label': 'Network topology. Tab moves between devices, Enter selects, arrow keys move the selected device.', width: '100%', height: '100%' });
    this.vp = S('g', { class: 'vp' }); this.gZones = S('g'); this.gEdges = S('g'); this.gNodes = S('g'); this.vp.append(this.gZones, this.gEdges, this.gNodes); this.svg.append(this.vp);
    el.classList.add('graph'); NM.mount(el, this.svg);
    this.nodeEls = {}; this.edgeEls = {}; this.pos = {};
    this.bind(); this.render();
  }
  const P = Graph.prototype;
  P.visibleNodes = function () { return NM.nodes().filter((n) => this.mode === 'physical' || true); };
  P.positions = function () {
    const pos = {};
    if (this.mode === 'physical') { NM.nodes().forEach((n) => { pos[n.id] = n.pos || { x: 200, y: 200 }; }); this.boxes = null; return pos; }
    // logical: columns per subnet
    const groups = {}; NM.nodes().forEach((n) => { const s = NM.subnetOf(n.ips[0]) || 'unaddressed'; (groups[s] = groups[s] || []).push(n); });
    const keys = Object.keys(groups).sort(); this.boxes = []; let x = 40;
    keys.forEach((k) => { const list = groups[k].sort((a, b) => a.name.localeCompare(b.name)); const v = NM.VLANS[k]; const bx = { x: x, y: 40, w: W + 48, h: 70 + list.length * (H + 16), label: (v ? 'VLAN ' + v.id + ' · ' + v.name : 'No address') + '  ' + (k === 'unaddressed' ? '' : k + '.0/24'), key: k }; this.boxes.push(bx); list.forEach((n, i) => { pos[n.id] = { x: x + 24 + W / 2, y: 100 + i * (H + 16) + H / 2 }; }); x += W + 48 + 32; });
    return pos;
  };
  P.matches = function (n) {
    const f = this.filter, q = (f.q || '').trim().toLowerCase();
    if (f.zones && f.zones.size && !f.zones.has(n.zone)) return false; if (f.types && f.types.size && !f.types.has(n.type)) return false; if (f.statuses && f.statuses.size && !f.statuses.has(n.status)) return false;
    if (q && !(n.name + ' ' + n.ips.join(' ') + ' ' + n.mac + ' ' + NM.identity(n) + ' ' + n.tags.join(' ')).toLowerCase().includes(q)) return false; return true;
  };
  P.isDim = function (n) {
    if (!this.matches(n)) return true;
    if (this.focusId) { if (n.id === this.focusId) return false; return !NM.neighbours(this.focusId).some((x) => x.node.id === n.id); }
    if (this.path) return !this.path.nodes.includes(n.id);
    return false;
  };
  P.hasFilter = function () { const f = this.filter; return !!((f.q || '').trim() || (f.zones && f.zones.size) || (f.types && f.types.size) || (f.statuses && f.statuses.size)); };
  P.util = (l) => 8 + (NM.hash(l.id) % 85);
  P.render = function () {
    this.pos = this.positions(); const pos = this.pos;
    NM.clear(this.gZones); NM.clear(this.gEdges); NM.clear(this.gNodes); this.nodeEls = {}; this.edgeEls = {};
    this.svg.classList.toggle('logical', this.mode === 'logical'); this.svg.classList.toggle('linkmode', this.linkMode);
    if (this.mode === 'logical' && this.boxes) this.boxes.forEach((b) => { this.gZones.append(S('g', { class: 'zone logical-box' }, S('rect', { x: b.x, y: b.y, width: b.w, height: b.h, rx: 12 }), S('text', { x: b.x + 14, y: b.y + 26, class: 'zone-label', text: b.label }))); });
    if (this.mode === 'physical') {
      this.zoneEls = {};
      NM.ZONES.forEach((z) => { const mem = NM.nodes().filter((n) => n.zone === z); if (!mem.length) return; const g = S('g', { class: 'zone z' + (NM.ZONES.indexOf(z) % 4) }); const r = S('rect', { rx: 14 }); const t = S('text', { class: 'zone-label', text: z }); g.append(r, t); this.gZones.append(g); this.zoneEls[z] = { g, r, t, mem }; });
      this.layoutZones(); if (!this.showZones) this.gZones.style.display = 'none'; else this.gZones.style.display = '';
      NM.state.links.forEach((l) => { if (l.hidden && !this.showHidden) return; const a = NM.node(l.a), b = NM.node(l.b); if (!a || !b || a.archived || b.archived) return; this.drawEdge(l); });
    }
    NM.nodes().forEach((n) => this.drawNode(n));
    this.applyDim();
  };
  P.layoutZones = function () {
    const pad = 26; Object.keys(this.zoneEls || {}).forEach((z) => {
      const e = this.zoneEls[z]; const ps = e.mem.map((n) => this.pos[n.id]); const x0 = Math.min(...ps.map((p) => p.x)) - W / 2 - pad, y0 = Math.min(...ps.map((p) => p.y)) - H / 2 - pad - 18, x1 = Math.max(...ps.map((p) => p.x)) + W / 2 + pad, y1 = Math.max(...ps.map((p) => p.y)) + H / 2 + pad;
      e.r.setAttribute('x', x0); e.r.setAttribute('y', y0); e.r.setAttribute('width', x1 - x0); e.r.setAttribute('height', y1 - y0); e.t.setAttribute('x', x0 + 14); e.t.setAttribute('y', y0 + 22);
    });
  };
  P.drawEdge = function (l) {
    const A = this.pos[l.a], B = this.pos[l.b]; if (!A || !B) return;
    const cls = 'edge k-' + l.kind + (l.down ? ' down' : '') + (l.conf < 0.7 && !l.confirmed ? ' weak' : '') + (l.hidden ? ' ishidden' : '') + (l.locked ? ' locked' : '');
    const line = S('line', { class: 'edge-line' }); const hit = S('line', { class: 'edge-hit' });
    const lab = S('text', { class: 'edge-label' }); const g = S('g', { class: cls, 'data-id': l.id }, hit, line, lab);
    g.addEventListener('click', (e) => { e.stopPropagation(); this.selectLink(l.id); });
    this.gEdges.append(g); this.edgeEls[l.id] = { g, line, hit, lab, l }; this.placeEdge(l.id);
  };
  P.placeEdge = function (id) {
    const e = this.edgeEls[id]; if (!e) return; const l = e.l, A = this.pos[l.a], B = this.pos[l.b];
    ['line', 'hit'].forEach((k) => { e[k].setAttribute('x1', A.x); e[k].setAttribute('y1', A.y); e[k].setAttribute('x2', B.x); e[k].setAttribute('y2', B.y); });
    e.lab.setAttribute('x', (A.x + B.x) / 2); e.lab.setAttribute('y', (A.y + B.y) / 2 - 5);
    let t = ''; if (this.showLabels) { if (this.overlay === 'traffic') { const u = this.util(l); t = l.down ? 'down' : u + '%'; } else t = l.down ? 'DOWN' : l.speed; }
    e.lab.textContent = t; e.lab.style.display = t ? '' : 'none';
    if (this.overlay === 'traffic' && !l.down) { const u = this.util(l); e.g.setAttribute('data-load', u > 70 ? 'high' : u > 40 ? 'mid' : 'low'); e.line.style.strokeWidth = String(1.5 + u / 18); } else { e.g.removeAttribute('data-load'); e.line.style.strokeWidth = ''; }
  };
  P.drawNode = function (n) {
    const p = this.pos[n.id]; if (!p) return; const st = NM.STATUS[n.status];
    const g = S('g', { class: 'gnode st-' + n.status + (n.id === this.sel ? ' sel' : '') + (n.id === this.linkFrom ? ' linkfrom' : '') + (n.flags.includes('flapping') ? ' flapping' : ''), tabindex: 0, role: 'button', 'data-id': n.id, 'aria-description': NM.TYPES[n.type] + ', ' + st.label + (n.flags.includes('flapping') ? ', flapping' : '') });
    g.setAttribute('transform', 'translate(' + (p.x - W / 2) + ',' + (p.y - H / 2) + ')');
    const ic = S('g', { class: 'gicon', transform: 'translate(9,16) scale(.85)' }); ic.innerHTML = NM.iconSvg(ICON[n.type] || 'other');
    const nm = n.name;
    g.append(S('rect', { class: 'gbox', width: W, height: H, rx: 10 }), ic, S('text', { class: 'gname', x: 46, y: 22, text: nm }), S('text', { class: 'gsub', x: 46, y: 40, text: n.ips[0] || (n.type === 'vm' ? 'VM' : 'no address') }));
    const dot = S('g', { class: 'gdot', transform: 'translate(33,13)' }, S('circle', { r: 6.5 })); const glyph = { online: '', degraded: '!', offline: '×', unknown: '?', maintenance: '≈' }[n.status]; if (glyph) dot.append(S('text', { class: 'gglyph', y: 3.2, 'text-anchor': 'middle', 'aria-hidden': 'true', text: glyph })); g.append(dot);
    if (n.hostId && this.mode === 'physical') g.classList.add('isvm');
    g.addEventListener('click', (e) => { e.stopPropagation(); if (this.moved) return; this.clickNode(n.id); });
    g.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.clickNode(n.id); }
      else if (this.o.editable && this.mode === 'physical' && n.id === this.sel && e.key.startsWith('Arrow')) { e.preventDefault(); const d = e.shiftKey ? 40 : 10; const q = n.pos; if (e.key === 'ArrowLeft') q.x -= d; if (e.key === 'ArrowRight') q.x += d; if (e.key === 'ArrowUp') q.y -= d; if (e.key === 'ArrowDown') q.y += d; NM.act.setPos(n.id, q.x, q.y); this.pos[n.id] = n.pos; this.moveNode(n.id); }
      else if (e.key === 'Escape') { this.cancelLink(); }
    });
    this.gNodes.append(g); this.nodeEls[n.id] = g;
  };
  P.moveNode = function (id) {
    const p = this.pos[id], g = this.nodeEls[id]; g.setAttribute('transform', 'translate(' + (p.x - W / 2) + ',' + (p.y - H / 2) + ')');
    Object.keys(this.edgeEls).forEach((k) => { const l = this.edgeEls[k].l; if (l.a === id || l.b === id) this.placeEdge(k); }); this.layoutZones();
  };
  P.applyDim = function () {
    NM.nodes().forEach((n) => { const g = this.nodeEls[n.id]; if (g) g.classList.toggle('dim', this.isDim(n)); if (g) g.classList.toggle('onpath', !!(this.path && this.path.nodes.includes(n.id))); });
    Object.keys(this.edgeEls).forEach((k) => { const e = this.edgeEls[k], l = e.l; let dim = false; if (this.focusId) dim = !(l.a === this.focusId || l.b === this.focusId); else if (this.path) dim = !this.path.links.includes(l.id); else if (this.hasFilter()) dim = !(this.matches(NM.node(l.a)) && this.matches(NM.node(l.b))); e.g.classList.toggle('dim', dim); e.g.classList.toggle('onpath', !!(this.path && this.path.links.includes(l.id))); e.g.classList.toggle('sel', k === this.selLink); });
  };
  P.clickNode = function (id) {
    if (this.linkMode) { if (!this.linkFrom) { this.linkFrom = id; this.render(); this.o.onView('link-from', NM.node(id)); return; } if (this.linkFrom === id) { this.cancelLink(); return; } const a = this.linkFrom; this.cancelLink(true); this.o.onLinkRequest(a, id); return; }
    this.select(id);
  };
  P.cancelLink = function (keep) { this.linkFrom = null; if (!keep) { this.linkMode = false; } this.render(); this.o.onView('link-mode', this.linkMode); };
  P.setLinkMode = function (on) { this.linkMode = !!on; this.linkFrom = null; this.render(); this.o.onView('link-mode', this.linkMode); };
  P.select = function (id) { this.sel = id; this.selLink = null; Object.keys(this.nodeEls).forEach((k) => this.nodeEls[k].classList.toggle('sel', k === id)); this.applyDim(); this.o.onSelect(id ? NM.node(id) : null); };
  P.selectLink = function (id) { this.selLink = id; this.sel = null; Object.keys(this.nodeEls).forEach((k) => this.nodeEls[k].classList.remove('sel')); this.applyDim(); this.o.onSelectLink(id ? NM.state.links.find((x) => x.id === id) : null); };
  P.setFilter = function (f) { this.filter = Object.assign({}, this.filter, f); this.applyDim(); this.o.onView('filter', this.hasFilter()); };
  P.setFocus = function (id) { this.focusId = id; if (id) this.path = null; this.applyDim(); this.o.onView('focus', id); };
  P.findPath = function (a, b) {
    const prev = {}; prev[a] = null; const q = [a];
    while (q.length) { const id = q.shift(); if (id === b) break; NM.linksOf(id).forEach((l) => { if (l.down) return; const o = l.a === id ? l.b : l.a; const on = NM.node(o); if (!on || on.archived || prev[o] !== undefined) return; prev[o] = { from: id, link: l.id }; q.push(o); }); }
    if (prev[b] === undefined) return null; const nodes = [b], links = []; let c = b; while (prev[c]) { links.push(prev[c].link); c = prev[c].from; nodes.push(c); } return { nodes: nodes.reverse(), links: links.reverse() };
  };
  P.setPath = function (p) { this.path = p; if (p) this.focusId = null; this.applyDim(); this.o.onView('path', p); };
  P.setMode = function (m) { this.mode = m; this.focusId = null; this.path = null; this.render(); this.fit(); this.o.onView('mode', m); };
  P.setOverlay = function (m) { this.overlay = m; Object.keys(this.edgeEls).forEach((k) => this.placeEdge(k)); this.svg.classList.toggle('traffic', m === 'traffic'); this.o.onView('overlay', m); };
  P.setZones = function (on) { this.showZones = on; this.gZones.style.display = on ? '' : 'none'; };
  P.setLabels = function (on) { this.showLabels = on; Object.keys(this.edgeEls).forEach((k) => this.placeEdge(k)); };
  P.apply = function () { const t = 'translate(' + this.view.x + ',' + this.view.y + ') scale(' + this.view.k + ')'; this.vp.setAttribute('transform', t); this.o.onView('zoom', Math.round(this.view.k * 100)); };
  P.zoom = function (f, cx, cy) {
    const r = this.el.getBoundingClientRect(); cx = cx == null ? r.width / 2 : cx; cy = cy == null ? r.height / 2 : cy; const k = Math.max(0.25, Math.min(2.5, this.view.k * f)); const rk = k / this.view.k;
    this.view.x = cx - (cx - this.view.x) * rk; this.view.y = cy - (cy - this.view.y) * rk; this.view.k = k; this.apply();
  };
  P.fit = function () {
    const ids = Object.keys(this.pos); if (!ids.length) return; const r = this.el.getBoundingClientRect(); if (!r.width) return;
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; ids.forEach((id) => { const p = this.pos[id]; x0 = Math.min(x0, p.x - W / 2); y0 = Math.min(y0, p.y - H / 2); x1 = Math.max(x1, p.x + W / 2); y1 = Math.max(y1, p.y + H / 2); });
    if (this.boxes) this.boxes.forEach((b) => { x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h); }); else { x0 -= 40; y0 -= 60; x1 += 40; y1 += 40; }
    const pd = Object.assign({ top: 20, left: 20, right: 20, bottom: 20 }, this.o.fitPad); const aw = r.width - pd.left - pd.right, ah = r.height - pd.top - pd.bottom;
    const k = Math.max(0.3, Math.min(1.4, Math.min(aw / (x1 - x0), ah / (y1 - y0)))); this.view.k = k; this.view.x = pd.left + (aw - (x1 - x0) * k) / 2 - x0 * k; this.view.y = pd.top + (ah - (y1 - y0) * k) / 2 - y0 * k; this.apply();
  };
  // keep a device out from under a floating panel that covers the right-hand `inset` pixels
  P.reveal = function (id, inset) { const p = this.pos[id]; if (!p) return; const r = this.el.getBoundingClientRect(); const sx = p.x * this.view.k + this.view.x, sy = p.y * this.view.k + this.view.y; const half = (W / 2) * this.view.k; const limit = r.width - inset - half - 16; if (sx > limit) this.view.x -= sx - limit; if (sx < half + 100) this.view.x += half + 100 - sx; if (sy < 110) this.view.y += 110 - sy; if (sy > r.height - 90) this.view.y -= sy - (r.height - 90); this.apply(); };
  P.centerOn = function (id) { const p = this.pos[id]; if (!p) return; const r = this.el.getBoundingClientRect(); this.view.x = r.width / 2 - p.x * this.view.k; this.view.y = r.height / 2 - p.y * this.view.k; this.apply(); };
  P.autoLayout = function () { NM.layout(true); NM.save(); this.render(); this.fit(); };
  P.bind = function () {
    const svg = this.svg; let mode = null, sx = 0, sy = 0, ox = 0, oy = 0, nid = null, cap = false;
    svg.addEventListener('pointerdown', (e) => {
      const ng = e.target.closest && e.target.closest('.gnode'); this.moved = false;
      if (ng && this.o.editable && this.mode === 'physical' && !this.linkMode && NM.can('node.write')) { mode = 'node'; nid = ng.getAttribute('data-id'); const p = this.pos[nid]; ox = p.x; oy = p.y; sx = e.clientX; sy = e.clientY; }
      else if (!ng && !(e.target.closest && e.target.closest('.edge'))) { mode = 'pan'; sx = e.clientX; sy = e.clientY; ox = this.view.x; oy = this.view.y; }
      else return;
      cap = false; if (mode === 'pan') { try { svg.setPointerCapture(e.pointerId); cap = true; } catch (x) { /* ignore */ } }
    });
    svg.addEventListener('pointermove', (e) => {
      if (!mode) return; const dx = e.clientX - sx, dy = e.clientY - sy; if (Math.abs(dx) + Math.abs(dy) > 4) this.moved = true;
      if (this.moved && !cap) { try { svg.setPointerCapture(e.pointerId); cap = true; } catch (x) { /* ignore */ } }
      if (mode === 'pan') { this.view.x = ox + dx; this.view.y = oy + dy; this.apply(); }
      else if (mode === 'node' && this.moved) { const n = NM.node(nid); n.pos = { x: Math.round(ox + dx / this.view.k), y: Math.round(oy + dy / this.view.k) }; this.pos[nid] = n.pos; this.moveNode(nid); }
    });
    const end = (e) => { if (mode === 'node' && this.moved) { const n = NM.node(nid); NM.act.setPos(nid, n.pos.x, n.pos.y); this.o.onView('moved', n); } if (mode === 'pan' && !this.moved) { this.cancelSelection(); } mode = null; setTimeout(() => { this.moved = false; }, 0); if (cap) { try { svg.releasePointerCapture(e.pointerId); } catch (x) { /* ignore */ } cap = false; } };
    svg.addEventListener('pointerup', end); svg.addEventListener('pointercancel', end);
    svg.addEventListener('wheel', (e) => { e.preventDefault(); const r = this.el.getBoundingClientRect(); this.zoom(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - r.left, e.clientY - r.top); }, { passive: false });
    svg.addEventListener('keydown', (e) => { if (e.key === 'Escape') { if (this.linkMode) this.cancelLink(); else this.cancelSelection(); } if (e.key === '+' || e.key === '=') this.zoom(1.15); if (e.key === '-') this.zoom(1 / 1.15); if (e.key === '0') this.fit(); });
    this.ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { if (!this.fitted && this.el.getBoundingClientRect().width) { this.fitted = true; this.fit(); } }) : null; if (this.ro) this.ro.observe(this.el);
  };
  P.cancelSelection = function () { if (this.sel || this.selLink) { this.sel = null; this.selLink = null; Object.keys(this.nodeEls).forEach((k) => this.nodeEls[k].classList.remove('sel')); this.applyDim(); this.o.onSelect(null); this.o.onSelectLink(null); } };
  P.refresh = function () { const s = this.sel, sl = this.selLink; this.render(); this.sel = s; this.selLink = sl; if (s && !NM.node(s)) this.sel = null; this.applyDim(); if (this.sel) this.nodeEls[this.sel] && this.nodeEls[this.sel].classList.add('sel'); };
  P.exportSvg = function () {
    const clone = this.svg.cloneNode(true); const src = this.svg.querySelectorAll('*'), dst = clone.querySelectorAll('*'); const props = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'font-size', 'font-family', 'font-weight', 'opacity', 'display'];
    src.forEach((s, i) => { const cs = getComputedStyle(s); props.forEach((p) => dst[i].style.setProperty(p, cs.getPropertyValue(p))); });
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg'); clone.setAttribute('width', '1600'); clone.setAttribute('height', '1000'); clone.setAttribute('viewBox', '0 0 ' + this.el.clientWidth + ' ' + this.el.clientHeight);
    const bg = getComputedStyle(this.el).backgroundColor; clone.style.background = bg; return '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(clone);
  };
  P.destroy = function () { if (this.ro) this.ro.disconnect(); };
  NM.Graph = Graph;
  Graph.legendItems = () => [['Copper / LLDP', 'k-lldp'], ['Inferred (FDB/ARP)', 'k-fdb'], ['Manual', 'k-manual'], ['Virtual', 'k-hypervisor'], ['Link down', 'down']];
})();
