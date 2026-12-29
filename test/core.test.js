import test from 'node:test';
import assert from 'node:assert/strict';
import { solveLoadFlow } from '../js/loadflow.js';
import { NET, bayById } from '../js/network.js';
import { initialTopology, cloneTopology, stationTied, branchInService } from '../js/topology.js';
import { inputsAt, evaluate, dispatch } from '../js/gridcalc.js';
import { checkSwitching, interlocks } from '../js/switching.js';
import { contingencyAnalysis } from '../js/security.js';
import { AlarmEngine } from '../js/alarms.js';
import { Scada } from '../js/scada.js';

test('Lastfluss: Zwei-Knoten-Netz erfüllt die Leistungsbilanz', async () => {
  const buses = [
    { id: 'A', p: 0, q: 0, vSet: 1.0, regulating: true, slackRank: 1 },
    { id: 'B', p: -100, q: -30, vSet: 1.0 },
  ];
  const branches = [{ id: 'L', from: 'A', to: 'B', r: 0.01, x: 0.1, b: 0, rate: 200, inService: true }];
  const r = solveLoadFlow(buses, branches, 100);
  assert.ok(r.converged);
  const br = r.branches.L;
  assert.ok(Math.abs(br.pTo + 100) < 1e-3, 'Wirkleistung am Lastknoten');
  assert.ok(Math.abs(br.qTo + 30) < 1e-3, 'Blindleistung am Lastknoten');
  assert.ok(r.losses > 0 && r.losses < 3);
  assert.ok(r.buses.B.v < 1 && r.buses.B.v > 0.9);
  assert.ok(Math.abs(r.buses.A.pInj - (100 + r.losses)) < 1e-3);
});

test('Lastfluss: Insel ohne Erzeugung ist spannungslos', async () => {
  const buses = [
    { id: 'A', p: 0, q: 0, vSet: 1.0, regulating: true, slackRank: 1 },
    { id: 'B', p: -50, q: 0 },
  ];
  const branches = [{ id: 'L', from: 'A', to: 'B', r: 0.01, x: 0.1, b: 0, rate: 200, inService: false }];
  const r = solveLoadFlow(buses, branches, 100);
  assert.equal(r.buses.B.energized, false);
  assert.equal(r.buses.A.energized, true);
});

test('Netzmodell: Grundfall konvergiert über den ganzen Tag ohne Überlast', async () => {
  const topo = initialTopology();
  for (let h = 0; h < 24; h++) {
    const inp = inputsAt(NET, h * 60);
    const r = evaluate(NET, topo, inp);
    assert.ok(r.lf.converged, `Stunde ${h}`);
    for (const k in r.lf.branches) assert.ok(r.lf.branches[k].loading < 100, `Stunde ${h} ${k}`);
    for (const k in r.lf.buses) assert.ok(r.lf.buses[k].v > 0.95 && r.lf.buses[k].v < 1.1, `Spannung ${k}`);
    // Leistungsbilanz: Erzeugung = Last + Verluste
    const gen = Object.values(r.unitP).reduce((a, b) => a + b, 0);
    const load = Object.values(inp.load).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(gen - load - r.lf.losses) < 0.5, `Bilanz Stunde ${h}`);
  }
});

test('Einsatz: Handsollwert begrenzt Windpark, Fahrplaneinheiten gleichen aus', async () => {
  const topo = initialTopology();
  const inp = inputsAt(NET, 0);
  const a = dispatch(NET, topo, inp);
  topo.unit.G_NHF.mode = 'hand'; topo.unit.G_NHF.setpoint = 500;
  const b = dispatch(NET, topo, inp);
  assert.equal(b.G_NHF, 500);
  assert.ok(b.G_WTL + b.G_KWL + b.G_ALP > a.G_WTL + a.G_KWL + a.G_ALP);
});

// Hügelland hängt nur noch an L16: L17 freigeschaltet, PV vom Netz
function stubTopology() {
  const topo = initialTopology();
  topo.bays['L17:from'].q0 = false;
  topo.bays['U:G_HGL'].q0 = false;
  return topo;
}

test('Schaltprüfung: Freischalten der letzten Verbindung warnt vor Versorgungsunterbrechung', async () => {
  const topo = stubTopology();
  const inp = inputsAt(NET, 600);
  const base = evaluate(NET, topo, inp);
  const c = checkSwitching(NET, topo, inp, base, { kind: 'sw', bay: 'L16:from', dev: 'q0', close: false });
  assert.equal(c.blocked.length, 0);
  assert.ok(c.warnings.some(w => w.includes('Versorgungsunterbrechung')));
});

test('Schaltprüfung: Einschalten nach Schutzauslösung ist bis zur Quittierung gesperrt', async () => {
  const s = new Scada();
  s.speed = 0;
  s.trainerLineFault('L08');
  assert.equal(s.snap.branches.L08.inService, false);
  s.select({ kind: 'sw', bay: 'L08:from', dev: 'q0', close: true });
  assert.equal((await s.operate()).ok, false);
  s.ack('trip:L08');
  s.select({ kind: 'sw', bay: 'L08:from', dev: 'q0', close: true });
  assert.equal((await s.operate(true)).ok, true);
  s.select({ kind: 'sw', bay: 'L08:to', dev: 'q0', close: true });
  const r = await s.operate(true);
  assert.equal(r.ok, true, r.error);
  assert.equal(s.snap.branches.L08.inService, true);
  assert.ok(s.switchLog.length >= 3);
});

