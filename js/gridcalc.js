// Netzzustandsberechnung: Kraftwerkseinsatz (Merit-Order) plus Lastfluss für einen
// Schaltzustand und einen Satz Eingangsgrößen. Wird vom Prozesssimulator, von der
// Schaltprüfung, der Ausfallrechnung und der Vorschaurechnung gemeinsam genutzt.

import { solveLoadFlow } from './loadflow.js';
import { LOAD_PF_TAN } from './network.js';
import { resFactor, loadFactor } from './profiles.js';

// Eingangsgrößen zum Zeitpunkt tMin: Last je Knoten und Dargebot je EE-Einheit
export function inputsAt(net, tMin, { forecast = false, windBoost = 0, loadScale = 1 } = {}) {
  const lf = loadFactor(tMin, forecast) * loadScale;
  const load = {}, avail = {};
  for (const b of net.buses) load[b.id] = b.load * lf;
  for (const u of net.units) {
    if (u.type === 'wind') avail[u.id] = u.pMax * Math.min(1, resFactor(u, tMin, forecast) + windBoost);
    else if (u.type === 'pv') avail[u.id] = u.pMax * resFactor(u, tMin, forecast);
  }
  return { load, avail };
}

// Einsatz der Einheiten. EE speisen nach Dargebot (im Handbetrieb begrenzt durch den Sollwert),
// steuerbare Einheiten im Fahrplanbetrieb decken die Residuallast nach Einsatzreihenfolge.
// Der Rest fließt über die Kuppelstelle (Bilanzknoten) und ergibt sich aus dem Lastfluss.
export function dispatch(net, topo, inputs) {
  const p = {};
  let total = 0;
  for (const b of net.buses) total += inputs.load[b.id];
  let residual = total * 1.015; // Zuschlag für Netzverluste
  const auto = [];
  for (const u of net.units) {
    const st = topo.unit[u.id];
    if (u.type === 'tie') { p[u.id] = 0; continue; }
    if (!st.on) { p[u.id] = 0; continue; }
    if (u.type === 'wind' || u.type === 'pv') {
      const a = inputs.avail[u.id] || 0;
      p[u.id] = st.mode === 'hand' ? Math.min(a, Math.max(0, st.setpoint)) : a;
    } else if (st.mode === 'hand') {
      p[u.id] = Math.max(u.pMin, Math.min(u.pMax, st.setpoint));
    } else {
      p[u.id] = Math.max(0, u.pMin);
      auto.push(u);
    }
    residual -= p[u.id];
  }
  auto.sort((a, b) => a.merit - b.merit);
  if (residual > 0) {
    for (const u of auto) {
      const add = Math.min(u.pMax - p[u.id], residual);
      p[u.id] += add; residual -= add;
    }
  } else {
    // Überschuss: Pumpspeicher im Fahrplanbetrieb pumpt
    for (const u of auto) {
      if (u.type !== 'storage') continue;
      const take = Math.max(u.pMin - p[u.id], residual);
      p[u.id] += take; residual -= take;
    }
  }
  return p;
}

export function branchInService(topo, id) {
  const c = topo.cb[id];
  return c.from && c.to;
}

// Vollständige Netzzustandsberechnung. fixedP: Einsatz vorgeben (für Ausfallrechnung).
export function evaluate(net, topo, inputs, { fixedP = null, init = null } = {}) {
  const p = fixedP || dispatch(net, topo, inputs);
  const gen = {}, reg = {}, rank = {};
  for (const u of net.units) {
    const on = topo.unit[u.id].on;
    gen[u.bus] = (gen[u.bus] || 0) + (on ? p[u.id] : 0);
    if (on) {
      reg[u.bus] = true;
      rank[u.bus] = Math.max(rank[u.bus] || 0, u.slackRank || 0);
    }
  }
  const buses = net.buses.map(b => ({
    id: b.id,
    p: (gen[b.id] || 0) - inputs.load[b.id],
    q: -inputs.load[b.id] * LOAD_PF_TAN,
    vSet: b.vSet || 1.04,
    regulating: !!reg[b.id],
    slackRank: rank[b.id] || 0,
    bSh: (b.shuntMvar || 0) / net.sbase,
  }));
  const branches = net.branches.map(br => ({ ...br, inService: branchInService(topo, br.id) }));
  const lf = solveLoadFlow(buses, branches, net.sbase, { init });

  // Bilanzknoten: tatsächliche Einspeisung aus dem Lastfluss übernehmen
  const unitP = { ...p };
  for (const b of net.buses) {
    const r = lf.buses[b.id];
    if (!r.slack) continue;
    const here = net.units.filter(u => u.bus === b.id && topo.unit[u.id].on);
    const slackUnit = here.sort((a, c) => (c.slackRank || 0) - (a.slackRank || 0))[0];
    if (!slackUnit) continue;
    const others = here.filter(u => u !== slackUnit).reduce((s, u) => s + p[u.id], 0);
    unitP[slackUnit.id] = r.pInj + inputs.load[b.id] - others;
  }
  let lostLoad = 0, servedLoad = 0;
  for (const b of net.buses) {
    if (lf.buses[b.id].energized) servedLoad += inputs.load[b.id];
    else { lostLoad += inputs.load[b.id]; }
  }
  for (const u of net.units) if (!lf.buses[u.bus].energized) unitP[u.id] = 0;
  return { lf, unitP, lostLoad, servedLoad };
}

// Höchste Zweigauslastung eines Rechenergebnisses
export function maxLoading(res) {
  let max = 0, id = null;
  for (const k in res.lf.branches) {
    const l = res.lf.branches[k].loading;
    if (l > max) { max = l; id = k; }
  }
  return { max, id };
}

export function islandCount(res) {
  const s = new Set();
  for (const k in res.lf.buses) if (res.lf.buses[k].energized) s.add(res.lf.buses[k].island);
  return s.size;
}
