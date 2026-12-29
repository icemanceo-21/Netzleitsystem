// AC-Lastflussrechnung (Newton-Raphson, Polarkoordinaten) mit Inselerkennung.
// Eingabe in MW/Mvar und per unit auf Sbase, Ausgabe je Knoten und Zweig.
//
// buses:    [{ id, p, q, vSet, regulating, slackRank, bSh }]
//           p, q = Nettoeinspeisung (Erzeugung minus Last) in MW/Mvar
//           regulating = spannungsgeregelter Knoten (PV), slackRank > 0 = darf Bilanzknoten sein
// branches: [{ id, from, to, r, x, b, rate, inService }]

function solveLinear(A, b) {
  const n = b.length;
  for (let c = 0; c < n; c++) {
    let p = c, max = Math.abs(A[c][c]);
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > max) { max = Math.abs(A[r][c]); p = r; }
    if (max < 1e-12) return null;
    if (p !== c) { [A[p], A[c]] = [A[c], A[p]]; [b[p], b[c]] = [b[c], b[p]]; }
    for (let r = c + 1; r < n; r++) {
      const f = A[r][c] / A[c][c];
      if (f === 0) continue;
      for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  const x = new Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let k = r + 1; k < n; k++) s -= A[r][k] * x[k];
    x[r] = s / A[r][r];
  }
  return x;
}

export function findIslands(buses, branches) {
  const idx = new Map(buses.map((b, i) => [b.id, i]));
  const parent = buses.map((_, i) => i);
  const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  for (const br of branches) {
    if (!br.inService) continue;
    const a = find(idx.get(br.from)), b = find(idx.get(br.to));
    if (a !== b) parent[a] = b;
  }
  return buses.map((_, i) => find(i));
}

