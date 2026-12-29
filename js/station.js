// Stationsbild: Einlinienschema einer Schaltanlage mit Doppelsammelschiene.
// Jedes Schaltgerät ist anklickbar (data-act="sw") und öffnet den Schaltdialog.

import { busById, baysOf, branchById, unitById } from './network.js';
import { bayLive } from './topology.js';

const PITCH = 92, X0 = 132, Y1 = 58, Y2 = 92, YJ = 150, YQ0 = 186, YQ9 = 230, YQ8 = 262, YEND = 296;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = v => Math.round(v).toLocaleString('de-DE');

function hit(bayId, dev, x, y, w, h, title) {
  return `<rect x="${x - w / 2}" y="${y - h / 2}" width="${w}" height="${h}" class="sw-hit"><title>${esc(title)}</title></rect>`;
}

// Trenner senkrecht: Kontakte bei y-10 und y+10, offen = Schaltmesser ausgeschwenkt
function disconnector(bayId, dev, x, y, closed, label, side, cls = '') {
  const blade = closed ? `<line x1="${x}" y1="${y + 10}" x2="${x}" y2="${y - 10}" class="sw-blade"/>`
    : `<line x1="${x}" y1="${y + 10}" x2="${x + 11 * side}" y2="${y - 7}" class="sw-blade"/>`;
  return `<g class="sw ds ${closed ? 'closed' : 'open'} ${cls}" data-act="sw" data-bay="${bayId}" data-dev="${dev}">
    ${hit(bayId, dev, x + 3 * side, y, 30, 30, `${label} ${closed ? 'EIN' : 'AUS'}`)}
    ${blade}<circle cx="${x}" cy="${y - 10}" r="2.4" class="sw-pin"/><circle cx="${x}" cy="${y + 10}" r="2.4" class="sw-pin"/>
    <text x="${x + 9 * side}" y="${y + 16}" text-anchor="${side > 0 ? 'start' : 'end'}" class="sw-name">${label}</text></g>`;
}

function breaker(bayId, x, y, closed, locked) {
  return `<g class="sw cbs ${closed ? 'closed' : 'open'} ${locked ? 'lock' : ''}" data-act="sw" data-bay="${bayId}" data-dev="q0">
    ${hit(bayId, 'q0', x, y, 34, 30, `Q0 ${closed ? 'EIN' : 'AUS'}`)}
    <rect x="${x - 7}" y="${y - 7}" width="14" height="14" class="sw-box"/>
    <text x="${x + 13}" y="${y + 4}" class="sw-name">Q0</text></g>`;
}

function earthing(bayId, x, y, closed) {
  const x1 = x + 8, x2 = x + 28;
  const blade = closed ? `<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" class="sw-blade"/>`
    : `<line x1="${x2}" y1="${y}" x2="${x1 + 3}" y2="${y - 11}" class="sw-blade"/>`;
  return `<g class="sw es ${closed ? 'closed' : 'open'}" data-act="sw" data-bay="${bayId}" data-dev="q8">
    ${hit(bayId, 'q8', x + 24, y + 4, 44, 32, `Q8 Erdungstrenner ${closed ? 'EIN (geerdet)' : 'AUS'}`)}
    <line x1="${x}" y1="${y}" x2="${x1}" y2="${y}" class="st-wire"/>${blade}
    <circle cx="${x1}" cy="${y}" r="2.4" class="sw-pin"/><circle cx="${x2}" cy="${y}" r="2.4" class="sw-pin"/>
    <path d="M${x2},${y} v8 M${x2 - 7},${y + 8} h14 M${x2 - 4.5},${y + 11.5} h9 M${x2 - 2},${y + 15} h4" class="sw-earth"/>
    <text x="${x2 + 10}" y="${y + 4}" class="sw-name">Q8</text></g>`;
}

export function stationWidth(stId) {
  return X0 + baysOf[stId].length * PITCH + 10;
}

