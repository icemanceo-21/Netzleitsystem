// Schaltprüfung (Verriegelung) vor jeder Schalthandlung.
// 1. Feldverriegelung: feste Regeln aus den Gerätestellungen (Trenner nicht unter Last,
//    Sammelschienenwechsel nur mit Kupplung, kein Einschalten auf Erde).
// 2. Netzprüfung: rechnet den Zustand nach der Schaltung voraus und liefert Warnungen,
//    die der Bediener ausdrücklich bestätigen muss.

import { branchById, busById, unitById, bayById, baysOf, branchName, bayName } from './network.js';
import { evaluate, maxLoading, islandCount } from './gridcalc.js';
import { cloneTopology, couplerClosed, stationTied, bayLive, barNode, DEVICE } from './topology.js';

export const SYNC_MAX_ANGLE_DEG = 25;

function otherEnd(bay) {
  return bayById[bay.ref + ':' + (bay.end === 'from' ? 'to' : 'from')];
}

// Feldverriegelung: Liste der Sperrgründe (leer = Schaltung zulässig)
export function interlocks(topo, bay, dev, close) {
  const out = [];
  const s = topo.bays[bay.id];
  const coupled = couplerClosed(topo, bay.station);
  if (s[dev] === close) { out.push('Schaltgerät ist bereits in dieser Stellung.'); return out; }

  if (dev === 'q1' || dev === 'q2') {
    const other = dev === 'q1' ? 'q2' : 'q1';
    if (bay.kind === 'coupler') {
      if (s.q0) out.push('Trenner der Kupplung nur bei ausgeschaltetem Kuppelschalter Q0 schalten.');
    } else if (s[other]) {
      // zweiter Sammelschienentrenner: nur als Sammelschienenwechsel über die geschlossene Kupplung
      if (!coupled) out.push('Sammelschienenwechsel nur bei geschlossener Kupplung: sonst schaltet der Trenner den Ausgleichsstrom zwischen SS1 und SS2.');
    } else if (s.q0) {
      out.push('Trenner darf nicht unter Last geschaltet werden. Erst den Leistungsschalter Q0 ausschalten oder den zweiten Sammelschienentrenner einlegen.');
    }
  } else if (dev === 'q9') {
    if (s.q0) out.push('Abgangstrenner darf nicht unter Last geschaltet werden. Erst den Leistungsschalter Q0 ausschalten.');
    if (close && s.q8) out.push('Abgang ist geerdet. Erst den Erdungstrenner Q8 öffnen.');
  } else if (dev === 'q8') {
    if (close) {
      if (s.q9) out.push('Erden nur bei geöffnetem Abgangstrenner Q9.');
      const o = otherEnd(bay), os = topo.bays[o.id];
      if (os.q9 && os.q0 && (os.q1 || os.q2)) out.push(`Leitung steht von der Gegenstation ${busById[o.station].name} unter Spannung. Erst dort freischalten.`);
    }
  } else if (dev === 'q0') {
    if (bay.kind === 'coupler' && !close) {
      const both = baysOf[bay.station].find(b => b.kind !== 'coupler' && topo.bays[b.id].q1 && topo.bays[b.id].q2);
      if (both) out.push(`Kupplung nicht öffnen, solange ein Feld auf beiden Sammelschienen liegt (${bayName(both)}).`);
    }
    if (bay.kind === 'line' && close && s.q9 && !s.q8) {
      const o = otherEnd(bay), os = topo.bays[o.id];
      if (os.q8) out.push(`Leitung ist in der Gegenstation ${busById[o.station].name} geerdet.`);
    }
  }
  return out;
}

