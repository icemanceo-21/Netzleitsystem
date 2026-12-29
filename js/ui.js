// Bedienoberfläche des Leitstands.

import { NET, busById, branchById, unitById, branchName } from './network.js';
import { unitOn, bayBars, couplerClosed } from './topology.js';
import { baysOf, bayName } from './network.js';
import { stationSvg } from './station.js';
import { Scada, SELECT_TIMEOUT_S } from './scada.js';
import { describeAction } from './switching.js';
import { isViolation } from './security.js';
import { Diagram } from './diagram.js';
import { lineChart } from './charts.js';

import { ScadaClient, api, passwordDialog } from './client.js';

// Am Leitsystemserver läuft der Kern zentral und dieser Arbeitsplatz meldet sich an.
// Ohne Server (Vorschau) läuft der Kern mit dem eingebauten Simulator im Browser.
const SERVER = document.querySelector('meta[name="leitsystem-mode"]')?.content === 'server';
const scada = SERVER ? await ScadaClient.connect(document.getElementById('modal')) : new Scada();
const can = perm => !scada.can || scada.can(perm);
const ui = { tab: 'netz', station: 'MST', fw: null, fwAt: 0, users: null, arch: { key: 'f', hours: 6, kind: 'alle', q: '', data: null, rows: null, at: 0, more: true }, sel: null, pointerDown: false, logFilter: 'alle', toast: null, chartKey: '' };
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (v, d = 0) => Number(v).toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
const hhmm = t => { const m = Math.floor(((t % 1440) + 1440) % 1440); return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
const fmtT = t => `Tag ${Math.floor(t / 1440) + 1}, ${hhmm(t)}`;
const TYPE_NAME = { wind: 'Windpark', pv: 'Photovoltaik', thermal: 'Thermisches Kraftwerk', storage: 'Pumpspeicher', tie: 'Kuppelstelle zum Nachbarnetz' };
const PRIO = { 1: 'Alarm', 2: 'Warnung', 3: 'Hinweis' };
const loadCls = v => v >= 100 ? 'crit' : v >= 90 ? 'warn' : 'ok';

// HTML nur ersetzen, wenn es sich geändert hat; Eingaben und Fokus bleiben erhalten
function setHtml(host, html) {
  if (host._html === html) return;
  const keep = {};
  host.querySelectorAll('input[id],select[id]').forEach(e => { keep[e.id] = e.type === 'checkbox' ? e.checked : e.value; });
  const active = document.activeElement && host.contains(document.activeElement) ? document.activeElement.id : null;
  const scroll = [...host.querySelectorAll('[data-scroll]')].map(e => [e.dataset.scroll, e.scrollTop]);
  host.innerHTML = html;
  host._html = html;
  for (const id in keep) {
    const e = document.getElementById(id);
    if (!e || !host.contains(e)) continue;
    if (e.type === 'checkbox') e.checked = keep[id]; else e.value = keep[id];
  }
  for (const [k, top] of scroll) { const e = host.querySelector(`[data-scroll="${k}"]`); if (e) e.scrollTop = top; }
  if (active) { const e = document.getElementById(active); if (e) e.focus(); }
}

function toast(text, kind = 'info') {
  ui.toast = { text, kind, ttl: 6 };
  renderToast();
}
function renderToast() {
  const t = $('toast');
  if (!ui.toast) { t.hidden = true; return; }
  t.hidden = false;
  t.className = 'toast ' + ui.toast.kind;
  t.textContent = ui.toast.text;
}

// Ergebnis einer Bedienhandlung anzeigen: lokal sofort, am Server nach dessen Antwort
function done(p, okText, kind = 'ok') {
  return Promise.resolve(p).then(r => {
    if (r && r.ok === false) toast(r.error || 'Nicht ausgeführt.', 'crit');
    else if (okText) toast(okText, kind);
    renderAll(true);
    return r;
  });
}

// ---------- Kopfzeile ----------
function renderHeader() {
  const s = scada.snap, t = s.totals;
  const df = Math.abs(s.freq - 50);
  const viol = scada.n1.filter(isViolation).length;
  const c = scada.alarms.counts();
  const share = t.gen > 0 ? 100 * t.res / t.gen : 0;
  const kpi = (label, value, unit, cls = '') => `<div class="kpi ${cls}"><span>${label}</span><b>${value}<small>${unit}</small></b></div>`;
  setHtml($('kpis'),
    kpi('Frequenz', fmt(s.freq, 3), 'Hz', df >= 0.2 ? 'crit' : df >= 0.1 ? 'warn' : '') +
    kpi('Netzlast', fmt(t.load), 'MW') +
    kpi('Erzeugung', fmt(t.gen), 'MW') +
    kpi('Anteil Wind + PV', fmt(share), '%') +
    kpi(t.exchange >= 0 ? 'Import' : 'Export', fmt(Math.abs(t.exchange)), 'MW') +
    kpi('Netzverluste', fmt(t.losses), 'MW') +
    (t.lostLoad > 1 ? kpi('Unversorgt', fmt(t.lostLoad), 'MW', 'crit') : '') +
    (s.links ? (() => { const n = Object.values(s.links).filter(Boolean).length, all = NET.buses.length; return kpi('Fernwirk', `${n}/${all}`, 'Stationen', n < all ? 'crit' : ''); })() : '') +
    `<div class="kpi state ${viol ? 'warn' : 'ok'}"><span>Netzsicherheit</span><b>${viol ? '(n-1) verletzt' : '(n-1) sicher'}</b></div>`);
  $('clock').textContent = fmtT(s.tMin);
  document.querySelectorAll('[data-act="speed"]').forEach(b => { b.setAttribute('aria-pressed', String(Number(b.dataset.v) === scada.speed)); b.disabled = !can('trainer'); });
  if (SERVER) {
    const u = scada.user, busy = scada.misc.busy, badge = $('mode-badge');
    const other = busy.selection && busy.selection !== u.display ? `Befehlsgabe: ${busy.selection}`
      : busy.sequence && busy.sequence.owner !== u.display ? `Schaltfolge: ${busy.sequence.owner}` : '';
    badge.textContent = scada.connected ? `Leitsystemserver · ${scada.misc.label}` : 'Verbindung zum Server unterbrochen, Anzeige nicht aktuell';
    badge.classList.toggle('lost', !scada.connected);
    setHtml($('user-box'), `<div class="user-id"><b>${esc(u.display)}</b><span>${esc(u.roleName)} · <span title="${esc(scada.misc.online.join(', '))}">${scada.misc.online.length} angemeldet</span></span></div>
      ${other ? `<span class="chip p2" title="${busy.sequence && !busy.selection ? esc(busy.sequence.title) : 'Ein anderer Arbeitsplatz schaltet gerade'}">${esc(other)}</span>` : ''}
      <button class="btn small" data-act="pw">Kennwort</button><button class="btn small" data-act="logout">Abmelden</button>`);
  }
  setHtml($('alarm-count'),
    `<span class="chip p1 ${c[1] ? '' : 'zero'}">${c[1]} Alarm${c[1] === 1 ? '' : 'e'}</span>` +
    `<span class="chip p2 ${c[2] ? '' : 'zero'}">${c[2]} Warnung${c[2] === 1 ? '' : 'en'}</span>` +
    `<span class="chip p3 ${c[3] ? '' : 'zero'}">${c[3]} Hinweis${c[3] === 1 ? '' : 'e'}</span>` +
    `<span class="unacked ${c.unacked ? 'on' : ''}">${c.unacked} unquittiert</span>`);
}

// ---------- Alarmliste ----------
function renderAlarms() {
  const list = scada.alarms.list();
  const rows = list.map(a => `
    <tr class="p${a.prio} ${a.acked ? 'acked' : 'new'} ${a.active ? '' : 'gone'}">
      <td><span class="chip p${a.prio}">${PRIO[a.prio]}</span></td>
      <td class="num">${hhmm(a.tCome)}</td>
      <td>${esc(a.station || '')}</td>
      <td class="msg">${a.ref ? `<button class="link" data-act="pick-ref" data-id="${a.ref}">${esc(a.text)}</button>` : esc(a.text)}</td>
      <td>${a.active ? 'steht an' : 'gegangen ' + hhmm(a.tGo)}</td>
      <td class="act">${a.acked ? '<span class="muted">quittiert</span>' : can('operate') ? `<button class="btn small" data-act="ack" data-key="${esc(a.key)}">Quittieren</button>` : '<span class="muted">unquittiert</span>'}</td>
    </tr>`).join('');
  setHtml($('alarm-body'), list.length
    ? `<table class="tbl alarms"><thead><tr><th>Priorität</th><th>Zeit</th><th>Station</th><th>Meldung</th><th>Zustand</th><th></th></tr></thead><tbody>${rows}</tbody></table>`
    : '<p class="empty">Keine anstehenden Meldungen.</p>');
}

// ---------- Detailbereich ----------
function bar(v) {
  return `<div class="meter ${loadCls(v)}"><i style="width:${Math.min(100, v)}%"></i><span>${fmt(v)} %</span></div>`;
}

function sideBranch(id) {
  const br = branchById[id], r = scada.snap.branches[id], topo = scada.snap.topo;
  const locked = scada.lockout.has(id);
  const ca = scada.n1.find(c => c.outage === id);
  const sa = topo.bays[id + ':from'], sb = topo.bays[id + ':to'];
  const earthed = sa.q8 || sb.q8;
  const isolated = br.kind === 'line' && sa.q9 === false && sb.q9 === false;
  const status = locked ? '<span class="pill crit">Ausgelöst, Wiedereinschaltung gesperrt</span>'
    : r.inService ? '<span class="pill ok">In Betrieb</span>'
      : isolated && sa.q8 && sb.q8 ? '<span class="pill warnp">Freigeschaltet und beidseitig geerdet</span>'
        : earthed ? '<span class="pill warnp">Außer Betrieb, einseitig geerdet</span>'
          : isolated ? '<span class="pill off">Freigeschaltet, nicht geerdet</span>' : '<span class="pill off">Außer Betrieb</span>';
  const field = end => {
    const bay = id + ':' + end, st = busById[br[end]], s = topo.bays[bay];
    const extra = br.kind === 'line' ? `, Q9 ${s.q9 ? 'EIN' : 'AUS'}${s.q8 ? ', geerdet' : ''}` : '';
    return `<div class="field"><div><b>Feld ${esc(st.name)}</b><span class="sw ${s.q0 ? 'on' : 'offs'}">Q0 ${s.q0 ? 'EIN' : 'AUS'}</span>
      <span class="muted">an ${bayBars(topo, bay)}${extra}</span>
      <button class="link" data-act="station" data-id="${st.id}">Stationsbild ${esc(st.name)}</button></div>
      <button class="btn" data-act="sw" data-bay="${bay}" data-dev="q0">Q0 ${s.q0 ? 'ausschalten' : 'einschalten'}</button></div>`;
  };
  return `<h2>${esc(branchName(br))}</h2>
    <p class="sub">${br.kind === 'trafo' ? 'Kuppeltransformator 380/220 kV' : br.vn + '-kV-Freileitung, ' + br.km + ' km'}, Grenzleistung ${fmt(br.rate)} MVA</p>
    <p>${status}</p>
    <h3>Auslastung</h3>${bar(r.loading)}
    <table class="kv">
      <tr><th>${esc(busById[br.from].name)}</th><td>${fmt(r.pFrom)} MW</td><td>${fmt(r.qFrom)} Mvar</td></tr>
      <tr><th>${esc(busById[br.to].name)}</th><td>${fmt(r.pTo)} MW</td><td>${fmt(r.qTo)} Mvar</td></tr>
      <tr><th>Verluste</th><td>${fmt(r.pFrom + r.pTo, 1)} MW</td><td></td></tr>
    </table>
    <h3>Schaltfelder</h3>${field('from')}${field('to')}
    <h3>Schaltfolgen</h3>
    <div class="inline"><button class="btn" data-act="seq-plan" data-kind="isolate" data-id="${id}">${br.kind === 'line' ? 'Freischalten und erden' : 'Außer Betrieb nehmen'}</button>
      <button class="btn" data-act="seq-plan" data-kind="restore" data-id="${id}" ${r.inService ? 'disabled' : ''}>In Betrieb nehmen</button></div>
    <p class="note">Einzelne Trenner und Erdungstrenner werden im Stationsbild geschaltet.</p>
    ${locked ? '<p class="note crit">Schutzauslösung in der Alarmliste quittieren, dann ist das Einschalten freigegeben.</p>' : ''}
    ${ca ? `<h3>Ausfall dieses Zweigs</h3><p class="note ${isViolation(ca) ? 'warn' : ''}">${ca.lostLoad > 1 ? fmt(ca.lostLoad) + ' MW Last unversorgt. ' : ''}Höchste Auslastung danach: ${fmt(ca.maxLoading)} % auf ${esc(branchName(branchById[ca.worstBranch]))}.</p>` : ''}`;
}

function sideBus(id) {
  const b = busById[id], s = scada.snap, view = s.st[id], topo = s.topo;
  const brs = NET.branches.filter(x => x.from === id || x.to === id);
  const units = NET.units.filter(u => u.bus === id);
  const lost = s.load[id] - s.served[id];
  const barRow = n => { const r = view.bars[n]; return `<tr><th>SS${n}</th><td>${r.energized ? fmt(r.v * b.vn, 1) + ' kV' : 'spannungslos'}</td><td>${r.energized ? fmt(r.ang * 180 / Math.PI, 1) + '°' : ''}</td></tr>`; };
  const ca = scada.n1.filter(c => c.kind === 'bar' && c.outage.startsWith(id + '.'));
  return `<h2>Station ${esc(b.name)}</h2>
    <p class="sub">${b.vn}-kV-Schaltanlage mit Doppelsammelschiene${b.shuntMvar ? ', Kompensation ' + b.shuntMvar + ' Mvar' : ''}</p>
    <p>${!view.energized ? '<span class="pill crit">Spannungslos</span>' : view.tied ? '<span class="pill ok">Sammelschienen gekuppelt</span>' : '<span class="pill warnp">Sammelschienen getrennt betrieben</span>'}</p>
    <button class="btn primary" data-act="station" data-id="${id}">Stationsbild öffnen</button>
    <table class="kv">${barRow(1)}${barRow(2)}
      <tr><th>Kupplung</th><td>${couplerClosed(topo, id) ? 'geschlossen' : 'offen'}</td><td></td></tr>
      <tr><th>Last</th><td>${fmt(s.served[id])} MW</td><td>${lost > 0.5 ? fmt(lost) + ' MW aus' : 'versorgt'}</td></tr>
    </table>
    ${units.length ? '<h3>Einspeisung</h3>' + units.map(u => `<button class="row-link" data-act="pick" data-type="unit" data-id="${u.id}"><span>${esc(u.name)} <i class="muted">${bayBars(topo, 'U:' + u.id)}</i></span><b>${fmt(s.unitP[u.id])} MW</b></button>`).join('') : ''}
    <h3>Abgänge</h3>
    ${brs.map(x => { const q = s.branches[x.id]; const bay = x.id + ':' + (x.from === id ? 'from' : 'to'); return `<button class="row-link" data-act="pick" data-type="branch" data-id="${x.id}"><span>${esc(branchName(x))} <i class="muted">${bayBars(topo, bay)}</i></span><b class="${q.inService ? loadCls(q.loading) : 'offt'}">${q.inService ? fmt(q.loading) + ' %' : 'AUS'}</b></button>`; }).join('')}
    ${ca.length ? '<h3>Sammelschienenfehler</h3>' + ca.map(c => `<p class="note ${c.maxLoading > 100 ? 'warn' : ''}">${esc(c.name.replace('Sammelschiene ' + b.name + ' ', ''))}: ${fmt(Math.max(0, c.lostLoad))} MW Last aus, höchste Auslastung danach ${fmt(c.maxLoading)} %.</p>`).join('') : ''}`;
}

function sideUnit(id) {
  const u = unitById[id], s = scada.snap, st = { ...s.topo.unit[id], on: unitOn(s.topo, id) };
  const p = s.unitP[id], res = u.type === 'wind' || u.type === 'pv';
  const locked = scada.lockout.has(id);
  const ctl = u.type === 'tie' ? '<p class="note">Der Austausch mit dem Nachbarnetz ergibt sich aus der Leistungsbilanz der Regelzone.</p>' : `
    <h3>${res ? 'Einspeisemanagement' : 'Einsatz'}</h3>
    <p class="sub">Betriebsart: <b>${st.mode === 'hand' ? 'Hand, Sollwert ' + fmt(st.setpoint) + ' MW' : 'Fahrplan'}</b></p>
    <label for="sp-${id}">${res ? 'Begrenzung auf' : 'Sollwert'} (MW, ${fmt(u.pMin)} bis ${fmt(u.pMax)})</label>
    <div class="inline"><input id="sp-${id}" type="number" min="${u.pMin}" max="${u.pMax}" step="50" placeholder="${Math.round(p)}" value="${st.mode === 'hand' ? Math.round(st.setpoint) : ''}">
      <button class="btn primary" data-act="unit-hand" data-id="${id}" data-input="sp-${id}">Sollwert senden</button></div>
    <button class="btn" data-act="unit-auto" data-id="${id}" ${st.mode === 'auto' ? 'disabled' : ''}>Zurück in Fahrplanbetrieb</button>`;
  return `<h2>${esc(u.name)}</h2>
    <p class="sub">${TYPE_NAME[u.type]}, Station ${esc(busById[u.bus].name)}</p>
    <p>${locked ? '<span class="pill crit">Ausgefallen, Zuschaltung gesperrt</span>' : st.on ? '<span class="pill ok">Am Netz</span>' : '<span class="pill off">Vom Netz getrennt</span>'}</p>
    <table class="kv">
      <tr><th>Wirkleistung</th><td>${fmt(p)} MW</td><td></td></tr>
      ${res ? `<tr><th>Dargebot</th><td>${fmt(s.avail[id])} MW</td><td>${p < s.avail[id] - 1 && st.on ? 'abgeregelt' : ''}</td></tr>` : ''}
      <tr><th>Leistungsbereich</th><td>${fmt(u.pMin)} bis ${fmt(u.pMax)} MW</td><td></td></tr>
    </table>
    ${ctl}
    <h3>Schaltfeld</h3><div class="field"><div><b>Station ${esc(busById[u.bus].name)}</b><span class="sw ${s.topo.bays['U:' + id].q0 ? 'on' : 'offs'}">Q0 ${s.topo.bays['U:' + id].q0 ? 'EIN' : 'AUS'}</span>
      <span class="muted">an ${bayBars(s.topo, 'U:' + id)}</span>
      <button class="link" data-act="station" data-id="${u.bus}">Stationsbild ${esc(busById[u.bus].name)}</button></div>
      <button class="btn" data-act="sw" data-bay="U:${id}" data-dev="q0">Q0 ${s.topo.bays['U:' + id].q0 ? 'ausschalten' : 'einschalten'}</button></div>`;
}

function sideOverview() {
  const s = scada.snap, p = s.unitP, t = s.totals;
  const row = (k, v) => `<tr><th>${k}</th><td>${fmt(v)} MW</td></tr>`;
  return `<h2>Regelzone Mitte</h2>
    <p class="sub">Ein Betriebsmittel im Netzbild anklicken: Leitung, Schalter, Station oder Einspeiser.</p>
    <h3>Leistungsbilanz</h3>
    <table class="kv">
      ${row('Wind', p.G_NHF + p.G_WND)}${row('Photovoltaik', p.G_SDK + p.G_HGL)}
      ${row('Thermisch', p.G_WTL + p.G_KWL)}${row('Pumpspeicher', p.G_ALP)}
      ${row('Austausch (Import +)', p.TIE)}
      <tr class="sum"><th>Netzlast</th><td>${fmt(t.load - Math.max(0, -p.G_ALP))} MW</td></tr>
      ${row('Netzverluste', t.losses)}
    </table>
    <h3>Höchste Auslastungen</h3>
    ${NET.branches.map(b => ({ b, r: s.branches[b.id] })).filter(x => x.r.inService).sort((a, b) => b.r.loading - a.r.loading).slice(0, 5)
    .map(x => `<button class="row-link" data-act="pick" data-type="branch" data-id="${x.b.id}"><span>${esc(branchName(x.b))}</span><b class="${loadCls(x.r.loading)}">${fmt(x.r.loading)} %</b></button>`).join('')}`;
}

function sideSequence() {
  const q = scada.sequence, pv = q.preview;
  const state = q.done ? '<span class="pill ok">Abgeschlossen</span>'
    : q.halt ? `<span class="pill ${q.halt.type === 'blocked' ? 'crit' : 'warnp'}">Angehalten bei Schritt ${q.pos + 1}</span>`
      : q.auto ? '<span class="pill ok">Läuft automatisch</span>'
        : q.started ? `<span class="pill off">Schritt ${q.pos + 1} von ${q.steps.length} steht an</span>` : '<span class="pill off">Geplant, noch nicht gestartet</span>';
  const mark = { erledigt: '✓', 'übersprungen': '–', gesperrt: '✕', Warnung: '!', 'läuft': '…', offen: '' };
  const steps = q.steps.map((st, i) => {
    const cur = i === q.pos && !q.done;
    const cls = st.status === 'erledigt' || st.status === 'übersprungen' ? 'done' : st.status === 'gesperrt' ? 'blk' : st.status === 'Warnung' ? 'wrn' : cur ? 'cur' : '';
    return `<li class="${cls}"><span class="mk">${mark[st.status] || (cur ? '▸' : i + 1)}</span><span>${esc(st.label)}${st.note ? `<small>${esc(st.note)}</small>` : ''}</span></li>`;
  }).join('');
  const bad = pv.after > 100 && pv.after > pv.before + 0.5 || pv.lostLoad > 1 || !pv.converged;
  const halt = !q.halt ? '' : `<div class="box ${q.halt.type === 'blocked' ? 'crit' : 'warn'}"><b>${q.halt.type === 'blocked' ? 'Schritt verriegelt' : 'Warnung aus der Schaltprüfung'}</b><ul>${q.halt.reasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul></div>
    ${q.halt.type === 'warn' ? '<label class="check"><input type="checkbox" id="seq-override"> Warnung gelesen, Schritt trotzdem ausführen</label>' : '<p class="note">Ursache beheben, dann den Schritt erneut ausführen.</p>'}`;
  const buttons = q.done ? '<button class="btn primary" data-act="seq-close">Schließen</button>'
    : `<button class="btn primary" data-act="seq-step" ${q.busy ? 'disabled' : ''}>${q.busy ? 'Schritt läuft …' : q.halt ? 'Schritt erneut ausführen' : 'Nächsten Schritt ausführen'}</button>
       ${q.auto ? '<button class="btn" data-act="seq-auto" data-v="0">Anhalten</button>' : '<button class="btn" data-act="seq-auto" data-v="1">Alle Schritte ausführen</button>'}
       <button class="btn" data-act="seq-close">${q.started ? 'Schaltfolge abbrechen' : 'Verwerfen'}</button>`;
  return `<p class="eyebrow">Schaltfolge</p><h2>${esc(q.title)}</h2><p style="margin:8px 0">${state}</p>
    <h3>Vorschau: Netz nach Abschluss</h3>
    <table class="kv"><tr><th>Höchste Auslastung jetzt</th><td>${fmt(pv.before)} %</td></tr>
      <tr><th>nach der Schaltfolge</th><td><b class="${loadCls(pv.after)}">${fmt(pv.after)} %</b></td></tr>
      <tr><th>Lastausfall</th><td>${pv.lostLoad > 1 ? `<b class="crit">${fmt(pv.lostLoad)} MW</b>` : '0 MW'}</td></tr></table>
    ${bad ? `<p class="note warn">${!pv.converged ? 'Der Lastfluss nach der Schaltfolge ist nicht lösbar. ' : ''}${pv.after > 100 ? `Überlast erwartet auf ${esc(branchName(branchById[pv.worstBranch]))}. ` : ''}${pv.lostLoad > 1 ? 'Die Schaltfolge unterbricht die Versorgung. ' : ''}</p>` : ''}
    <h3>Schritte</h3><ol class="steps">${steps}</ol>
    ${halt}
    <div class="inline" style="margin-top:12px">${buttons}</div>
    <p class="note">Jeder Schritt durchläuft die Schaltprüfung. Bei Verriegelung oder Warnung hält die Schaltfolge an.</p>`;
}

function renderSide() {
  if (scada.sequence) { setHtml($('side'), sideSequence()); return; }
  const sel = ui.sel;
  const html = !sel ? sideOverview() : sel.type === 'branch' ? sideBranch(sel.id) : sel.type === 'bus' ? sideBus(sel.id) : sideUnit(sel.id);
  setHtml($('side'), (sel ? '<button class="link back" data-act="pick-none">Zur Übersicht</button>' : '') + html);
}

// ---------- Reiter ----------
function tabSecurity() {
  const n1 = scada.n1, viol = n1.filter(isViolation);
  const rows = n1.map(c => {
    const v = isViolation(c);
    const pick = c.kind === 'unit' ? 'unit' : c.kind === 'bar' ? 'bus' : 'branch';
    const pid = c.kind === 'bar' ? c.outage.split('.')[0] : c.outage;
    return `<tr class="${v ? 'viol' : ''}">
      <td><span class="chip ${v ? 'p2' : c.kind === 'bar' ? 'p3' : 'okc'}">${v ? 'Verletzung' : c.kind === 'bar' ? 'Sonderfall' : 'sicher'}</span></td>
      <td><button class="link" data-act="pick" data-type="${pick}" data-id="${pid}">${esc(c.name)}</button></td>
      <td>${c.kind === 'unit' ? 'Erzeugung' : c.kind === 'trafo' ? 'Transformator' : c.kind === 'bar' ? 'Sammelschiene' : 'Leitung'}</td>
      <td class="num"><b class="${loadCls(c.maxLoading)}">${fmt(c.maxLoading)} %</b></td>
      <td>${c.worstBranch ? esc(branchName(branchById[c.worstBranch])) : ''}</td>
      <td class="num">${c.lostLoad > 1 ? fmt(c.lostLoad) + ' MW' : '0 MW'}</td>
      <td class="num">${fmt(c.minV * 100, 1)} %</td>
      <td>${c.split ? 'Netztrennung' : ''}${c.converged ? '' : ' Lastfluss nicht lösbar'}</td></tr>`;
  }).join('');
  return `<div class="pane-head"><h2>Netzsicherheitsrechnung</h2>
      <p class="${viol.length ? 'note warn' : 'note okn'}">${viol.length
    ? `(n-1)-Kriterium verletzt in ${viol.length} von ${n1.filter(c => c.kind !== 'bar').length} Ausfallvarianten. Abhilfe: Einspeisung verlagern (Reiter Erzeugung) oder Schaltzustand ändern.`
    : `(n-1)-Kriterium erfüllt. ${n1.filter(c => c.kind !== 'bar').length} Ausfallvarianten gerechnet, keine führt zu Überlast oder Folgeausfällen.`}</p>
      <p class="note">Sammelschienenfehler sind außergewöhnliche Ausfälle: Sie werden mitgerechnet und als Sonderfall gezeigt, zählen aber nicht zum (n-1)-Kriterium.</p></div>
    <div class="scroll" data-scroll="sec"><table class="tbl"><thead><tr><th>Bewertung</th><th>Ausfall von</th><th>Art</th><th class="num">Höchste Auslastung</th><th>auf Zweig</th><th class="num">Lastausfall</th><th class="num">Min. Spannung</th><th>Bemerkung</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function tabForecast() {
  const la = scada.lookahead;
  const rows = la.map((h, i) => {
    const cls = h.n1Loading > 100 || h.maxLoading > 100 || h.n1LostLoad > 1;
    return `<tr class="${cls ? 'viol' : ''}"><td class="num">${i === 0 ? 'jetzt' : hhmm(h.t)}</td>
      <td class="num">${fmt(h.load)}</td><td class="num">${fmt(h.wind)}</td><td class="num">${fmt(h.pv)}</td>
      <td class="num">${fmt(h.thermal)}</td><td class="num">${fmt(h.storage)}</td><td class="num">${fmt(h.exchange)}</td>
      <td class="num"><b class="${loadCls(h.maxLoading)}">${fmt(h.maxLoading)} %</b></td><td>${h.worstBranch || ''}</td>
      <td class="num"><b class="${loadCls(h.n1Loading)}">${fmt(h.n1Loading)} %</b></td>
      <td>${h.n1Outage ? `Ausfall ${h.n1Outage}, Überlast auf ${h.n1Branch}` : ''}</td></tr>`;
  }).join('');
  const crit = la.filter(h => h.n1Loading > 100 || h.maxLoading > 100);
  return `<div class="pane-head"><h2>Vorschaurechnung für die nächsten 24 Stunden</h2>
    <p class="${crit.length ? 'note warn' : 'note okn'}">${crit.length
    ? `Engpass erwartet in ${crit.length} Stunde${crit.length > 1 ? 'n' : ''}, zuerst um ${hhmm(crit[0].t)} Uhr. Gerechnet mit Prognosewerten im aktuellen Schaltzustand.`
    : 'Kein Engpass erwartet. Gerechnet mit Prognosewerten im aktuellen Schaltzustand.'}</p></div>
    <div class="scroll" data-scroll="fc">
      <div class="charts">
        <figure><figcaption>Last und Einspeisung aus Wind und PV</figcaption><div id="ch-energy" class="chart"></div></figure>
        <figure><figcaption>Höchste Zweigauslastung im Netz</figcaption><div id="ch-loading" class="chart"></div></figure>
      </div>
      <table class="tbl"><thead><tr><th class="num">Zeit</th><th class="num">Last MW</th><th class="num">Wind MW</th><th class="num">PV MW</th><th class="num">Thermisch MW</th><th class="num">Speicher MW</th><th class="num">Import MW</th><th class="num">Auslastung</th><th>Zweig</th><th class="num">nach (n-1)</th><th>kritische Variante</th></tr></thead><tbody>${rows}</tbody></table>
    </div>`;
}

function drawCharts() {
  const la = scada.lookahead;
  const key = la[0].t + ':' + la.map(h => Math.round(h.n1Loading)).join(',') + ':' + $('tab-body').clientWidth;
  const a = $('ch-energy'), b = $('ch-loading');
  if (!a || !b || (ui.chartKey === key && a.firstChild)) return;
  ui.chartKey = key;
  const css = getComputedStyle(document.documentElement);
  const c = n => css.getPropertyValue(n).trim();
  const labels = la.map(h => hhmm(h.t));
  lineChart(a, { title: 'Last und Einspeisung', labels, unit: 'MW', series: [
    { name: 'Netzlast', color: c('--s1'), values: la.map(h => h.load) },
    { name: 'Wind', color: c('--s2'), values: la.map(h => h.wind) },
    { name: 'PV', color: c('--s3'), values: la.map(h => h.pv) }] });
  lineChart(b, { title: 'Höchste Zweigauslastung', labels, unit: '%', yMax: 120, threshold: { value: 100, label: 'Grenze 100 %' }, series: [
    { name: 'Grundfall', color: c('--s1'), values: la.map(h => h.maxLoading) },
    { name: 'nach (n-1)', color: c('--s2'), values: la.map(h => h.n1Loading) }] });
}

function tabGeneration() {
  const s = scada.snap;
  const rows = NET.units.filter(u => u.type !== 'tie').map(u => {
    const st = { ...s.topo.unit[u.id], on: unitOn(s.topo, u.id) }, p = s.unitP[u.id];
    const res = u.type === 'wind' || u.type === 'pv';
    return `<tr>
      <td><button class="link" data-act="pick" data-type="unit" data-id="${u.id}">${esc(u.name)}</button></td>
      <td>${esc(busById[u.bus].name)}</td>
      <td><span class="sw ${st.on ? 'on' : 'offs'}">${st.on ? 'EIN' : 'AUS'}</span></td>
      <td class="num"><b>${fmt(p)}</b></td>
      <td class="num">${res ? fmt(s.avail[u.id]) : fmt(u.pMax)}</td>
      <td>${st.mode === 'hand' ? `<span class="chip p3">Hand ${fmt(st.setpoint)} MW</span>` : 'Fahrplan'}</td>
      <td><div class="inline"><input id="gsp-${u.id}" type="number" aria-label="Sollwert ${esc(u.name)} in MW" min="${u.pMin}" max="${u.pMax}" step="50" placeholder="${Math.round(p)}" value="${st.mode === 'hand' ? Math.round(st.setpoint) : ''}">
        <button class="btn small primary" data-act="unit-hand" data-id="${u.id}" data-input="gsp-${u.id}">Senden</button>
        <button class="btn small" data-act="unit-auto" data-id="${u.id}" ${st.mode === 'auto' ? 'disabled' : ''}>Fahrplan</button></div></td></tr>`;
  }).join('');
  return `<div class="pane-head"><h2>Erzeugung und Redispatch</h2>
    <p class="note">Im Fahrplanbetrieb decken die steuerbaren Einheiten die Residuallast nach Einsatzreihenfolge. Ein Handsollwert begrenzt Wind und PV oder legt die Leistung eines Kraftwerks fest; die übrigen Fahrplaneinheiten gleichen aus.</p></div>
    <div class="scroll" data-scroll="gen"><table class="tbl"><thead><tr><th>Einheit</th><th>Station</th><th>Netzschalter</th><th class="num">Ist MW</th><th class="num">Verfügbar MW</th><th>Betriebsart</th><th>Sollwert MW</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="note">Austausch über die Kuppelstelle Ostmark: <b>${fmt(Math.abs(s.unitP.TIE))} MW ${s.unitP.TIE >= 0 ? 'Import' : 'Export'}</b></p></div>`;
}

function tabStation() {
  const id = ui.station, b = busById[id], s = scada.snap, view = s.st[id];
  const chips = NET.buses.map(x => {
    const v = s.st[x.id];
    const mark = !v.energized ? ' crit' : !v.tied ? ' split' : '';
    return `<button class="seg${mark}" data-act="station" data-id="${x.id}" aria-pressed="${x.id === id}">${esc(x.name)}${!v.tied ? ' ·' : ''}</button>`;
  }).join('');
  return `<div class="pane-head"><h2>Stationsbild ${esc(b.name)}, ${b.vn} kV</h2>
    <div class="filters wrap">${chips}</div>
    <p>${!view.energized ? '<span class="pill crit">Spannungslos</span>' : view.tied ? '<span class="pill ok">Sammelschienen gekuppelt</span>' : '<span class="pill warnp">Sammelschienen getrennt betrieben</span>'}
      <span class="muted">Schaltgerät anklicken, um die Schalthandlung anzuwählen. Q1/Q2 Sammelschienentrenner, Q0 Leistungsschalter, Q9 Abgangstrenner, Q8 Erdungstrenner. Leistung positiv = aus der Station heraus.</span></p></div>
    <div class="seqbar"><span class="muted">Schaltfolgen:</span>
      <select id="st-bay" aria-label="Feld">${baysOf[id].filter(x => x.kind !== 'coupler').map(x => `<option value="${x.id}">${esc(bayName(x).replace(/^Feld /, ''))} (${bayBars(s.topo, x.id)})</option>`).join('')}</select>
      <button class="btn small" data-act="seq-plan" data-kind="transfer" data-input="st-bay">Feld auf andere Sammelschiene</button>
      <button class="btn small" data-act="seq-plan" data-kind="clear" data-id="${id}" data-n="1">SS1 freimachen</button>
      <button class="btn small" data-act="seq-plan" data-kind="clear" data-id="${id}" data-n="2">SS2 freimachen</button>
      <button class="btn small" data-act="seq-plan" data-kind="couple" data-id="${id}" ${couplerClosed(s.topo, id) ? 'disabled' : ''}>Sammelschienen kuppeln</button>
      <button class="btn small" data-act="seq-plan" data-kind="normalize" data-id="${id}">Normalschaltzustand</button></div>
    <div class="scroll station-scroll" data-scroll="st">${stationSvg(id, s, scada.lockout)}</div>`;
}

function tabTelecontrol() {
  if (!scada.telecontrol) {
    return `<div class="pane-head"><h2>Fernwirktechnik</h2>
      <p class="note">Diese Ansicht läuft mit dem eingebauten Simulator, ohne Fernwirkprotokoll und ohne Server. Für den Betrieb mit Leitsystemserver das Projekt lokal mit <code>npm start</code> starten, <code>http://127.0.0.1:8080</code> öffnen und anmelden: Dann kommen alle Prozessdaten über je eine IEC-60870-5-104-Verbindung pro Station, mehrere Arbeitsplätze arbeiten gemeinsam, und Messwerte und Protokolle werden archiviert.</p></div>`;
  }
  if (Date.now() - ui.fwAt > 1500) {
    ui.fwAt = Date.now();
    api('api/telecontrol').then(j => { ui.fw = j.ok && j.links ? j : null; });
  }
  const fw = ui.fw;
  if (!fw) return '<div class="pane-head"><h2>Fernwirktechnik</h2><p class="note">Status wird vom Server geladen …</p></div>';
  const rows = fw.links.map(l => `<tr><td>${esc(busById[l.station].name)}</td><td class="num">${l.ca}</td><td class="num">${esc(l.host)}:${l.port}</td>
    <td>${l.up && l.interrogated ? '<span class="chip okc">verbunden</span>' : l.up ? '<span class="chip p2">Generalabfrage läuft</span>' : '<span class="chip p1">gestört</span>'}</td>
    <td class="num">${fmt(l.rxI)}</td><td class="num">${fmt(l.txI)}</td>
    <td>${can('trainer') ? `<button class="btn small" data-act="fw-link" data-id="${l.station}" data-v="${l.up ? 0 : 1}">${l.up ? 'Trennen' : 'Verbinden'}</button>` : ''}</td></tr>`).join('');
  const tele = fw.telegrams.slice().reverse().map(t => `<tr><td class="num">${new Date(t.at).toLocaleTimeString('de-DE')}</td><td>${esc(busById[t.station].name)}</td><td>${t.dir === 'tx' ? 'Befehlsrichtung' : 'Melderichtung'}</td><td class="mono">${esc(t.text)}</td></tr>`).join('');
  return `<div class="logs">
    <section><h2>Verbindungen zu den Stationen</h2><p class="note">Je Station eine IEC-60870-5-104-Verbindung. ${fw.points} Datenpunkte im Prozessabbild.</p>
      <div class="scroll" data-scroll="fwl"><table class="tbl"><thead><tr><th>Station</th><th class="num">CA</th><th class="num">Adresse</th><th>Zustand</th><th class="num">Empfangen</th><th class="num">Gesendet</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></section>
    <section><h2>Telegramme</h2><p class="note">Meldungen und Befehle der letzten Zeit, neueste zuerst. Der Messwertstrom ist ausgeblendet.</p>
      <div class="scroll" data-scroll="fwt"><table class="tbl"><thead><tr><th>Zeit</th><th>Station</th><th>Richtung</th><th>Telegramm</th></tr></thead><tbody>${tele}</tbody></table></div></section></div>`;
}

