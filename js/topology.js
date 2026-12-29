// Schaltzustand und Topologieerkennung auf Geräteebene (Knoten-Schalter-Modell).
// Aus den Stellungen von Trennern und Leistungsschaltern ergibt sich, welche Betriebsmittel
// an welcher Sammelschiene liegen und ob die Sammelschienen einer Station gekuppelt sind.

import { BAYS, BUSES, UNITS, bayById, baysOf } from './network.js';

export const DEVICE = {
  q0: 'Leistungsschalter Q0',
  q1: 'Sammelschienentrenner Q1 (SS1)',
  q2: 'Sammelschienentrenner Q2 (SS2)',
  q9: 'Abgangstrenner Q9',
  q8: 'Erdungstrenner Q8',
};

export function devicesOf(bay) {
  return bay.kind === 'line' ? ['q1', 'q2', 'q0', 'q9', 'q8'] : ['q1', 'q2', 'q0'];
}

// Ausgangsschaltzustand: Felder abwechselnd auf SS1 und SS2, Kupplungen geschlossen
export function initialTopology() {
  const bays = {}, unit = {};
  for (const b of BAYS) {
    if (b.kind === 'coupler') bays[b.id] = { q0: true, q1: true, q2: true };
    else {
      bays[b.id] = { q0: true, q1: b.bar === 1, q2: b.bar === 2 };
      if (b.kind === 'line') { bays[b.id].q9 = true; bays[b.id].q8 = false; }
    }
  }
  for (const u of UNITS) unit[u.id] = { mode: 'auto', setpoint: 0 };
  return { bays, unit };
}

export function cloneTopology(t) {
  const bays = {}, unit = {};
  for (const k in t.bays) bays[k] = { ...t.bays[k] };
  for (const k in t.unit) unit[k] = { ...t.unit[k] };
  return { bays, unit };
}

// Feld ist durchgeschaltet: Q0 ein, mindestens ein Sammelschienentrenner ein, Abgang ein, nicht geerdet
export function bayLive(topo, bayId) {
  const s = topo.bays[bayId];
  return s.q0 && (s.q1 || s.q2) && s.q9 !== false && !s.q8;
}

export function couplerClosed(topo, station) {
  const k = topo.bays['K:' + station];
  return k.q0 && k.q1 && k.q2;
}

// Sammelschienen sind verbunden: über die Kupplung oder über ein Feld mit beiden Trennern
export function stationTied(topo, station) {
  if (couplerClosed(topo, station)) return true;
  for (const b of baysOf[station]) {
    if (b.kind === 'coupler') continue;
    const s = topo.bays[b.id];
    if (s.q1 && s.q2) return true;
  }
  return false;
}

// Elektrischer Knoten eines Felds: Stationskürzel (gekuppelt), "ST.1"/"ST.2" oder null
export function bayNode(topo, bay, tied = stationTied(topo, bay.station)) {
  if (bay.kind === 'coupler' || !bayLive(topo, bay.id)) return null;
  const s = topo.bays[bay.id];
  if (tied) return bay.station;
  return s.q1 ? bay.station + '.1' : bay.station + '.2';
}

export function barNode(station, n, tied) {
  return tied ? station : station + '.' + n;
}

export function branchInService(topo, id) {
  return bayLive(topo, id + ':from') && bayLive(topo, id + ':to');
}

export function unitOn(topo, id) {
  return bayLive(topo, 'U:' + id);
}

// Hat die Sammelschiene n irgendein Feld zugeschaltet (Trenner ein)?
export function barInUse(topo, station, n) {
  return baysOf[station].some(b => topo.bays[b.id]['q' + n]);
}

// Schutzauslösung eines Zweigs: Leistungsschalter an beiden Enden öffnen
export function openBranch(topo, id) {
  topo.bays[id + ':from'].q0 = false;
  topo.bays[id + ':to'].q0 = false;
}

// Sammelschienenschutz: alle Leistungsschalter der Felder an dieser Schiene öffnen
export function tripBusbar(topo, station, n) {
  const tripped = [];
  for (const b of baysOf[station]) {
    const s = topo.bays[b.id];
    if (s['q' + n] && s.q0) { s.q0 = false; tripped.push(b.id); }
  }
  return tripped;
}

// Auf welcher Sammelschiene liegt das Feld (für Anzeige)
export function bayBars(topo, bayId) {
  const s = topo.bays[bayId];
  return s.q1 && s.q2 ? 'SS1+SS2' : s.q1 ? 'SS1' : s.q2 ? 'SS2' : 'keine';
}

export { bayById, BUSES };
