// Netzbild: schematische Darstellung als SVG. Die Struktur wird einmal aufgebaut,
// danach werden je Zyklus nur Attribute und Texte aktualisiert.

import { NET, busById, branchName } from './network.js';
import { unitOn } from './topology.js';

const NS = 'http://www.w3.org/2000/svg';
const STUB = 26;
const LABEL_AT = { L10: 0.3 }; // Beschriftung entlang der Leitung verschieben, wo sie sonst kollidiert
export const VIEW = { w: 1180, h: 730 };

const fmt = v => Math.round(v).toLocaleString('de-DE');

function el(tag, attrs = {}, parent = null, text = null) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (text !== null) e.textContent = text;
  if (parent) parent.appendChild(e);
  return e;
}

function layout() {
  const conns = {};
  for (const b of NET.buses) conns[b.id] = [];
  for (const br of NET.branches) {
    conns[br.from].push({ br, end: 'from', other: busById[br.to] });
    conns[br.to].push({ br, end: 'to', other: busById[br.from] });
  }
  const geo = { bus: {}, end: {} };
  for (const b of NET.buses) {
    const up = [], down = [];
    for (const c of conns[b.id]) (c.other.y < b.y ? up : down).push(c);
    const order = (a, c) => (a.other.x - c.other.x) || a.br.id.localeCompare(c.br.id);
    up.sort(order); down.sort(order);
    const w = Math.max(96, 30 * Math.max(up.length, down.length) + 24);
    geo.bus[b.id] = { x: b.x, y: b.y, w };
    const place = (list, dir) => list.forEach((c, i) => {
      const x = b.x - w / 2 + w * (i + 1) / (list.length + 1);
      geo.end[c.br.id + ':' + c.end] = { x, y0: b.y, y1: b.y + dir * STUB, yc: b.y + dir * STUB / 2 };
    });
    place(up, -1); place(down, 1);
  }
  return geo;
}

export class Diagram {
  constructor(svg, onPick) {
    this.svg = svg;
    this.geo = layout();
    this.parts = { branch: {}, bus: {}, unit: {} };
    svg.setAttribute('viewBox', `0 0 ${VIEW.w} ${VIEW.h}`);
    svg.addEventListener('click', e => {
      const t = e.target.closest('[data-pick]');
      if (!t) { onPick(null); return; }
      onPick({ type: t.dataset.pick, id: t.dataset.id, end: t.dataset.end });
    });
    this.build();
    // Bildausschnitt an den Inhalt anpassen
    try {
      const bb = svg.getBBox();
      if (bb.width > 0) svg.setAttribute('viewBox', `${bb.x - 14} ${bb.y - 12} ${bb.width + 28} ${bb.height + 24}`);
    } catch (e) { /* ohne Layout bleibt der Standardausschnitt */ }
  }