// ---------- Archiv ----------
const ARCH = [
  ['Netz', [['f', 'Frequenz', 'Hz'], ['load,gen', 'Netzlast und Erzeugung', 'MW'], ['res', 'Einspeisung aus Wind und PV', 'MW'], ['losses', 'Netzverluste', 'MW'], ['lost', 'Unversorgte Last', 'MW']]],
  ['Auslastung der Zweige', NET.branches.map(b => ['ld|' + b.id, branchName(b), '%'])],
  ['Spannung der Stationen', NET.buses.map(b => ['u|' + b.id, b.name, 'kV'])],
  ['Wirkleistung der Einheiten', NET.units.map(u => ['g|' + u.id, u.name, 'MW'])],
];
const archDef = key => { for (const [, list] of ARCH) for (const d of list) if (d[0] === key) return { keys: d[0], name: d[1], unit: d[2] }; return archDef('f'); };
const JKIND = { event: 'Ereignis', switch: 'Schaltung', audit: 'Zugriff' };

function loadArchive(force = false, more = false) {
  const a = ui.arch;
  if (!force && Date.now() - a.at < 10000) return;
  a.at = Date.now();
  if (!more) api(`api/archive/series?keys=${encodeURIComponent(archDef(a.key).keys)}&hours=${a.hours}`).then(j => { if (j.ok) { a.data = j; a.dataKey = a.key; renderAll(); } });
  const before = more && a.rows && a.rows.length ? a.rows[a.rows.length - 1].id : '';
  const n = more ? 0 : Math.max(100, a.rows ? a.rows.length : 0); // beim Auffrischen nur die erste Seite neu laden
  api(`api/archive/journal?kind=${a.kind}&q=${encodeURIComponent(a.q)}${before ? '&before=' + before : ''}`).then(j => {
    if (!j.ok) { a.rows = []; a.error = j.error; }
    else if (more) { a.rows = a.rows.concat(j.rows); a.more = j.rows.length === 100; }
    else { a.error = null; const old = (a.rows || []).filter(r => j.rows.length && r.id < j.rows[j.rows.length - 1].id); a.rows = n > 100 ? j.rows.concat(old) : j.rows; if (n <= 100) a.more = j.rows.length === 100; }
    renderAll();
  });
}

