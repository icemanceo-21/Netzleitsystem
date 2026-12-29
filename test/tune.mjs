// Hilfsskript: Auslastungen über einen Tag ausgeben (zum Abstimmen des Netzmodells)
import { NET, initialTopology } from '../js/network.js';
import { inputsAt, evaluate, maxLoading } from '../js/gridcalc.js';
import { contingencyAnalysis } from '../js/security.js';

const topo = initialTopology();
for (let h = 0; h < 48; h += 2) {
  const inp = inputsAt(NET, h * 60);
  const r = evaluate(NET, topo, inp);
  const m = maxLoading(r);
  const vs = Object.values(r.lf.buses).map(b => b.v);
  const ca = contingencyAnalysis(NET, topo, inp, r);
  const w = ca[0];
  const u = r.unitP;
  console.log(String(h).padStart(2), r.lf.converged ? 'ok' : 'NC',
    'max', m.max.toFixed(0) + '%', m.id, 'V', Math.min(...vs).toFixed(3), Math.max(...vs).toFixed(3),
    'n-1', w.maxLoading.toFixed(0) + '%', w.outage + '>' + w.worstBranch,
    'wind', (u.G_NHF + u.G_WND).toFixed(0), 'pv', (u.G_SDK + u.G_HGL).toFixed(0),
    'th', (u.G_WTL + u.G_KWL).toFixed(0), 'psw', u.G_ALP.toFixed(0), 'tie', u.TIE.toFixed(0), 'loss', r.lf.losses.toFixed(0));
}