test('Ausfallrechnung liefert je Zweig ein Ergebnis und erkennt Stichanbindung', async () => {
  const topo = stubTopology();
  const inp = inputsAt(NET, 600);
  const base = evaluate(NET, topo, inp);
  const ca = contingencyAnalysis(NET, topo, inp, base);
  const l16 = ca.find(c => c.outage === 'L16');
  assert.ok(l16.lostLoad > 100);
  assert.ok(ca.some(c => c.kind === 'bar'));
  assert.equal(ca[0].outage, 'L16');
});

test('Topologie: geöffnete Kupplung trennt die Sammelschienen, Ergebnis bleibt lösbar', async () => {
  const topo = initialTopology();
  assert.equal(stationTied(topo, 'MST'), true);
  topo.bays['K:MST'].q0 = false;
  assert.equal(stationTied(topo, 'MST'), false);
  const inp = inputsAt(NET, 600);
  const r = evaluate(NET, topo, inp);
  assert.ok(r.lf.converged);
  assert.equal(r.st.MST.tied, false);
  assert.notEqual(r.st.MST.bars[1].v, r.st.MST.bars[2].v);
  assert.equal(r.lostLoad, 0);
});

test('Feldverriegelung: Trenner nicht unter Last, Sammelschienenwechsel nur mit Kupplung', async () => {
  const topo = initialTopology();
  const bay = bayById['L08:from']; // liegt auf einer Sammelschiene, Q0 ein
  const on = topo.bays[bay.id].q1 ? 'q1' : 'q2', off = on === 'q1' ? 'q2' : 'q1';
  // Sammelschienenwechsel bei geschlossener Kupplung: zweiten Trenner einlegen, ersten öffnen
  assert.equal(interlocks(topo, bay, off, true).length, 0);
  topo.bays[bay.id][off] = true;
  assert.equal(interlocks(topo, bay, on, false).length, 0);
  // Kupplung darf jetzt nicht geöffnet werden
  assert.ok(interlocks(topo, bayById['K:KWL'], 'q0', false).length > 0);
  topo.bays[bay.id][on] = false;
  // einziger Trenner unter Last: gesperrt
  assert.ok(interlocks(topo, bay, off, false).length > 0);
  // ohne Kupplung kein Sammelschienenwechsel
  topo.bays['K:KWL'].q0 = false;
  assert.ok(interlocks(topo, bay, on, true).length > 0);
});

test('Feldverriegelung: Freischalten und Erden einer Leitung in der richtigen Reihenfolge', async () => {
  const topo = initialTopology();
  const a = bayById['L08:from'], b = bayById['L08:to'];
  assert.ok(interlocks(topo, a, 'q9', false).length > 0, 'Q9 nicht unter Last');
  assert.ok(interlocks(topo, a, 'q8', true).length > 0, 'nicht erden bei geschlossenem Q9');
  topo.bays[a.id].q0 = false;
  assert.equal(interlocks(topo, a, 'q9', false).length, 0);
  topo.bays[a.id].q9 = false;
  assert.ok(interlocks(topo, a, 'q8', true).length > 0, 'Gegenseite speist noch');
  topo.bays[b.id].q0 = false; topo.bays[b.id].q9 = false;
  assert.equal(interlocks(topo, a, 'q8', true).length, 0);
  topo.bays[a.id].q8 = true;
  assert.equal(branchInService(topo, 'L08'), false);
  // Gegenseite darf nicht auf die geerdete Leitung einschalten
  topo.bays[b.id].q9 = true;
  assert.ok(interlocks(topo, b, 'q0', true).some(x => x.includes('geerdet')));
  assert.ok(interlocks(topo, a, 'q9', true).length > 0, 'Q9 nicht einlegen bei geschlossenem Q8');
});

test('Sammelschienenfehler: Schutz löst die Felder der Schiene aus, andere Schiene bleibt in Betrieb', async () => {
  const s = new Scada();
  s.speed = 0;
  assert.ok(s.trainerBusFault('MST', 1));
  const v = s.snap.st.MST;
  assert.equal(v.tied, false);
  assert.equal(v.bars[1].energized, false);
  assert.equal(v.bars[2].energized, true);
  assert.ok(s.snap.totals.lostLoad > 100);
  assert.ok(s.alarms.list().some(a => a.key === 'trip:BB:MST.1'));
  // Wiederzuschalten auf die gestörte Schiene ist bis zur Quittierung gesperrt
  const bay = Object.keys(s.snap.topo.bays).find(k => k.endsWith(':to') && k.startsWith('L06'));
  const c = s.check({ kind: 'sw', bay: 'K:MST', dev: 'q0', close: true });
  assert.ok(c.blocked.length > 0, bay);
});