function tabArchive() {
  const a = ui.arch, def = archDef(a.key);
  loadArchive();
  const opts = ARCH.map(([g, list]) => `<optgroup label="${g}">${list.map(d => `<option value="${d[0]}" ${d[0] === a.key ? 'selected' : ''}>${esc(d[1])}</option>`).join('')}</optgroup>`).join('');
  const kinds = [['alle', 'Alle'], ['event', 'Ereignisse'], ['switch', 'Schaltungen']].concat(can('users') ? [['audit', 'Zugriffe']] : []);
  const rows = (a.rows || []).map(r => `<tr><td class="num">${new Date(r.wall).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })}<div class="muted">${fmtT(r.t)}</div></td>
    <td>${JKIND[r.kind]}${r.cat ? ' · ' + esc(r.cat) : ''}</td><td>${esc(r.who || '')}</td>
    <td>${esc(r.text)}${r.note ? `<div class="muted">${esc(r.note)}</div>` : ''}</td><td>${r.ok === 0 ? '<b class="crit">abgewiesen</b>' : ''}</td></tr>`).join('');
  return `<div class="logs archive">
    <section><h2>Messwertarchiv</h2>
      <div class="scroll" data-scroll="ar"><div class="inline"><select id="arch-key" aria-label="Messgröße">${opts}</select>
        <div class="filters">${[2, 6, 24, 72].map(h => `<button class="seg" data-act="arch-hours" data-v="${h}" aria-pressed="${a.hours === h}">${h} h</button>`).join('')}</div></div>
      <figure><figcaption>${esc(def.name)}, letzte ${a.hours} Stunden Prozesszeit</figcaption><div id="ch-arch" class="chart"></div></figure>
      <p class="note">Gespeichert wird alle 5 Prozessminuten. Bei schnellem Zeitraffer entspricht das wenigen Sekunden.</p></div></section>
    <section><h2>Journal</h2>
      <div class="inline"><div class="filters">${kinds.map(([k, n]) => `<button class="seg" data-act="arch-kind" data-v="${k}" aria-pressed="${a.kind === k}">${n}</button>`).join('')}</div>
        <input id="arch-q" type="search" placeholder="Suchtext, z. B. L08 oder ein Name" aria-label="Journal durchsuchen" maxlength="80"><button class="btn" data-act="arch-search">Suchen</button></div>
      <div class="scroll" data-scroll="jr">${a.error ? `<p class="empty">${esc(a.error)}</p>` : !a.rows ? '<p class="empty">Journal wird geladen …</p>' : !a.rows.length ? '<p class="empty">Keine Einträge gefunden.</p>'
    : `<table class="tbl"><thead><tr><th>Uhrzeit, Prozesszeit</th><th>Art</th><th>Bediener</th><th>Eintrag</th><th></th></tr></thead><tbody>${rows}</tbody></table>
      ${a.more ? '<p><button class="btn" data-act="arch-more">Ältere Einträge laden</button></p>' : ''}`}</div></section></div>`;
}