// action: { kind: 'sw', bay, dev, close }
// ctx:    { lockout: Set gesperrter Betriebsmittel ('L08', 'G_KWL', 'BB:KWL.1') }
export function checkSwitching(net, topo, inputs, base, action, ctx = {}) {
  const bay = bayById[action.bay];
  const s = topo.bays[bay.id];
  const lock = ctx.lockout || new Set();
  const blocked = interlocks(topo, bay, action.dev, action.close);
  const warnings = [];

  if (action.close) {
    // Sperren nach Schutzauslösung
    if (action.dev === 'q0' && (bay.kind === 'line' || bay.kind === 'trafo') && lock.has(bay.ref)) {
      blocked.push('Schutzauslösung ist noch nicht quittiert. Erst den Alarm quittieren, dann einschalten.');
    }
    if (action.dev === 'q0' && bay.kind === 'unit' && lock.has(bay.ref)) {
      blocked.push('Ausfall ist noch nicht quittiert. Erst den Alarm quittieren, dann zuschalten.');
    }
    for (const n of [1, 2]) {
      if (!lock.has(`BB:${bay.station}.${n}`)) continue;
      const connects = action.dev === 'q' + n || (action.dev === 'q0' && s['q' + n]);
      if (connects) blocked.push(`Sammelschiene SS${n} ist nach Schutzauslösung gesperrt. Erst den Alarm quittieren oder das Feld auf die andere Sammelschiene legen.`);
    }
  }

  const after = cloneTopology(topo);
  after.bays[bay.id][action.dev] = action.close;

  // Synchrocheck beim Einschalten eines Leistungsschalters
  if (action.dev === 'q0' && action.close && !blocked.length) {
    let a = null, b = null;
    const tied = stationTied(topo, bay.station);
    if (bay.kind === 'coupler') {
      if (!tied && s.q1 && s.q2) { a = base.lf.buses[bay.station + '.1']; b = base.lf.buses[bay.station + '.2']; }
    } else if ((bay.kind === 'line' || bay.kind === 'trafo') && bayLive(after, bay.id)) {
      const o = otherEnd(bay);
      if (bayLive(topo, o.id)) {
        a = base.lf.buses[barNode(bay.station, s.q1 ? 1 : 2, tied)];
        b = base.lf.buses[base.nodeOf[o.id]];
      }
    }
    if (a && b && a.energized && b.energized) {
      if (a.island === b.island) {
        const deg = Math.abs(a.ang - b.ang) * 180 / Math.PI;
        if (deg > SYNC_MAX_ANGLE_DEG) blocked.push(`Synchrocheck: Winkeldifferenz ${deg.toFixed(1)}° über dem Grenzwert von ${SYNC_MAX_ANGLE_DEG}°. Erst den Lastfluss entlasten.`);
      } else {
        warnings.push('Die Schaltung koppelt zwei getrennte Teilnetze. Zuschaltung nur über das Parallelschaltgerät.');
      }
    }
  }

  // Netzprüfung: Zustand nach der Schaltung vorausrechnen
  const unitSwitch = bay.kind === 'unit';
  const res = evaluate(net, after, inputs, { fixedP: unitSwitch ? null : base.unitP, init: base.lf.buses });
  const m = maxLoading(res), mBase = maxLoading(base);
  if (!res.lf.converged) warnings.push('Der Lastfluss nach der Schaltung ist nicht lösbar (Spannungsstabilität gefährdet).');
  const lost = res.lostLoad - base.lostLoad;
  if (lost > 1) {
    const where = net.buses.filter(x => res.served[x.id] < base.served[x.id] - 0.5).map(x => x.name);
    warnings.push(`Versorgungsunterbrechung: ${lost.toFixed(0)} MW Last würden unversorgt (${where.join(', ')}).`);
  }
  if (islandCount(res) > islandCount(base)) warnings.push('Die Schaltung trennt das Netz in Teilnetze auf.');
  if (m.max > 100 && m.max > mBase.max + 0.5) {
    warnings.push(`Überlastung nach der Schaltung: ${branchName(branchById[m.id])} mit ${m.max.toFixed(0)} %.`);
  }
  if (unitSwitch && action.dev === 'q0' && !action.close) {
    const u = unitById[bay.ref], p = base.unitP[u.id] || 0;
    if (Math.abs(p) > 300) warnings.push(`${u.name} speist aktuell ${p.toFixed(0)} MW. Erst die Leistung absenken.`);
  }
  return {
    blocked, warnings,
    after: { maxLoading: m.max, worstBranch: m.id, lostLoad: res.lostLoad, before: mBase.max },
  };
}

export function describeAction(action) {
  const bay = bayById[action.bay];
  return `${action.close ? 'EIN' : 'AUS'}: ${DEVICE[action.dev]}, ${bayName(bay)}, Station ${busById[bay.station].name}`;
}
