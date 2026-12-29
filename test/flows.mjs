import { NET, initialTopology } from '../js/network.js';
import { inputsAt, evaluate } from '../js/gridcalc.js';
import { contingencyAnalysis } from '../js/security.js';
const topo = initialTopology();
for (const h of process.argv.slice(2).map(Number)) {
  const inp = inputsAt(NET, h * 60); const r = evaluate(NET, topo, inp);
  console.log('h', h, Object.entries(r.lf.branches).map(([k, v]) => k + ':' + v.pFrom.toFixed(0) + '/' + v.loading.toFixed(0) + '%').join(' '));
  console.log('  n-1', contingencyAnalysis(NET, topo, inp, r).slice(0, 5).map(c => c.outage + '>' + c.worstBranch + ' ' + c.maxLoading.toFixed(0)).join(', '));
}