function drawArchive() {
  const host = $('ch-arch'), a = ui.arch, d = a.data;
  if (!host) return;
  if (!d || a.dataKey !== a.key) { if (!host.firstChild) host.innerHTML = '<p class="empty">Archivwerte werden geladen …</p>'; return; }
  const stamp = a.key + ':' + a.hours + ':' + d.t.length + ':' + (d.t[d.t.length - 1] || 0) + ':' + $('tab-body').clientWidth;
  if (host._stamp === stamp && host.firstChild) return;
  host._stamp = stamp;
  if (d.t.length < 2) { host.innerHTML = '<p class="empty">Für diesen Zeitraum liegen noch keine Archivwerte vor.</p>'; return; }
  const css = getComputedStyle(document.documentElement), def = archDef(a.key), keys = def.keys.split(',');
  const names = keys.length > 1 ? ['Netzlast', 'Erzeugung'] : [def.name];
  const day = t => `Tag ${Math.floor(t / 1440) + 1}, ${hhmm(t)}`;
  lineChart(host, {
    title: def.name, unit: def.unit, labels: d.t.map(hhmm), tips: d.t.map(day), xs: d.t, xFormat: hhmm,
    fit: def.unit !== '%' && a.key !== 'lost', decimals: def.unit === 'Hz' ? 3 : def.unit === 'kV' ? 1 : 0,
    threshold: def.unit === '%' ? { value: 100, label: 'Grenze 100 %' } : null, yMax: def.unit === '%' ? 110 : 0,
    series: keys.map((k, i) => ({ name: names[i], color: css.getPropertyValue(i ? '--s2' : '--s1').trim(), values: d.series[k].map(v => v ?? 0) })),
  });
}