  build() {
    const svg = this.svg, geo = this.geo;
    const gLines = el('g', {}, svg), gBus = el('g', {}, svg), gLab = el('g', {}, svg);

    for (const br of NET.branches) {
      const a = geo.end[br.id + ':from'], b = geo.end[br.id + ':to'];
      const d = `M${a.x},${a.y0} L${a.x},${a.y1} L${b.x},${b.y1} L${b.x},${b.y0}`;
      const g = el('g', { class: 'br', 'data-pick': 'branch', 'data-id': br.id }, gLines);
      el('title', {}, g, branchName(br));
      const halo = el('path', { d, class: 'br-halo' }, g);
      const path = el('path', { d, class: 'br-line v' + br.vn + (br.kind === 'trafo' ? ' trafo' : '') }, g);
      el('path', { d, class: 'br-hit' }, g);
      const f = LABEL_AT[br.id] || (br.sys === 1 ? 0.36 : br.sys === 2 ? 0.64 : 0.5);
      const lx = a.x + (b.x - a.x) * f, ly = a.y1 + (b.y1 - a.y1) * f;
      const ang = Math.atan2(b.y1 - a.y1, b.x - a.x) * 180 / Math.PI;
      let sym = null;
      if (br.kind === 'trafo') {
        const mx = (a.x + b.x) / 2, my = (a.y1 + b.y1) / 2;
        const ux = Math.cos(ang * Math.PI / 180) * 5, uy = Math.sin(ang * Math.PI / 180) * 5;
        sym = [el('circle', { cx: mx - ux, cy: my - uy, r: 7, class: 'trafo-sym' }, g),
          el('circle', { cx: mx + ux, cy: my + uy, r: 7, class: 'trafo-sym' }, g)];
      }
      const arrow = el('path', { d: 'M-6,-4.5 L5,0 L-6,4.5 Z', class: 'br-arrow' }, g);
      const cbs = {};
      for (const end of ['from', 'to']) {
        const p = end === 'from' ? a : b;
        const cg = el('g', { 'data-pick': 'cb', 'data-id': br.id, 'data-end': end, class: 'cb' }, gLines);
        el('title', {}, cg, `Leistungsschalter ${branchName(br)}, Feld ${busById[br[end]].name}`);
        el('rect', { x: p.x - 11, y: p.yc - 11, width: 22, height: 22, class: 'cb-hit' }, cg);
        cbs[end] = el('rect', { x: p.x - 5, y: p.yc - 5, width: 10, height: 10, class: 'cb-box' }, cg);
      }
      const label = el('text', { x: lx, y: ly - 7, class: 'br-label', 'text-anchor': 'middle' }, gLab);
      const tMw = el('tspan', {}, label, '');
      const tPct = el('tspan', { dx: 5, class: 'pct' }, label, '');
      this.parts.branch[br.id] = { g, path, halo, arrow, cbs, label, tMw, tPct, lx, ly, ang, sym };
    }

    for (const b of NET.buses) {
      const gb = geo.bus[b.id];
      const g = el('g', { class: 'bus', 'data-pick': 'bus', 'data-id': b.id }, gBus);
      el('title', {}, g, `Station ${b.name}, ${b.vn} kV`);
      const hh = b.vn === 380 ? 7 : 5;
      el('rect', { x: gb.x - gb.w / 2 - 4, y: gb.y - 10, width: gb.w + 8, height: 20, class: 'bus-hit' }, g);
      const bar1 = el('rect', { x: gb.x - gb.w / 2, y: gb.y - 5, width: gb.w, height: 3.6, rx: 1, class: 'bus-bar' }, g);
      const bar2 = el('rect', { x: gb.x - gb.w / 2, y: gb.y + 1.4, width: gb.w, height: 3.6, rx: 1, class: 'bus-bar' }, g);
      const bar = [bar1, bar2];
      const left = b.lab === 'l';
      const tx = left ? gb.x - gb.w / 2 - 9 : gb.x + gb.w / 2 + 9;
      const anchor = left ? 'end' : 'start';
      const name = el('text', { x: tx, y: gb.y - 3, class: 'bus-name', 'text-anchor': anchor, 'data-pick': 'bus', 'data-id': b.id }, gLab, b.name);
      const kv = el('text', { x: tx, y: gb.y + 12, class: 'bus-val', 'text-anchor': anchor }, gLab, '');
      let row = 0;
      const units = NET.units.filter(u => u.bus === b.id);
      for (const u of units) {
        const t = el('text', { x: tx, y: gb.y + 27 + 14 * row++, class: 'unit-row', 'text-anchor': anchor, 'data-pick': 'unit', 'data-id': u.id }, gLab, '-');
        el('title', {}, t, u.name);
        this.parts.unit[u.id] = { t };
      }
      const load = el('text', { x: tx, y: gb.y + 27 + 14 * row, class: 'load-row', 'text-anchor': anchor }, gLab, '');
      this.parts.bus[b.id] = { g, bar, name, kv, load };
    }

    // Legende
    const lg = el('g', { class: 'legend', transform: `translate(60,${VIEW.h - 4})` }, svg);
    el('line', { x1: 0, y1: 6, x2: 34, y2: 6, class: 'br-line v380' }, lg);
    el('text', { x: 42, y: 10 }, lg, '380 kV');
    el('line', { x1: 0, y1: 24, x2: 34, y2: 24, class: 'br-line v220' }, lg);
    el('text', { x: 42, y: 28 }, lg, '220 kV');
    el('rect', { x: 110, y: 1, width: 10, height: 10, class: 'cb-box closed' }, lg);
    el('text', { x: 128, y: 10 }, lg, 'Schalter EIN');
    el('rect', { x: 110, y: 19, width: 10, height: 10, class: 'cb-box open' }, lg);
    el('text', { x: 128, y: 28 }, lg, 'Schalter AUS');
    el('line', { x1: 230, y1: 6, x2: 264, y2: 6, class: 'br-line v380 warn' }, lg);
    el('text', { x: 272, y: 10 }, lg, 'Auslastung ab 90 %');
    el('line', { x1: 230, y1: 24, x2: 264, y2: 24, class: 'br-line v380 crit' }, lg);
    el('text', { x: 272, y: 28 }, lg, 'Auslastung ab 100 %');
    el('line', { x1: 410, y1: 6, x2: 444, y2: 6, class: 'br-line v380 off' }, lg);
    el('text', { x: 452, y: 10 }, lg, 'außer Betrieb');
    el('text', { x: 410, y: 28 }, lg, 'Pfeil = Wirkleistungsrichtung');
  }

