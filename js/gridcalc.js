// Netzzustandsberechnung: Kraftwerkseinsatz (Merit-Order) plus Lastfluss für einen
// Schaltzustand und einen Satz Eingangsgrößen. Wird vom Prozesssimulator, von der
// Schaltprüfung, der Ausfallrechnung und der Vorschaurechnung gemeinsam genutzt.

import { solveLoadFlow } from './loadflow.js';
import { LOAD_PF_TAN } from './network.js';
import { resFactor, loadFactor } from './profiles.js';
import { stationTied, bayNode, barNode, branchInService, unitOn } from './topology.js';

export { branchInService };

// Eingangsgrößen zum Zeitpunkt tMin: Last je Station und Dargebot je EE-Einheit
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
    if (u.type === 'tie' || !unitOn(topo, u.id)) { p[u.id] = 0; continue; }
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

// Vollständige Netzzustandsberechnung. fixedP: Einsatz vorgeben (für Ausfallrechnung).
export function evaluate(net, topo, inputs, { fixedP = null, init = null } = {}) {
  const p = fixedP || dispatch(net, topo, inputs);

  // Topologieerkennung: elektrische Knoten je Station (eine oder zwei Sammelschienen)
  const tied = {}, nodes = new Map();
  for (const b of net.buses) {
    tied[b.id] = stationTied(topo, b.id);
    for (const id of tied[b.id] ? [b.id] : [b.id + '.1', b.id + '.2']) {
      nodes.set(id, { id, p: 0, q: 0, vSet: b.vSet || 1.04, regulating: false, slackRank: 0, bSh: 0 });
    }
    if (b.shuntMvar) nodes.get(barNode(b.id, 1, tied[b.id])).bSh = b.shuntMvar / net.sbase;
  }
  const nodeOf = {};
  const unitsAt = {};
  let lostLoad = 0;
  for (const bay of net.bays) {
    const n = nodeOf[bay.id] = bayNode(topo, bay, tied[bay.station]);
    if (bay.kind === 'unit' && n) {
      const u = net.units.find(x => x.id === bay.ref), nd = nodes.get(n);
      nd.p += p[u.id]; nd.regulating = true;
      nd.slackRank = Math.max(nd.slackRank, u.slackRank || 0);
      (unitsAt[n] = unitsAt[n] || []).push(u);
    } else if (bay.kind === 'load') {
      const mw = inputs.load[bay.station] * bay.share;
      if (n) { const nd = nodes.get(n); nd.p -= mw; nd.q -= mw * LOAD_PF_TAN; }
    }
  }
  const branches = net.branches.map(br => {
    const f = nodeOf[br.id + ':from'], t = nodeOf[br.id + ':to'];
    const on = !!f && !!t;
    return { ...br, from: on ? f : barNode(br.from, 1, tied[br.from]), to: on ? t : barNode(br.to, 1, tied[br.to]), inService: on };
  });
  const lf = solveLoadFlow([...nodes.values()], branches, net.sbase, { init });

  // Bilanzknoten: tatsächliche Einspeisung aus dem Lastfluss übernehmen
  const unitP = { ...p };
  for (const [id, nd] of nodes) {
    const r = lf.buses[id];
    if (!r.slack || !unitsAt[id]) continue;
    const here = unitsAt[id].slice().sort((a, c) => (c.slackRank || 0) - (a.slackRank || 0));
    const slackUnit = here[0];
    const others = here.slice(1).reduce((s, u) => s + p[u.id], 0);
    unitP[slackUnit.id] = r.pInj - (nd.p - here.reduce((s, u) => s + p[u.id], 0)) - others;
  }
  for (const u of net.units) {
    const n = nodeOf['U:' + u.id];
    if (!n || !lf.buses[n].energized) unitP[u.id] = 0;
  }

  // Sicht je Station: Zustand beider Sammelschienen, versorgte Last
  const st = {}, served = {};
  let servedLoad = 0;
  for (const b of net.buses) {
    const b1 = lf.buses[barNode(b.id, 1, tied[b.id])], b2 = lf.buses[barNode(b.id, 2, tied[b.id])];
    st[b.id] = { tied: tied[b.id], bars: { 1: b1, 2: b2 }, main: b1.energized || !b2.energized ? b1 : b2, energized: b1.energized || b2.energized };
    served[b.id] = 0;
  }
  for (const bay of net.bays) {
    if (bay.kind !== 'load') continue;
    const mw = inputs.load[bay.station] * bay.share, n = nodeOf[bay.id];
    if (n && lf.buses[n].energized) { served[bay.station] += mw; servedLoad += mw; } else lostLoad += mw;
  }
  return { lf, unitP, lostLoad, servedLoad, st, served, nodeOf };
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
