// Netzsicherheitsrechnung: (n-1)-Ausfallvariantenrechnung für Zweige, Erzeugungseinheiten
// und Sammelschienen. Der Kraftwerkseinsatz bleibt beim Ausfall unverändert; der
// Bilanzknoten gleicht aus.

import { branchName, busById } from './network.js';
import { evaluate, maxLoading, islandCount } from './gridcalc.js';
import { cloneTopology, branchInService, unitOn, openBranch, tripBusbar, barInUse } from './topology.js';

export function contingencyAnalysis(net, topo, inputs, base, { units = true, bars = true } = {}) {
  const out = [];
  const init = base.lf.buses;
  const baseIslands = islandCount(base);
  const run = (t, fixedP, info) => {
    const r = evaluate(net, t, inputs, { fixedP, init });
    const m = maxLoading(r);
    let minV = 9;
    for (const k in r.lf.buses) { const b = r.lf.buses[k]; if (b.energized && b.v < minV) minV = b.v; }
    out.push({
      ...info, maxLoading: m.max, worstBranch: m.id,
      lostLoad: r.lostLoad - base.lostLoad,
      split: islandCount(r) > baseIslands,
      converged: r.lf.converged, minV,
    });
  };
  for (const br of net.branches) {
    if (!branchInService(topo, br.id)) continue;
    const t = cloneTopology(topo);
    openBranch(t, br.id);
    run(t, base.unitP, { outage: br.id, kind: br.kind, name: branchName(br) });
  }
  if (units) for (const u of net.units) {
    if (u.type === 'tie' || !unitOn(topo, u.id) || Math.abs(base.unitP[u.id]) < 50) continue;
    const t = cloneTopology(topo);
    t.bays['U:' + u.id].q0 = false;
    run(t, { ...base.unitP, [u.id]: 0 }, { outage: u.id, kind: 'unit', name: u.name });
  }
  if (bars) for (const b of net.buses) for (const n of [1, 2]) {
    if (!barInUse(topo, b.id, n)) continue;
    const t = cloneTopology(topo);
    if (!tripBusbar(t, b.id, n).length) continue;
    const fixedP = { ...base.unitP };
    for (const u of net.units) if (u.bus === b.id && u.type !== 'tie' && !unitOn(t, u.id)) fixedP[u.id] = 0;
    run(t, fixedP, { outage: `${b.id}.${n}`, kind: 'bar', name: `Sammelschiene ${busById[b.id].name} SS${n}` });
  }
  out.sort((a, b) => sortKey(b) - sortKey(a));
  return out;
}

export function severity(c) {
  return c.maxLoading + (c.lostLoad > 1 ? 1000 + c.lostLoad : 0) + (c.converged ? 0 : 500);
}

// Verletzung des (n-1)-Kriteriums. Sammelschienenfehler zählen als außergewöhnliche
// Ausfälle: sie werden gerechnet und angezeigt, aber nicht als (n-1)-Verletzung gewertet.
export function isViolation(c) {
  if (c.kind === 'bar') return false;
  return c.maxLoading > 100 || c.lostLoad > 1 || !c.converged;
}

export function sortKey(c) {
  return (isViolation(c) ? 1e6 : 0) + (c.kind === 'bar' ? -1e5 : 0) + severity(c);
}
