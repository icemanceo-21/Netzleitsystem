// Schaltprüfung (Verriegelung) vor jeder Schalthandlung. Rechnet den Netzzustand nach der
// Schaltung voraus und liefert Sperren (Schaltung unzulässig) und Warnungen (nur mit
// ausdrücklicher Bestätigung zulässig).

import { cloneTopology, branchById, busById, unitById, branchName } from './network.js';
import { evaluate, maxLoading, islandCount, branchInService } from './gridcalc.js';

export const SYNC_MAX_ANGLE_DEG = 25;

// action: { kind: 'cb', branch, end: 'from'|'to', close } | { kind: 'unit', id, on }
// ctx:    { lockout: Set der gesperrten Betriebsmittel }
export function checkSwitching(net, topo, inputs, base, action, ctx = {}) {
  const blocked = [], warnings = [];
  const after = cloneTopology(topo);
  let fixedP = base.unitP;

  if (action.kind === 'cb') {
    const br = branchById[action.branch];
    const c = after.cb[br.id];
    if (c[action.end] === action.close) blocked.push('Schalter ist bereits in dieser Stellung.');
    if (action.close && ctx.lockout && ctx.lockout.has(br.id)) {
      blocked.push('Schutzauslösung ist noch nicht quittiert. Erst den Alarm quittieren, dann einschalten.');
    }
    c[action.end] = action.close;
    if (action.close && branchInService(after, br.id)) {
      const a = base.lf.buses[br.from], b = base.lf.buses[br.to];
      if (a.energized && b.energized) {
        if (a.island === b.island) {
          const deg = Math.abs(a.ang - b.ang) * 180 / Math.PI;
          if (deg > SYNC_MAX_ANGLE_DEG) {
            blocked.push(`Synchrocheck: Winkeldifferenz ${deg.toFixed(1)}° über dem Grenzwert von ${SYNC_MAX_ANGLE_DEG}°. Erst den Lastfluss entlasten.`);
          }
        } else {
          warnings.push('Die Schaltung koppelt zwei getrennte Teilnetze. Zuschaltung nur über das Parallelschaltgerät.');
        }
      }
    }
  } else if (action.kind === 'unit') {
    const st = after.unit[action.id];
    if (st.on === action.on) blocked.push('Schalter ist bereits in dieser Stellung.');
    if (action.on && ctx.lockout && ctx.lockout.has(action.id)) {
      blocked.push('Ausfall ist noch nicht quittiert. Erst den Alarm quittieren, dann zuschalten.');
    }
    st.on = action.on;
    fixedP = null; // Einsatz wird nach der Schaltung neu verteilt
  }

  const res = evaluate(net, after, inputs, { fixedP, init: base.lf.buses });
  const m = maxLoading(res);
  const mBase = maxLoading(base);
  if (!res.lf.converged) warnings.push('Der Lastfluss nach der Schaltung ist nicht lösbar (Spannungsstabilität gefährdet).');
  const lost = res.lostLoad - base.lostLoad;
  if (lost > 1) {
    const dead = net.buses.filter(b => base.lf.buses[b.id].energized && !res.lf.buses[b.id].energized).map(b => b.name);
    warnings.push(`Versorgungsunterbrechung: ${lost.toFixed(0)} MW Last würden unversorgt (${dead.join(', ')}).`);
  }
  if (islandCount(res) > islandCount(base)) warnings.push('Die Schaltung trennt das Netz in Teilnetze auf.');
  if (m.max > 100 && m.max > mBase.max + 0.5) {
    warnings.push(`Überlastung nach der Schaltung: ${branchName(branchById[m.id])} mit ${m.max.toFixed(0)} %.`);
  }
  if (action.kind === 'unit' && !action.on) {
    const u = unitById[action.id];
    const p = base.unitP[u.id] || 0;
    if (Math.abs(p) > 300) warnings.push(`${u.name} speist aktuell ${p.toFixed(0)} MW. Erst die Leistung absenken.`);
  }
  return {
    blocked, warnings,
    after: { maxLoading: m.max, worstBranch: m.id, lostLoad: res.lostLoad, before: mBase.max },
  };
}

export function describeAction(action) {
  if (action.kind === 'cb') {
    const br = branchById[action.branch];
    const station = busById[br[action.end]].name;
    return `${action.close ? 'EIN' : 'AUS'}: Leistungsschalter ${branchName(br)}, Feld ${station}`;
  }
  return `${action.on ? 'EIN' : 'AUS'}: Netzschalter ${unitById[action.id].name}`;
}