export function stationSvg(stId, snap, lockout) {
  const st = busById[stId], bays = baysOf[stId], topo = snap.topo, view = snap.st[stId];
  const W = stationWidth(stId), H = 372;
  const xr = X0 + (bays.length - 1) * PITCH + 34;
  let g = '';
  for (const n of [1, 2]) {
    const y = n === 1 ? Y1 : Y2, r = view.bars[n];
    const cls = !r.energized ? 'dead' : (r.v < 0.95 || r.v > 1.105) ? 'crit' : (r.v < 1.0 || r.v > 1.09) ? 'warn' : '';
    const lock = lockout.has(`BB:${stId}.${n}`);
    g += `<line x1="${X0 - 36}" y1="${y}" x2="${xr}" y2="${y}" class="st-bar ${cls} ${lock ? 'lock' : ''}"/>`;
    g += `<text x="12" y="${y - 3}" class="st-barname">SS${n}</text>`;
    g += `<text x="12" y="${y + 11}" class="st-barval ${cls}">${r.energized ? (r.v * st.vn).toFixed(0) + ' kV' : 'spannungslos'}${lock ? ' · gesperrt' : ''}</text>`;
  }
  bays.forEach((bay, i) => {
    const x = X0 + i * PITCH, s = topo.bays[bay.id];
    const xa = x - 15, xb = x + 15;
    const live = bay.kind === 'coupler' ? (s.q0 && s.q1 && s.q2) : bayLive(topo, bay.id);
    const wire = 'st-wire' + (live ? '' : ' idle');
    // Anschluss an SS1 (links) und SS2 (rechts)
    g += `<circle cx="${xa}" cy="${Y1}" r="3.2" class="st-dot"/><circle cx="${xb}" cy="${Y2}" r="3.2" class="st-dot"/>`;
    g += `<path d="M${xa},${Y1} V${118 - 10} M${xa},${118 + 10} V${YJ} H${xb} V${118 + 10} M${xb},${118 - 10} V${Y2}" class="${wire}"/>`;
    g += disconnector(bay.id, 'q1', xa, 118, s.q1, 'Q1', -1);
    g += disconnector(bay.id, 'q2', xb, 118, s.q2, 'Q2', 1);
    let t1 = '', t2 = '', t3 = '', cls3 = '';
    if (bay.kind === 'coupler') {
      g += `<rect x="${x - 9}" y="${YJ - 9}" width="18" height="18" class="st-mask"/>`;
      g += breaker(bay.id, x, YJ, s.q0, false).replace(`x="${x + 13}" y="${YJ + 4}"`, `x="${x}" y="${YJ + 24}" text-anchor="middle"`);
      t1 = 'Kupplung'; t2 = 'SS1 – SS2'; t3 = live ? 'geschlossen' : 'offen'; cls3 = live ? '' : 'open';
      g += `<text x="${x}" y="${YQ0 + 34}" text-anchor="middle" class="st-t1">${t1}</text><text x="${x}" y="${YQ0 + 49}" text-anchor="middle" class="st-t2">${t2}</text><text x="${x}" y="${YQ0 + 64}" text-anchor="middle" class="st-t3 ${cls3}">${t3}</text>`;
      return;
    }
    const lockKey = bay.kind === 'unit' || bay.kind === 'line' || bay.kind === 'trafo' ? bay.ref : null;
    g += `<path d="M${x},${YJ} V${YQ0 - 7} M${x},${YQ0 + 7} V${bay.kind === 'line' ? YQ9 - 10 : YQ0 + 26}" class="${wire}"/>`;
    g += breaker(bay.id, x, YQ0, s.q0, lockKey && lockout.has(lockKey));
    let yText = YQ0 + 62;
    if (bay.kind === 'line') {
      g += `<path d="M${x},${YQ9 + 10} V${YEND}" class="${wire}"/><path d="M${x - 5},${YEND - 7} L${x},${YEND + 2} L${x + 5},${YEND - 7}" class="${wire}"/>`;
      g += disconnector(bay.id, 'q9', x, YQ9, s.q9, 'Q9', -1);
      g += earthing(bay.id, x, YQ8, s.q8);
      yText = YEND + 20;
      const br = branchById[bay.ref], r = snap.branches[br.id];
      const far = busById[bay.end === 'from' ? br.to : br.from].name;
      t1 = br.id + (br.sys ? ' Sys. ' + br.sys : ''); t2 = 'nach ' + far;
      const pEnd = bay.end === 'from' ? r.pFrom : r.pTo;
      if (s.q8) { t3 = 'geerdet'; cls3 = 'warn'; }
      else if (!r.inService) { t3 = lockout.has(br.id) ? 'AUSGELÖST' : 'AUS'; cls3 = lockout.has(br.id) ? 'crit' : 'open'; }
      else { t3 = `${fmt(pEnd)} MW ${fmt(r.loading)} %`; cls3 = r.loading >= 100 ? 'crit' : r.loading >= 90 ? 'warn' : ''; }
    } else if (bay.kind === 'trafo') {
      const br = branchById[bay.ref], r = snap.branches[br.id];
      g += `<circle cx="${x}" cy="${YQ0 + 33}" r="8" class="st-sym"/><circle cx="${x}" cy="${YQ0 + 44}" r="8" class="st-sym"/>`;
      yText = YQ0 + 72;
      t1 = br.id; t2 = bay.end === 'from' ? 'nach 220 kV' : 'von 380 kV';
      if (!r.inService) { t3 = lockout.has(br.id) ? 'AUSGELÖST' : 'AUS'; cls3 = lockout.has(br.id) ? 'crit' : 'open'; }
      else { t3 = `${fmt(bay.end === 'from' ? r.pFrom : r.pTo)} MW ${fmt(r.loading)} %`; cls3 = r.loading >= 100 ? 'crit' : r.loading >= 90 ? 'warn' : ''; }
    } else if (bay.kind === 'unit') {
      const u = unitById[bay.ref];
      g += `<circle cx="${x}" cy="${YQ0 + 38}" r="12" class="st-sym"/><text x="${x}" y="${YQ0 + 42}" text-anchor="middle" class="st-symt">${u.type === 'tie' ? '≈' : 'G'}</text>`;
      yText = YQ0 + 72;
      t1 = u.short + (u.type === 'tie' ? 'stelle' : ''); t2 = u.name.replace(/^(Windpark|PV-Cluster|Heizkraftwerk|GuD-Kraftwerk|Pumpspeicher|Kuppelstelle) /, '');
      if (!live) { t3 = lockout.has(u.id) ? 'AUSGEFALLEN' : 'AUS'; cls3 = lockout.has(u.id) ? 'crit' : 'open'; }
      else t3 = `${fmt(snap.unitP[u.id])} MW`;
    } else {
      g += `<path d="M${x - 6},${YQ0 + 26} L${x},${YQ0 + 38} L${x + 6},${YQ0 + 26} Z" class="st-load"/>`;
      yText = YQ0 + 62;
      const mw = snap.load[stId] * bay.share;
      const ok = live && snap.st[stId].bars[s.q1 ? 1 : 2].energized;
      t1 = 'Umspanner ' + bay.n; t2 = 'Netzlast';
      t3 = ok ? `${fmt(mw)} MW` : `${fmt(mw)} MW unversorgt`; cls3 = ok ? '' : 'crit';
    }
    g += `<text x="${x}" y="${yText}" text-anchor="middle" class="st-t1">${esc(t1)}</text><text x="${x}" y="${yText + 15}" text-anchor="middle" class="st-t2">${esc(t2)}</text><text x="${x}" y="${yText + 30}" text-anchor="middle" class="st-t3 ${cls3}">${esc(t3)}</text>`;
  });
  return `<svg class="station-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Stationsbild ${esc(st.name)}">${g}</svg>`;
}