// ---------- Benutzerverwaltung ----------
function loadUsers() { api('api/users').then(j => { if (j.ok) { ui.users = j; renderAll(); } }); }

function tabUsers() {
  if (!ui.users) { loadUsers(); return '<div class="pane-head"><h2>Benutzer</h2><p class="note">Benutzer werden geladen …</p></div>'; }
  const { users, roles } = ui.users;
  const when = t => t ? new Date(t).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : 'noch nie';
  const rows = users.map(u => `<tr><td class="mono">${esc(u.username)}</td><td>${esc(u.display)}</td><td>${esc(roles[u.role])}</td>
    <td>${u.active ? (scada.misc.online.includes(u.display) ? '<span class="chip okc">angemeldet</span>' : 'aktiv') : '<span class="chip p1">gesperrt</span>'}</td><td class="num">${when(u.last_login)}</td>
    <td><button class="btn small" data-act="user-edit" data-id="${esc(u.username)}">Bearbeiten</button></td></tr>`).join('');
  return `<div class="logs users">
    <section><h2>Benutzer</h2>
      <div class="scroll" data-scroll="us"><table class="tbl"><thead><tr><th>Benutzername</th><th>Anzeigename</th><th>Rolle</th><th>Zustand</th><th class="num">Letzte Anmeldung</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></section>
    <section><h2>Benutzer anlegen oder ändern</h2>
      <div class="scroll" data-scroll="uf"><div class="userform">
        <label>Benutzername<input id="us-name" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="32"></label>
        <label>Anzeigename (erscheint in den Protokollen)<input id="us-display" autocomplete="off" maxlength="60"></label>
        <label>Rolle<select id="us-role">${Object.entries(roles).map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}</select></label>
        <label>Kennwort (mindestens 10 Zeichen; beim Ändern leer lassen, um es zu behalten)<input id="us-pass" type="password" autocomplete="new-password"></label>
        <label class="check"><input type="checkbox" id="us-active" checked> Konto aktiv</label>
        <div><button class="btn primary" data-act="user-save">Speichern</button></div>
      </div>
      <p class="note">Beobachter sehen alles und bedienen nichts. Schaltingenieure schalten, quittieren und geben Sollwerte vor. Trainer spielen Störungen ein und stellen die Simulationsgeschwindigkeit. Administratoren dürfen alles und verwalten die Benutzer. Wer ein Kennwort vom Administrator erhält, sollte es nach der ersten Anmeldung ändern.</p></div></section></div>`;
}