test('Alarmverarbeitung: kommt, geht, quittieren', async () => {
  const ev = [];
  const a = new AlarmEngine(e => ev.push(e.type));
  a.update([{ key: 'x', prio: 1, station: 'S', text: 't' }], 1);
  assert.equal(a.list().length, 1);
  a.update([], 2);
  assert.equal(a.list().length, 1, 'gegangener, unquittierter Alarm bleibt stehen');
  a.ack('x', 3);
  assert.equal(a.list().length, 0);
  assert.deepEqual(ev, ['kommt', 'geht', 'quittiert']);
});

test('Leitsystem: ein simulierter Tag läuft ohne Fehler durch', async () => {
  const s = new Scada();
  s.speed = 15;
  for (let i = 0; i < 96; i++) s.tick(1);
  assert.ok(s.snap.tMin > 24 * 60);
  assert.equal(s.lookahead.length, 25);
  assert.ok(s.n1.length > 20);
  assert.ok(Math.abs(s.snap.freq - 50) < 0.1);
});

test('Leitsystem: Kraftwerksausfall erzeugt Alarm und Frequenzeinbruch', async () => {
  const s = new Scada();
  s.speed = 0;
  const before = s.snap.freq;
  s.trainerUnitTrip('G_KWL');
  assert.ok(s.snap.freq < before);
  assert.ok(s.alarms.list().some(a => a.key === 'trip:G_KWL'));
  assert.equal(s.snap.unitP.G_KWL, 0);
});

test('Schaltfolge: Leitung freischalten, erden und wieder in Betrieb nehmen', async () => {
  const s = new Scada();
  s.speed = 0;
  assert.ok(s.planSequence('isolate', 'L12').ok);
  assert.equal(s.sequence.steps.length, 6);
  while (!s.sequence.done) { const r = await s.sequenceStep(true); assert.ok(r.ok, r.error); }
  const a = s.snap.topo.bays['L12:from'], b = s.snap.topo.bays['L12:to'];
  assert.ok(!a.q0 && !a.q9 && a.q8 && !b.q0 && !b.q9 && b.q8);
  assert.equal(s.planSequence('isolate', 'L12').ok, false, 'Zielzustand schon erreicht');
  assert.ok(s.planSequence('restore', 'L12').ok);
  while (!s.sequence.done) { const r = await s.sequenceStep(true); assert.ok(r.ok, r.error); }
  assert.equal(s.snap.branches.L12.inService, true);
  assert.equal(s.snap.topo.bays['L12:from'].q8, false);
});

test('Schaltfolge: Sammelschiene freimachen ohne Versorgungsunterbrechung, danach Normalschaltzustand', async () => {
  const s = new Scada();
  s.speed = 0;
  assert.ok(s.planSequence('clear', 'MST', 1).ok);
  assert.ok(Math.abs(s.sequence.preview.lostLoad) < 1);
  while (!s.sequence.done) { const r = await s.sequenceStep(true); assert.ok(r.ok, r.error); }
  const bays = s.snap.topo.bays;
  assert.ok(Object.keys(bays).filter(k => k.endsWith(':MST') || k.includes('MST')).length > 0);
  assert.equal(NET.bays.filter(b => b.station === 'MST').some(b => bays[b.id].q1), false);
  assert.equal(s.snap.totals.lostLoad, 0);
  assert.equal(s.snap.st.MST.bars[1].energized, false);
  assert.ok(s.planSequence('normalize', 'MST').ok);
  while (!s.sequence.done) { const r = await s.sequenceStep(true); assert.ok(r.ok, r.error); }
  for (const b of NET.bays.filter(x => x.station === 'MST' && x.kind !== 'coupler')) {
    assert.equal(bays[b.id]['q' + b.bar], true, b.id);
    assert.equal(bays[b.id]['q' + (3 - b.bar)], false, b.id);
  }
  assert.equal(s.snap.st.MST.tied, true);
});

test('Schaltfolge: hält bei verriegeltem Schritt an', async () => {
  const s = new Scada();
  s.speed = 0;
  s.trainerLineFault('L12');
  assert.ok(s.planSequence('restore', 'L12').ok);
  const r = await s.sequenceStep(true);
  assert.equal(r.ok, false);
  assert.equal(s.sequence.halt.type, 'blocked');
  s.ack('trip:L12');
  while (!s.sequence.done) { const x = await s.sequenceStep(true); assert.ok(x.ok, x.error); }
  assert.equal(s.snap.branches.L12.inService, true);
});

test('Schaltfolge: Sammelschienenwechsel bei offener Kupplung schaltet das Feld kurz ab', async () => {
  const s = new Scada();
  s.speed = 0;
  s.select({ kind: 'sw', bay: 'K:MST', dev: 'q0', close: false });
  assert.ok((await s.operate(true)).ok);
  const before = s.snap.topo.bays['L12:from'].q1;
  assert.ok(s.planSequence('transfer', 'L12:from').ok);
  assert.equal(s.sequence.steps.length, 4);
  while (!s.sequence.done) { const x = await s.sequenceStep(true); assert.ok(x.ok, x.error); }
  assert.notEqual(s.snap.topo.bays['L12:from'].q1, before);
  assert.equal(s.snap.branches.L12.inService, true);
});
