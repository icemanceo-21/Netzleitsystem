// Netzsicherheitsrechnung: (n-1)-Ausfallvariantenrechnung für alle Zweige und Erzeugungseinheiten.
// Der Kraftwerkseinsatz bleibt beim Zweigausfall unverändert; der Bilanzknoten gleicht aus.

import { cloneTopology, branchName } from './network.js';
import { evaluate, maxLoading, branchInService, islandCount } from './gridcalc.js';

export function contingencyAnalysis(net, topo, inputs, base) {
  const out = [];
  const init = base.lf.buses;
  const baseIslands = islandCount(base);
  for (const br of net.branches) {
    if (!branchInService(topo, br.id)) continue;
    const t = cloneTopology(topo);
    t.cb[br.id].from = false; t.cb[br.id].to = false;
    const r = evaluate(net, t, inputs, { fixedP: base.unitP, init });
    const m = maxLoading(r);
    out.push({
      outage: br.id, kind: br.kind, name: branchName(br),
      maxLoading: m.max, worstBranch: m.id,
      lostLoad: r.lostLoad - base.lostLoad,
      split: islandCount(r) > baseIslands,
      converged: r.lf.converged,
      minV: minVoltage(r),
    });
  }
  for (const u of net.units) {
    if (u.type === 'tie' || !topo.unit[u.id].on || Math.abs(base.unitP[u.id]) < 50) continue;
    const t = cloneTopology(topo);
    t.unit[u.id].on = false;
    const r = evaluate(net, t, inputs, { fixedP: { ...base.unitP, [u.id]: 0 }, init });
    const m = maxLoading(r);
    out.push({
      outage: u.id, kind: 'unit', name: u.name,
      maxLoading: m.max, worstBranch: m.id,
      lostLoad: r.lostLoad - base.lostLoad, split: false,
      converged: r.lf.converged, minV: minVoltage(r),
    });
  }
  out.sort((a, b) => severity(b) - severity(a));
  return out;
}

function minVoltage(r) {
  let min = 9;
  for (const k in r.lf.buses) { const b = r.lf.buses[k]; if (b.energized && b.v < min) min = b.v; }
  return min;
}

export function severity(c) {
  return c.maxLoading + (c.lostLoad > 1 ? 1000 : 0) + (c.converged ? 0 : 500);
}

export function isViolation(c) {
  return c.maxLoading > 100 || c.lostLoad > 1 || !c.converged;
}