function tabLogs() {
  const cats = ['alle', 'Alarm', 'Schaltung', 'Befehl', 'Quittierung', 'System'];
  const ev = scada.events.filter(e => ui.logFilter === 'alle' || e.cat === ui.logFilter).slice(0, 200);
  const sw = scada.switchLog.slice(0, 100);
  return `<div class="logs">
    <section><h2>Schaltprotokoll</h2>
      <div class="scroll" data-scroll="sw">${sw.length ? `<table class="tbl"><thead><tr><th>Zeit</th><th>Bediener</th><th>Handlung</th><th>Ergebnis</th></tr></thead><tbody>
      ${sw.map(e => `<tr><td class="num">${fmtT(e.t)}</td><td>${esc(e.who)}</td><td>${esc(e.text)}${e.note ? `<div class="muted">${esc(e.note)}</div>` : ''}</td><td>${e.ok ? 'ausgeführt' : '<b class="crit">abgewiesen</b>'}</td></tr>`).join('')}
      </tbody></table>` : '<p class="empty">Noch keine Schalthandlungen.</p>'}</div></section>
    <section><h2>Ereignisprotokoll</h2>
      <div class="filters">${cats.map(c => `<button class="seg" data-act="log-filter" data-v="${c}" aria-pressed="${ui.logFilter === c}">${c === 'alle' ? 'Alle' : c}</button>`).join('')}</div>
      <div class="scroll" data-scroll="ev"><table class="tbl"><thead><tr><th>Zeit</th><th>Art</th><th>Meldung</th></tr></thead><tbody>
      ${ev.map(e => `<tr><td class="num">${fmtT(e.t)}</td><td>${e.cat}</td><td>${esc(e.text)}</td></tr>`).join('')}
      </tbody></table></div></section></div>`;
}

