import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeAsdu, decodeAsdu, FrameParser, iFrame, sFrame, uFrame, T, COT, U } from '../iec104/codec.js';
import { POINTS, COMMANDS, simTimeToDate, dateToSimTime } from '../iec104/points.js';
import { Simulator } from '../sim/simulator.js';
import { Master } from '../server/master.js';

const until = async (fn, ms = 4000) => {
  const t0 = Date.now();
  while (!fn()) { if (Date.now() - t0 > ms) throw new Error('Zeitüberschreitung im Test'); await new Promise(r => setTimeout(r, 15)); }
};

test('Codec: ASDU-Rundlauf für alle genutzten Typkennungen', () => {
  const time = new Date(Date.UTC(2027, 0, 4, 7, 31, 12, 345));
  const cases = [
    { type: T.M_SP_NA_1, objects: [{ ioa: 40101, value: 1, quality: 0 }] },
    { type: T.M_DP_NA_1, objects: [{ ioa: 100, value: 2, quality: 0 }, { ioa: 101, value: 1, quality: 0 }] },
    { type: T.M_ME_NC_1, objects: [{ ioa: 30101, value: -612.5, quality: 0 }] },
    { type: T.M_SP_TB_1, objects: [{ ioa: 40101, value: 1, quality: 0, time }] },
    { type: T.M_DP_TB_1, objects: [{ ioa: 16777215, value: 1, quality: 0x80, time }] },
    { type: T.M_ME_TF_1, objects: [{ ioa: 39003, value: 49.875, quality: 0, time }] },
    { type: T.C_SC_NA_1, objects: [{ ioa: 51100, value: 1, select: false }] },
    { type: T.C_DC_NA_1, objects: [{ ioa: 20300, value: 2, select: true }] },
    { type: T.C_SE_NC_1, objects: [{ ioa: 50100, value: 850, select: false }] },
    { type: T.C_IC_NA_1, objects: [{ ioa: 0, value: 20 }] },
  ];
  for (const c of cases) {
    const a = { cot: COT.SPONTANEOUS, neg: false, test: false, oa: 1, ca: 258, ...c };
    assert.deepEqual(decodeAsdu(encodeAsdu(a)), a, 'Typ ' + c.type);
  }
  const neg = decodeAsdu(encodeAsdu({ type: T.C_DC_NA_1, cot: COT.ACT_CON, neg: true, ca: 1, objects: [{ ioa: 1, value: 1 }] }));
  assert.equal(neg.neg, true);
});

test('Codec: Rahmenerkennung im zerstückelten Datenstrom', () => {
  const asdu = encodeAsdu({ type: T.C_IC_NA_1, cot: COT.ACTIVATION, ca: 1, objects: [{ ioa: 0, value: 20 }] });
  const stream = Buffer.concat([uFrame(U.STARTDT_ACT), iFrame(5, 7, asdu), sFrame(6)]);
  const p = new FrameParser(), frames = [];
  for (let i = 0; i < stream.length; i += 3) frames.push(...p.push(stream.subarray(i, i + 3)));
  assert.deepEqual(frames.map(f => f.kind), ['U', 'I', 'S']);
  assert.equal(frames[1].ns, 5); assert.equal(frames[1].nr, 7); assert.equal(frames[2].nr, 6);
  assert.throws(() => new FrameParser().push(Buffer.from([0x67, 4, 0, 0, 0, 0])));
});

test('Datenpunktliste: Adressen eindeutig, Zeitumrechnung umkehrbar', () => {
  assert.equal(new Set(POINTS.map(p => `${p.ca}:${p.ioa}`)).size, POINTS.length);
  assert.equal(new Set(COMMANDS.map(c => `${c.ca}:${c.type}:${c.ioa}`)).size, COMMANDS.length);
  assert.equal(new Set(POINTS.map(p => p.key)).size, POINTS.length);
  assert.ok(Math.abs(dateToSimTime(simTimeToDate(451.5)) - 451.5) < 1e-6);
});

test('IEC 104 Ende zu Ende: Generalabfrage, Befehl, Verriegelung, Schutzmeldung, Verbindungsausfall', async () => {
  const sim = await new Simulator().start({ ports: 'auto', httpPort: null, interval: 0 });
  const master = new Master(sim.links(), { reconnectMs: 100 }).start();
  try {
    // Generalabfrage füllt das Prozessabbild vollständig
    await until(() => master.complete && Object.values(master.linkState()).every(Boolean));
    assert.equal(master.image.size, POINTS.length);
    assert.equal(master.image.get('sw|L12:from|q0'), true);
    assert.ok(Math.abs(master.image.get('p|U:G_WTL') - sim.process.result.unitP.G_WTL) < 0.01);
    assert.ok(master.image.get('u|MST|1') > 380);

    // Schaltbefehl mit Anwahl und Ausführung, Rückmeldung kommt als Stellungsmeldung
    await master.switchCommand('L12:from', 'q0', false);
    assert.equal(sim.process.topo.bays['L12:from'].q0, false);
    await until(() => master.image.get('sw|L12:from|q0') === false);

    // Die Station lehnt einen Trenner unter Last ab (Feldverriegelung der Station)
    const bay = sim.process.topo.bays['L06:from'];
    await assert.rejects(master.switchCommand('L06:from', bay.q1 ? 'q1' : 'q2', false), /abgelehnt/);
    assert.equal(sim.process.topo.bays['L06:from'][bay.q1 ? 'q1' : 'q2'], true);

    // Sollwert und Rückkehr in den Fahrplanbetrieb
    await master.setpoint('G_NHF', 'hand', 400);
    await until(() => master.image.get('hand|U:G_NHF') === 1 && Math.abs(master.image.get('sp|U:G_NHF') - 400) < 0.01);
    assert.equal(sim.process.topo.unit.G_NHF.mode, 'hand');
    await master.setpoint('G_NHF', 'auto');
    await until(() => master.image.get('hand|U:G_NHF') === 0);

    // Schutzauslösung wird als Ereignis mit Zeitstempel gemeldet
    master.drain();
    await sim.trainer({ action: 'line', id: 'L08' });
    await until(() => master.image.get('sw|L08:from|q0') === false);
    const ev = master.drain().events.map(e => e.key);
    assert.ok(ev.includes('trip|L08:from') && ev.includes('trip|L08:to'));
    assert.ok(master.tMin > 400);

    // Verbindungsausfall wird erkannt, Befehle werden abgewiesen, danach Wiederaufbau mit Generalabfrage
    await sim.trainer({ action: 'link', station: 'MST', up: false });
    await until(() => master.linkState().MST === false);
    await assert.rejects(master.switchCommand('L13:from', 'q0', false), /gestört/);
    await sim.trainer({ action: 'link', station: 'MST', up: true });
    await until(() => master.linkState().MST === true);
  } finally {
    master.stop();
    await sim.close();
  }
});