export function solveLoadFlow(buses, branches, sbase = 100, opts = {}) {
  const n = buses.length;
  const idx = new Map(buses.map((b, i) => [b.id, i]));
  const island = findIslands(buses, branches);

  // Bilanzknoten je Insel bestimmen; Inseln ohne Bilanzknoten sind spannungslos
  const slackOf = new Map();
  for (let i = 0; i < n; i++) {
    const r = buses[i].slackRank || 0;
    if (r <= 0) continue;
    const cur = slackOf.get(island[i]);
    if (cur === undefined || r > (buses[cur].slackRank || 0)) slackOf.set(island[i], i);
  }
  const live = buses.map((_, i) => slackOf.has(island[i]));
  const isSlack = buses.map((_, i) => slackOf.get(island[i]) === i);
  const isPV = buses.map((b, i) => live[i] && !isSlack[i] && !!b.regulating);

  const G = Array.from({ length: n }, () => new Float64Array(n));
  const B = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) B[i][i] += buses[i].bSh || 0;
  const act = branches.filter(br => br.inService && live[idx.get(br.from)]);
  for (const br of act) {
    const f = idx.get(br.from), t = idx.get(br.to);
    const d = br.r * br.r + br.x * br.x, g = br.r / d, b = -br.x / d;
    G[f][f] += g; G[t][t] += g; G[f][t] -= g; G[t][f] -= g;
    B[f][f] += b + br.b / 2; B[t][t] += b + br.b / 2; B[f][t] -= b; B[t][f] -= b;
  }

  const V = new Float64Array(n), th = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    if (!live[i]) continue;
    const init = opts.init && opts.init[buses[i].id];
    V[i] = (isSlack[i] || isPV[i]) ? (buses[i].vSet || 1) : (init && init.v > 0.5 ? init.v : 1);
    th[i] = init && init.v > 0.5 ? init.ang : 0;
  }
  // Winkelbezug: Bilanzknoten auf 0
  for (let i = 0; i < n; i++) if (isSlack[i]) th[i] = 0;

  const pIdx = [], qIdx = [];
  for (let i = 0; i < n; i++) {
    if (!live[i] || isSlack[i]) continue;
    pIdx.push(i);
    if (!isPV[i]) qIdx.push(i);
  }
  const P = new Float64Array(n), Q = new Float64Array(n);
  const calcPQ = () => {
    for (let i = 0; i < n; i++) {
      if (!live[i]) { P[i] = 0; Q[i] = 0; continue; }
      let p = 0, q = 0;
      for (let j = 0; j < n; j++) {
        if (G[i][j] === 0 && B[i][j] === 0) continue;
        const a = th[i] - th[j], c = Math.cos(a), s = Math.sin(a);
        p += V[j] * (G[i][j] * c + B[i][j] * s);
        q += V[j] * (G[i][j] * s - B[i][j] * c);
      }
      P[i] = V[i] * p; Q[i] = V[i] * q;
    }
  };

  let converged = false;
  const np = pIdx.length, nq = qIdx.length, m = np + nq;
  for (let it = 0; it < 25; it++) {
    calcPQ();
    const mis = new Array(m);
    let maxMis = 0;
    for (let a = 0; a < np; a++) { const i = pIdx[a]; mis[a] = buses[i].p / sbase - P[i]; maxMis = Math.max(maxMis, Math.abs(mis[a])); }
    for (let a = 0; a < nq; a++) { const i = qIdx[a]; mis[np + a] = buses[i].q / sbase - Q[i]; maxMis = Math.max(maxMis, Math.abs(mis[np + a])); }
    if (maxMis < 1e-6) { converged = true; break; }
    if (!isFinite(maxMis)) break;
    const J = Array.from({ length: m }, () => new Array(m).fill(0));
    for (let a = 0; a < np; a++) {
      const i = pIdx[a];
      for (let c = 0; c < np; c++) {
        const j = pIdx[c];
        if (i === j) J[a][c] = -Q[i] - B[i][i] * V[i] * V[i];
        else { const d = th[i] - th[j]; J[a][c] = V[i] * V[j] * (G[i][j] * Math.sin(d) - B[i][j] * Math.cos(d)); }
      }
      for (let c = 0; c < nq; c++) {
        const j = qIdx[c];
        if (i === j) J[a][np + c] = P[i] / V[i] + G[i][i] * V[i];
        else { const d = th[i] - th[j]; J[a][np + c] = V[i] * (G[i][j] * Math.cos(d) + B[i][j] * Math.sin(d)); }
      }
    }
    for (let a = 0; a < nq; a++) {
      const i = qIdx[a];
      for (let c = 0; c < np; c++) {
        const j = pIdx[c];
        if (i === j) J[np + a][c] = P[i] - G[i][i] * V[i] * V[i];
        else { const d = th[i] - th[j]; J[np + a][c] = -V[i] * V[j] * (G[i][j] * Math.cos(d) + B[i][j] * Math.sin(d)); }
      }
      for (let c = 0; c < nq; c++) {
        const j = qIdx[c];
        if (i === j) J[np + a][np + c] = Q[i] / V[i] - B[i][i] * V[i];
        else { const d = th[i] - th[j]; J[np + a][np + c] = V[i] * (G[i][j] * Math.sin(d) - B[i][j] * Math.cos(d)); }
      }
    }
    const dx = solveLinear(J, mis);
    if (!dx) break;
    for (let a = 0; a < np; a++) th[pIdx[a]] += Math.max(-0.6, Math.min(0.6, dx[a]));
    for (let a = 0; a < nq; a++) {
      const i = qIdx[a];
      V[i] += Math.max(-0.2, Math.min(0.2, dx[np + a]));
      if (V[i] < 0.2) V[i] = 0.2;
    }
  }

  if (!converged) {
    // Rückfall: lineare Wirkleistungsrechnung (DC), damit die Anzeige plausibel bleibt
    for (let i = 0; i < n; i++) { if (live[i]) { V[i] = buses[i].vSet || 1; th[i] = 0; } }
    const A = pIdx.map(i => pIdx.map(j => -B[i][j] + (i === j ? (buses[i].bSh || 0) : 0)));
    const rhs = pIdx.map(i => buses[i].p / sbase);
    const sol = solveLinear(A, rhs);
    if (sol) pIdx.forEach((i, a) => { th[i] = sol[a]; });
    calcPQ();
  }

  const busRes = {};
  for (let i = 0; i < n; i++) {
    busRes[buses[i].id] = {
      v: live[i] ? V[i] : 0, ang: th[i], energized: live[i], island: island[i], slack: isSlack[i],
      // berechnete Nettoeinspeisung in MW/Mvar (für Bilanz- und PV-Knoten relevant)
      pInj: P[i] * sbase, qInj: Q[i] * sbase,
    };
  }
  const brRes = {};
  let losses = 0;
  for (const br of branches) {
    const f = idx.get(br.from), t = idx.get(br.to);
    if (!br.inService || !live[f]) {
      brRes[br.id] = { inService: !!br.inService && live[f], pFrom: 0, qFrom: 0, pTo: 0, qTo: 0, s: 0, loading: 0 };
      continue;
    }
    const d = br.r * br.r + br.x * br.x, g = br.r / d, b = -br.x / d;
    const flow = (i, j) => {
      const a = th[i] - th[j], c = Math.cos(a), s = Math.sin(a);
      const p = V[i] * V[i] * g - V[i] * V[j] * (g * c + b * s);
      const q = -V[i] * V[i] * (b + br.b / 2) - V[i] * V[j] * (g * s - b * c);
      return [p * sbase, q * sbase];
    };
    const [pf, qf] = flow(f, t), [pt, qt] = flow(t, f);
    const s = Math.max(Math.hypot(pf, qf), Math.hypot(pt, qt));
    losses += pf + pt;
    brRes[br.id] = { inService: true, pFrom: pf, qFrom: qf, pTo: pt, qTo: qt, s, loading: 100 * s / br.rate };
  }
  return { converged, buses: busRes, branches: brRes, losses };
}