  update(snap, sel, lockout) {
    for (const br of NET.branches) {
      const p = this.parts.branch[br.id], r = snap.branches[br.id], cb = { from: snap.topo.bays[br.id + ':from'].q0, to: snap.topo.bays[br.id + ':to'].q0 };
      const cls = !r.inService ? 'off' : r.loading >= 100 ? 'crit' : r.loading >= 90 ? 'warn' : '';
      p.path.setAttribute('class', `br-line v${br.vn}${br.kind === 'trafo' ? ' trafo' : ''} ${cls}`);
      if (p.sym) for (const c of p.sym) c.setAttribute('class', 'trafo-sym ' + cls);
      p.halo.setAttribute('class', 'br-halo' + (sel && sel.type === 'branch' && sel.id === br.id ? ' on' : ''));
      for (const end of ['from', 'to']) {
        p.cbs[end].setAttribute('class', 'cb-box ' + (cb[end] ? 'closed' : 'open') + (lockout.has(br.id) ? ' lock' : ''));
      }
      if (r.inService) {
        const rev = r.pFrom < 0;
        const off = br.kind === 'trafo' ? 22 : 0;
        const rad = p.ang * Math.PI / 180;
        const ax = p.lx - Math.cos(rad) * off, ay = p.ly - Math.sin(rad) * off;
        p.arrow.setAttribute('transform', `translate(${ax},${ay}) rotate(${p.ang + (rev ? 180 : 0)})`);
        p.arrow.setAttribute('class', 'br-arrow ' + cls);
        p.tMw.textContent = br.kind === 'trafo' ? '' : fmt(Math.abs(r.pFrom)) + ' MW';
        p.tPct.textContent = fmt(r.loading) + ' %';
        p.tPct.setAttribute('class', 'pct ' + cls);
      } else {
        p.arrow.setAttribute('class', 'br-arrow hidden');
        p.tMw.textContent = '';
        p.tPct.textContent = lockout.has(br.id) ? 'AUSGELÖST' : 'AUS';
        p.tPct.setAttribute('class', 'pct ' + (lockout.has(br.id) ? 'crit' : 'off'));
      }
    }
    for (const b of NET.buses) {
      const p = this.parts.bus[b.id], view = snap.st[b.id];
      const state = r => !r.energized ? 'dead' : (r.v < 0.95 || r.v > 1.105) ? 'crit' : (r.v < 1.0 || r.v > 1.09) ? 'warn' : '';
      const selCls = sel && sel.type === 'bus' && sel.id === b.id ? ' sel' : '';
      const c1 = state(view.bars[1]), c2 = state(view.bars[2]);
      p.bar[0].setAttribute('class', `bus-bar ${c1}${selCls}`);
      p.bar[1].setAttribute('class', `bus-bar ${c2}${selCls}`);
      const kv = r => r.energized ? (r.v * b.vn).toFixed(0) : '0';
      if (view.tied) {
        p.kv.textContent = view.energized ? `${kv(view.main)} kV` : 'spannungslos';
        p.kv.setAttribute('class', 'bus-val ' + c1);
      } else {
        p.kv.textContent = `${kv(view.bars[1])} | ${kv(view.bars[2])} kV`;
        p.kv.setAttribute('class', 'bus-val ' + (c1 === 'dead' || c2 === 'dead' ? 'dead' : c1 || c2 || 'split'));
      }
      const lost = snap.load[b.id] - snap.served[b.id];
      p.load.textContent = `Last ${fmt(snap.served[b.id])} MW` + (lost > 0.5 ? ` (${fmt(lost)} aus)` : '');
      p.load.setAttribute('class', 'load-row' + (lost > 0.5 ? ' crit' : ''));
    }
    for (const u of NET.units) {
      const p = this.parts.unit[u.id], st = { ...snap.topo.unit[u.id], on: unitOn(snap.topo, u.id) };
      const v = snap.unitP[u.id];
      let txt;
      if (!st.on) txt = `${u.short} AUS`;
      else if (u.type === 'tie') txt = `${v >= 0 ? 'Import' : 'Export'} ${fmt(Math.abs(v))} MW`;
      else if (u.type === 'storage' && v < -0.5) txt = `${u.short} pumpt ${fmt(-v)} MW`;
      else txt = `${u.short} ${fmt(v)} MW${st.mode === 'hand' ? ' (Hand)' : ''}`;
      p.t.firstChild.nodeValue = txt;
      p.t.setAttribute('class', 'unit-row' + (!st.on ? ' off' : '') + (sel && sel.type === 'unit' && sel.id === u.id ? ' sel' : ''));
    }
  }
}