function tabTrainer() {
  const lines = NET.branches.filter(b => b.kind === 'line').map(b => `<option value="${b.id}">${esc(branchName(b))}</option>`).join('');
  const units = NET.units.filter(u => u.type !== 'tie').map(u => `<option value="${u.id}">${esc(u.name)}</option>`).join('');
  return `<div class="pane-head"><h2>Trainer: Störungen einspielen</h2>
    <p class="note">Alle Prozessdaten stammen aus dem ${SERVER ? 'Stationssimulator' : 'eingebauten Simulator'}. Hier lassen sich Störungen auslösen, um Alarmierung, Schaltprüfung und Netzsicherheitsrechnung zu erproben.</p></div>
    <div class="scroll trainer" data-scroll="tr">
      <section><h3>Leitungsfehler</h3><p>Distanzschutz löst aus, beide Leistungsschalter öffnen.</p>
        <div class="inline"><select id="tr-line" aria-label="Leitung"><option value="">Zufällige Leitung</option>${lines}</select>
        <button class="btn" data-act="tr-line">Fehler auslösen</button></div></section>
      <section><h3>Kraftwerksausfall</h3><p>Die Einheit trennt sich vom Netz, die Frequenz bricht kurz ein.</p>
        <div class="inline"><select id="tr-unit" aria-label="Einheit">${units}</select>
        <button class="btn" data-act="tr-unit">Ausfall auslösen</button></div></section>
      <section><h3>Sammelschienenfehler</h3><p>Der Sammelschienenschutz löst alle Felder an dieser Schiene aus, einschließlich der Kupplung.</p>
        <div class="inline"><select id="tr-bus" aria-label="Station">${NET.buses.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}</select>
        <select id="tr-bar" aria-label="Sammelschiene"><option value="1">SS1</option><option value="2">SS2</option></select>
        <button class="btn" data-act="tr-bus">Fehler auslösen</button></div></section>
      <section><h3>Sturmfront</h3><p>Vier Stunden sehr hohe Windeinspeisung im Norden. Typischer Auslöser für Nord-Süd-Engpässe.</p>
        <button class="btn" data-act="tr-storm">Sturmfront starten</button></section>
      <section><h3>Zufällige Störungen</h3><p>Gelegentliche Leitungsfehler während die Simulation läuft.</p>
        <label class="check"><input type="checkbox" id="tr-random" data-act="tr-random" ${scada.process.randomFaults ? 'checked' : ''}> Zufällige Leitungsfehler zulassen</label></section>
    </div>`;
}

