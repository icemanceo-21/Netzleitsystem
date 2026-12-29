// Vorschaurechnung: Last- und Einspeiseprognose der nächsten Stunden mit Lastfluss und
// Ausfallrechnung je Stunde im aktuellen Schaltzustand (Engpassprognose).

import { evaluate, maxLoading } from './gridcalc.js';
import { contingencyAnalysis } from './security.js';

export function lookAhead(net, topo, t0Min, inputsFor, hours = 24) {
  const out = [];
  const start = Math.ceil(t0Min / 60) * 60;
  for (let h = 0; h <= hours; h++) {
    const t = h === 0 ? t0Min : start + (h - 1) * 60 + (start === t0Min ? 60 : 0);
    const inputs = inputsFor(t, h > 0);
    const res = evaluate(net, topo, inputs);
    const m = maxLoading(res);
    const ca = contingencyAnalysis(net, topo, inputs, res, { units: false, bars: false });
    const branchOutages = ca.filter(c => c.kind !== 'unit');
    const w = branchOutages[0] || { maxLoading: 0, outage: null, worstBranch: null };
    let load = 0;
    for (const b of net.buses) load += inputs.load[b.id];
    const p = res.unitP;
    out.push({
      t, load,
      wind: p.G_NHF + p.G_WND,
      pv: p.G_SDK + p.G_HGL,
      thermal: p.G_WTL + p.G_KWL,
      storage: p.G_ALP,
      exchange: p.TIE,
      maxLoading: m.max, worstBranch: m.id,
      n1Loading: w.maxLoading, n1Outage: w.outage, n1Branch: w.worstBranch,
      n1LostLoad: Math.max(0, ...ca.map(c => c.lostLoad)),
    });
  }
  return out;
}
