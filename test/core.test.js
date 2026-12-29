import test from 'node:test';
import assert from 'node:assert/strict';
import { solveLoadFlow } from '../js/loadflow.js';
import { NET, initialTopology, cloneTopology } from '../js/network.js';
import { inputsAt, evaluate, dispatch } from '../js/gridcalc.js';
import { checkSwitching } from '../js/switching.js';
import { contingencyAnalysis } from '../js/security.js';
import { AlarmEngine } from '../js/alarms.js';
import { Scada } from '../js/scada.js';

test('Lastfluss: Zwei-Knoten-Netz erfüllt die Leistungsbilanz', () => {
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

test('Lastfluss: Insel ohne Erzeugung ist spannungslos', () => {
  const buses = [
    { id: 'A', p: 0, q: 0, vSet: 1.0, regulating: true, slackRank: 1 },
    { id: 'B', p: -50, q: 0 },
  ];
  const branches = [{ id: 'L', from: 'A', to: 'B', r: 0.01, x: 0.1, b: 0, rate: 200, inService: false }];
  const r = solveLoadFlow(buses, branches, 100);
  assert.equal(r.buses.B.energized, false);
  assert.equal(r.buses.A.energized, true);
});

test('Netzmodell: Grundfall konvergiert über den ganzen Tag ohne Überlast', () => {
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

test('Einsatz: Handsollwert begrenzt Windpark, Fahrplaneinheiten gleichen aus', () => {
  const topo = initialTopology();
  const inp = inputsAt(NET, 0);
  const a = dispatch(NET, topo, inp);
  topo.unit.G_NHF.mode = 'hand'; topo.unit.G_NHF.setpoint = 500;
  const b = dispatch(NET, topo, inp);
  assert.equal(b.G_NHF, 500);
  assert.ok(b.G_WTL + b.G_KWL + b.G_ALP > a.G_WTL + a.G_KWL + a.G_ALP);
});

test('Schaltprüfung: Freischalten der letzten Verbindung warnt vor Versorgungsunterbrechung', () => {
  const topo = initialTopology();
  const inp = inputsAt(NET, 600);
  // 220-kV-Ring auftrennen, sodass Hügelland nur noch über L16 hängt
  topo.cb.L17.from = false;
  topo.unit.G_HGL.on = false;
  const base = evaluate(NET, topo, inp);
  const c = checkSwitching(NET, topo, inp, base, { kind: 'cb', branch: 'L16', end: 'from', close: false });
  assert.equal(c.blocked.length, 0);
  assert.ok(c.warnings.some(w => w.includes('Versorgungsunterbrechung')));
});

test('Schaltprüfung: Einschalten nach Schutzauslösung ist bis zur Quittierung gesperrt', () => {
  const s = new Scada();
  s.speed = 0;
  s.trainerLineFault('L08');
  assert.equal(s.snap.branches.L08.inService, false);
  s.select({ kind: 'cb', branch: 'L08', end: 'from', close: true });
  assert.equal(s.operate().ok, false);
  s.ack('trip:L08');
  s.select({ kind: 'cb', branch: 'L08', end: 'from', close: true });
  assert.equal(s.operate(true).ok, true);
  s.select({ kind: 'cb', branch: 'L08', end: 'to', close: true });
  const r = s.operate(true);
  assert.equal(r.ok, true, r.error);
  assert.equal(s.snap.branches.L08.inService, true);
  assert.ok(s.switchLog.length >= 3);
});

test('Ausfallrechnung liefert je Zweig ein Ergebnis und erkennt Stichanbindung', () => {
  const topo = cloneTopology(initialTopology());
  topo.cb.L17.from = false;
  topo.unit.G_HGL.on = false;
  const inp = inputsAt(NET, 600);
  const base = evaluate(NET, topo, inp);
  const ca = contingencyAnalysis(NET, topo, inp, base);
  const l16 = ca.find(c => c.outage === 'L16');
  assert.ok(l16.lostLoad > 100);
  assert.equal(ca[0].outage, 'L16');
});

test('Alarmverarbeitung: kommt, geht, quittieren', () => {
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

test('Leitsystem: ein simulierter Tag läuft ohne Fehler durch', () => {
  const s = new Scada();
  s.speed = 15;
  for (let i = 0; i < 96; i++) s.tick(1);
  assert.ok(s.snap.tMin > 24 * 60);
  assert.equal(s.lookahead.length, 25);
  assert.ok(s.n1.length > 20);
  assert.ok(Math.abs(s.snap.freq - 50) < 0.1);
});

test('Leitsystem: Kraftwerksausfall erzeugt Alarm und Frequenzeinbruch', () => {
  const s = new Scada();
  s.speed = 0;
  const before = s.snap.freq;
  s.trainerUnitTrip('G_KWL');
  assert.ok(s.snap.freq < before);
  assert.ok(s.alarms.list().some(a => a.key === 'trip:G_KWL'));
  assert.equal(s.snap.unitP.G_KWL, 0);
});