function renderTab() {
  const svgPane = $('pane-netz'), body = $('tab-body');
  svgPane.hidden = ui.tab !== 'netz';
  body.hidden = ui.tab === 'netz';
  document.querySelectorAll('[data-act="tab"]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.v === ui.tab)));
  if (ui.tab === 'netz') return;
  const html = ui.tab === 'sicherheit' ? tabSecurity() : ui.tab === 'station' ? tabStation() : ui.tab === 'prognose' ? tabForecast()
    : ui.tab === 'erzeugung' ? tabGeneration() : ui.tab === 'protokolle' ? tabLogs() : ui.tab === 'fernwirk' ? tabTelecontrol()
      : ui.tab === 'archiv' ? tabArchive() : ui.tab === 'benutzer' ? tabUsers() : tabTrainer();
  if (ui.tab === 'prognose') {
    // Diagramme nicht bei jedem Zyklus neu aufbauen
    const stamp = scada.lookahead[0].t + ':' + scada.lookahead.map(h => Math.round(h.n1Loading) + '/' + Math.round(h.maxLoading)).join(',');
    if (body._stamp !== stamp || body._tab !== 'prognose') { body._html = null; setHtml(body, html); body._stamp = stamp; ui.chartKey = ''; }
    drawCharts();
  } else {
    setHtml(body, html);
    if (ui.tab === 'archiv') drawArchive();
  }
  body._tab = ui.tab;
}

// ---------- Schaltdialog ----------
function renderDialog() {
  const sel = scada.selection, dlg = $('dialog');
  if (!sel) { dlg.hidden = true; dlg._html = null; return; }
  const c = sel.check, blocked = c.blocked.length > 0;
  const a = c.after;
  dlg.hidden = false;
  setHtml(dlg, `<div class="dlg" role="dialog" aria-modal="true" aria-labelledby="dlg-title">
    <p class="eyebrow">Schalthandlung, Schritt 2 von 2: prüfen und ausführen</p>
    <h2 id="dlg-title">${esc(describeAction(sel.action))}</h2>
    ${blocked ? `<div class="box crit"><b>Verriegelt</b><ul>${c.blocked.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
    ${c.warnings.length ? `<div class="box warn"><b>Warnung aus der Schaltprüfung</b><ul>${c.warnings.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
    ${!blocked && !c.warnings.length ? '<div class="box okb"><b>Schaltprüfung ohne Befund</b></div>' : ''}
    <table class="kv"><tr><th>Höchste Auslastung vorher</th><td>${fmt(a.before)} %</td></tr>
      <tr><th>Höchste Auslastung nachher</th><td><b class="${loadCls(a.maxLoading)}">${fmt(a.maxLoading)} %</b>${a.worstBranch ? ' auf ' + esc(branchName(branchById[a.worstBranch])) : ''}</td></tr></table>
    ${!blocked && c.warnings.length ? '<label class="check"><input type="checkbox" id="dlg-override"> Warnung gelesen, Schaltung trotzdem ausführen</label>' : ''}
    <div class="dlg-foot"><span class="muted">${sel.busy ? 'Warte auf Rückmeldung der Station' : `Anwahl läuft ab in ${Math.max(0, Math.ceil(sel.remaining))} s`}</span>
      <button class="btn" data-act="op-cancel" ${sel.busy ? 'disabled' : ''}>Abbrechen</button>
      <button class="btn primary" data-act="op-exec" ${blocked || sel.busy ? 'disabled' : ''}>${sel.busy ? 'Befehl läuft …' : 'Schaltung ausführen'}</button></div></div>`);
}

function renderAll(force = false) {
  renderHeader();
  diagram.update(scada.snap, ui.sel, scada.lockout);
  renderDialog();
  if (ui.pointerDown && !force) return; // Klicks nicht durch Neuaufbau verlieren
  renderTab();
  renderSide();
  renderAlarms();
}

// ---------- Bedienung ----------
function pick(sel) {
  if (sel && sel.type === 'cb') {
    const bay = sel.id + ':' + sel.end;
    ui.sel = { type: 'branch', id: sel.id };
    done(scada.select({ kind: 'sw', bay, dev: 'q0', close: !scada.snap.topo.bays[bay].q0 }));
  } else {
    ui.sel = sel ? { type: sel.type, id: sel.id } : null;
  }
  renderAll(true);
}

const diagram = new Diagram($('netzbild'), pick);

document.addEventListener('pointerdown', () => { ui.pointerDown = true; });
document.addEventListener('pointerup', () => { setTimeout(() => { ui.pointerDown = false; }, 0); });
document.addEventListener('pointercancel', () => { ui.pointerDown = false; });

document.addEventListener('click', e => {
  const t = e.target.closest('[data-act]');
  if (!t || t.disabled || t.type === 'checkbox') return;
  const d = t.dataset;
  switch (d.act) {
    case 'tab': ui.tab = d.v; break;
    case 'speed': done(scada.setSpeed(Number(d.v))); break;
    case 'pick': ui.sel = { type: d.type, id: d.id }; if (window.innerWidth > 900) { /* Auswahl bleibt im Reiter sichtbar */ } break;
    case 'pick-none': ui.sel = null; break;
    case 'pick-ref': {
      const id = d.id;
      if (busById[id]) ui.station = id;
      ui.sel = branchById[id] ? { type: 'branch', id } : busById[id] ? { type: 'bus', id } : unitById[id] ? { type: 'unit', id } : null;
      ui.tab = 'netz';
      break;
    }
    case 'sw': done(scada.select({ kind: 'sw', bay: d.bay, dev: d.dev, close: !scada.snap.topo.bays[d.bay][d.dev] })); break;
    case 'station': ui.station = d.id; ui.tab = 'station'; break;
    case 'seq-plan': done(scada.planSequence(d.kind, d.input ? $(d.input).value : d.id, d.n ? Number(d.n) : undefined)); break;
    case 'seq-step': {
      const ov = $('seq-override');
      scada.sequenceStep(!!(ov && ov.checked)).then(r => {
        const q = scada.sequence;
        if (!r.ok && !(q && q.halt && q.halt.type === 'warn')) toast('Schritt nicht ausgeführt: ' + r.error, 'crit');
        else if (q && q.done) toast('Schaltfolge abgeschlossen', 'ok');
        renderAll(true);
      });
      break;
    }
    case 'seq-auto': done(scada.sequenceAuto(d.v === '1')); break;
    case 'seq-close': done(scada.closeSequence()); break;
    case 'op-cancel': done(scada.cancel()); break;
    case 'op-exec': {
      const ov = $('dlg-override');
      const what = describeAction(scada.selection.action);
      scada.operate(!!(ov && ov.checked)).then(r => {
        if (r.ok) toast('Ausgeführt: ' + what, 'ok'); else toast(r.error, 'crit');
        renderAll(true);
      });
      break;
    }
    case 'ack': done(scada.ack(d.key)); break;
    case 'ack-all': done(scada.ackAll()); break;
    case 'unit-hand': {
      const v = parseFloat($(d.input).value);
      scada.setUnit(d.id, 'hand', v).then(r => {
        if (r.ok) toast(`Sollwert gesendet: ${unitById[d.id].name}, ${fmt(v)} MW`, 'ok'); else toast(r.error, 'crit');
        renderAll(true);
      });
      break;
    }
    case 'unit-auto':
      scada.setUnit(d.id, 'auto').then(r => {
        toast(r.ok ? `${unitById[d.id].name} läuft wieder im Fahrplanbetrieb` : r.error, r.ok ? 'ok' : 'crit');
        renderAll(true);
      });
      break;
    case 'fw-link': done(scada.process.setLink(d.id, d.v === '1'), `Fernwirkverbindung ${busById[d.id].name} wird ${d.v === '1' ? 'wiederhergestellt' : 'unterbrochen'}`, 'info'); break;
    case 'log-filter': ui.logFilter = d.v; break;
    case 'tr-line':
      Promise.resolve(scada.trainerLineFault($('tr-line').value || null)).then(id => {
        if (id && id.ok === false) toast(id.error, 'crit');
        else toast(id ? 'Leitungsfehler eingespielt: ' + (branchById[id] ? branchName(branchById[id]) : 'zufällige Leitung') : 'Diese Leitung ist bereits außer Betrieb.', id ? 'info' : 'crit');
        renderAll(true);
      });
      break;
    case 'tr-unit': {
      const id = $('tr-unit').value;
      Promise.resolve(scada.trainerUnitTrip(id)).then(r => {
        if (r && r.ok === false) toast(r.error, 'crit');
        else toast(r ? 'Ausfall eingespielt: ' + unitById[id].name : 'Diese Einheit ist bereits vom Netz.', 'info');
        renderAll(true);
      });
      break;
    }
    case 'tr-bus': {
      const st = $('tr-bus').value, n = Number($('tr-bar').value);
      Promise.resolve(scada.trainerBusFault(st, n)).then(r => {
        if (r && r.ok === false) toast(r.error, 'crit');
        else toast(r ? `Sammelschienenfehler eingespielt: ${busById[st].name} SS${n}` : 'An dieser Sammelschiene liegt kein eingeschaltetes Feld.', 'info');
        renderAll(true);
      });
      break;
    }
    case 'tr-storm': done(scada.trainerStorm(), 'Sturmfront gestartet. Die Vorschaurechnung berücksichtigt die Warnung.', 'info'); break;
    case 'logout': scada.logout(); break;
    case 'pw': passwordDialog($('modal'), () => toast('Kennwort geändert. Andere Sitzungen dieses Kontos wurden beendet.', 'ok')); break;
    case 'arch-hours': ui.arch.hours = Number(d.v); ui.arch.data = null; loadArchive(true); break;
    case 'arch-kind': ui.arch.kind = d.v; ui.arch.rows = null; loadArchive(true); break;
    case 'arch-search': ui.arch.q = $('arch-q').value.trim(); ui.arch.rows = null; loadArchive(true); break;
    case 'arch-more': loadArchive(true, true); break;
    case 'user-edit': {
      const u = ui.users.users.find(x => x.username === d.id);
      $('us-name').value = u.username; $('us-display').value = u.display; $('us-role').value = u.role; $('us-active').checked = !!u.active; $('us-pass').value = '';
      $('us-display').focus();
      return;
    }
    case 'user-save': {
      const body = { username: $('us-name').value, display: $('us-display').value, role: $('us-role').value, active: $('us-active').checked };
      if ($('us-pass').value) body.password = $('us-pass').value;
      api('api/users', body).then(r => {
        if (!r.ok) { toast(r.error, 'crit'); return; }
        toast(`Benutzer ${r.username} ${r.created ? 'angelegt' : 'geändert'}`, 'ok');
        for (const id of ['us-name', 'us-display', 'us-pass']) $(id).value = '';
        loadUsers();
      });
      return;
    }
    default: return;
  }
  renderAll(true);
});

document.addEventListener('change', e => {
  if (e.target.id === 'tr-random') scada.process.randomFaults = e.target.checked;
  if (e.target.id === 'arch-key') { ui.arch.key = e.target.value; ui.arch.data = null; loadArchive(true); renderAll(true); }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && scada.selection) done(scada.cancel());
  if (e.key === 'Enter' && e.target.id === 'arch-q') { ui.arch.q = e.target.value.trim(); ui.arch.rows = null; loadArchive(true); }
});
window.addEventListener('resize', () => { ui.chartKey = ''; if (ui.tab === 'prognose') drawCharts(); if (ui.tab === 'archiv') drawArchive(); });

// Reiter nach Betriebsart und Rolle
document.querySelector('[data-v="archiv"]').hidden = !SERVER;
document.querySelector('[data-v="benutzer"]').hidden = !(SERVER && can('users'));
document.querySelector('[data-v="trainer"]').hidden = !can('trainer');
document.querySelector('[data-act="ack-all"]').hidden = !can('operate');
if (SERVER) scada.onUpdate = () => renderAll();

renderAll(true);
setInterval(() => {
  scada.tick(1);
  if (ui.toast && --ui.toast.ttl <= 0) ui.toast = null;
  renderToast();
  renderAll();
}, 1000);

window.__scada = scada; // für Diagnose in der Browserkonsole
