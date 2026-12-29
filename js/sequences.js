// Schaltfolgen: erzeugen aus dem aktuellen Schaltzustand die Einzelschritte für eine
// betriebliche Aufgabe. Schritte, deren Zielstellung schon erreicht ist, entfallen.
// Jeder Schritt läuft bei der Ausführung durch dieselbe Schaltprüfung wie eine Einzelschaltung.

import { branchById, busById, bayById, baysOf, branchName, bayName } from './network.js';
import { cloneTopology, couplerClosed } from './topology.js';

function builder(topo) {
  const t = cloneTopology(topo), steps = [];
  const add = (bay, dev, close) => {
    if (t.bays[bay][dev] === close) return;
    t.bays[bay][dev] = close;
    steps.push({ kind: 'sw', bay, dev, close });
  };
  return { t, steps, add };
}

const ends = id => [id + ':from', id + ':to'];

// Zweig außer Betrieb nehmen. Leitung: freischalten und beidseitig erden.
// Transformator: beidseitig ausschalten und von den Sammelschienen trennen.
export function seqIsolate(topo, brId) {
  const br = branchById[brId], b = builder(topo);
  for (const e of ends(brId)) b.add(e, 'q0', false);
  if (br.kind === 'line') {
    for (const e of ends(brId)) b.add(e, 'q9', false);
    for (const e of ends(brId)) b.add(e, 'q8', true);
  } else {
    for (const e of ends(brId)) { b.add(e, 'q1', false); b.add(e, 'q2', false); }
  }
  return {
    title: `${br.kind === 'line' ? 'Freischalten und erden' : 'Außer Betrieb nehmen'}: ${branchName(br)}`,
    steps: b.steps, final: b.t,
  };
}

// Zweig wieder in Betrieb nehmen: Erdung aufheben, Trenner einlegen, beidseitig einschalten
export function seqRestore(topo, brId) {
  const br = branchById[brId], b = builder(topo);
  for (const e of ends(brId)) {
    const s = b.t.bays[e];
    if (s.q0 && (s.q9 === false || !(s.q1 || s.q2))) b.add(e, 'q0', false); // Trenner nur stromlos schalten
  }
  if (br.kind === 'line') for (const e of ends(brId)) b.add(e, 'q8', false);
  for (const e of ends(brId)) {
    const s = b.t.bays[e];
    if (!s.q1 && !s.q2) b.add(e, 'q' + bayById[e].bar, true);
  }
  if (br.kind === 'line') for (const e of ends(brId)) b.add(e, 'q9', true);
  for (const e of ends(brId)) b.add(e, 'q0', true);
  return { title: `In Betrieb nehmen: ${branchName(br)}`, steps: b.steps, final: b.t };
}

// Ein Feld auf die Sammelschiene target legen. Mit geschlossener Kupplung unterbrechungsfrei,
// sonst mit kurzer Abschaltung des Felds.
function transfer(b, bayId, target) {
  const bay = bayById[bayId], s = b.t.bays[bayId];
  const qt = 'q' + target, qo = 'q' + (3 - target);
  if (s[qt] && !s[qo]) return;
  if (couplerClosed(b.t, bay.station)) {
    b.add(bayId, qt, true);
    b.add(bayId, qo, false);
  } else {
    const wasOn = s.q0;
    b.add(bayId, 'q0', false);
    b.add(bayId, qo, false);
    b.add(bayId, qt, true);
    if (wasOn) b.add(bayId, 'q0', true);
  }
}

export function seqBayTransfer(topo, bayId) {
  const bay = bayById[bayId], s = topo.bays[bayId], b = builder(topo);
  const target = s.q1 && !s.q2 ? 2 : 1;
  transfer(b, bayId, target);
  return {
    title: `Sammelschienenwechsel auf SS${target}: ${bayName(bay)}, ${busById[bay.station].name}` +
      (couplerClosed(topo, bay.station) ? '' : ' (mit Abschaltung, Kupplung offen)'),
    steps: b.steps, final: b.t,
  };
}

// Sammelschiene n freimachen: alle Felder auf die andere Schiene, dann Kupplung öffnen und trennen
export function seqClearBusbar(topo, station, n) {
  const b = builder(topo);
  for (const bay of baysOf[station]) {
    if (bay.kind === 'coupler') continue;
    if (b.t.bays[bay.id]['q' + n]) transfer(b, bay.id, 3 - n);
  }
  const k = 'K:' + station;
  b.add(k, 'q0', false);
  b.add(k, 'q' + n, false);
  return { title: `Sammelschiene SS${n} freimachen: ${busById[station].name}`, steps: b.steps, final: b.t };
}

// Sammelschienen kuppeln: Kupplungstrenner einlegen, Kuppelschalter schließen
export function seqCouple(topo, station) {
  const b = builder(topo), k = 'K:' + station;
  if (!(b.t.bays[k].q1 && b.t.bays[k].q2)) b.add(k, 'q0', false);
  b.add(k, 'q1', true);
  b.add(k, 'q2', true);
  b.add(k, 'q0', true);
  return { title: `Sammelschienen kuppeln: ${busById[station].name}`, steps: b.steps, final: b.t };
}

// Normalschaltzustand der Station: Felder auf ihre Stammschiene, Kupplung geschlossen
export function seqNormalize(topo, station) {
  const b = builder(topo), k = 'K:' + station;
  if (!(b.t.bays[k].q1 && b.t.bays[k].q2)) b.add(k, 'q0', false);
  b.add(k, 'q1', true); b.add(k, 'q2', true); b.add(k, 'q0', true);
  for (const bay of baysOf[station]) {
    if (bay.kind === 'coupler') continue;
    const s = b.t.bays[bay.id];
    if (!s.q1 && !s.q2) b.add(bay.id, 'q' + bay.bar, true); // abgetrenntes Feld bleibt ausgeschaltet
    else transfer(b, bay.id, bay.bar);
  }
  return { title: `Normalschaltzustand herstellen: ${busById[station].name}`, steps: b.steps, final: b.t };
}

export function stepLabel(a) {
  const bay = bayById[a.bay];
  return `${a.dev.toUpperCase()} ${a.close ? 'EIN' : 'AUS'} · ${busById[bay.station].name} · ${bayName(bay).replace(/^Feld /, '')}`;
}
