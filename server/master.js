// IEC-60870-5-104-Zentrale: hält je Station eine Verbindung, fragt nach dem Verbindungsaufbau
// alle Werte ab (Generalabfrage), führt das Prozessabbild und setzt Befehle mit Anwahl,
// Ausführung und Rückmeldeüberwachung ab.

import net from 'node:net';
import { EventEmitter } from 'node:events';
import { Connection } from '../iec104/connection.js';
import { T, COT, DPI, QUALITY_INVALID, describeAsdu } from '../iec104/codec.js';
import { POINTS, pointByAddr, commandByKey, dateToSimTime } from '../iec104/points.js';

const CONFIRM_TIMEOUT_MS = 5000;
const TERMINATE_TIMEOUT_MS = 10000;

export class Master extends EventEmitter {
  // links: [{ station, ca, host, port }]
  constructor(links, { reconnectMs = 2000, originator = 1 } = {}) {
    super();
    this.links = links.map(l => ({ ...l, up: false, conn: null, gi: false, rxI: 0, txI: 0 }));
    this.linkOf = Object.fromEntries(this.links.map(l => [l.station, l]));
    this.reconnectMs = reconnectMs; this.oa = originator;
    this.image = new Map();     // key -> Wert
    this.changed = new Set();
    this.events = [];           // Schutzmeldungen "kommt" seit der letzten Abholung
    this.tMin = 0;
    this.waiters = [];
    this.telegrams = [];
    this.stopped = false;
  }

  start() { for (const l of this.links) this.connect(l); return this; }

  stop() {
    this.stopped = true;
    for (const l of this.links) { clearTimeout(l.timer); if (l.conn) l.conn.close('Zentrale beendet'); }
  }

  logTelegram(l, dir, text) {
    this.telegrams.push({ at: Date.now(), station: l.station, dir, text });
    if (this.telegrams.length > 300) this.telegrams.splice(0, this.telegrams.length - 300);
  }

  connect(l) {
    if (this.stopped) return;
    const sock = net.connect(l.port, l.host);
    const retry = () => { if (!this.stopped) { l.timer = setTimeout(() => this.connect(l), this.reconnectMs); l.timer.unref?.(); } };
    sock.once('error', () => { if (!l.conn) { sock.destroy(); retry(); } });
    sock.once('connect', () => {
      const c = l.conn = new Connection(sock, { role: 'client' });
      c.on('started', () => {
        l.up = true; l.gi = false;
        this.logTelegram(l, 'tx', 'Verbindung aufgebaut, Datenübertragung gestartet (STARTDT)');
        this.emit('link', l.station, true);
        c.send({ type: T.C_IC_NA_1, cot: COT.ACTIVATION, oa: this.oa, ca: l.ca, objects: [{ ioa: 0, value: 20 }] });
      });
      c.on('frame', f => {
        if (f.dir === 'rx') l.rxI++; else l.txI++;
        // Messwertstrom nicht mitschreiben, sonst geht das Wesentliche unter
        if (f.asdu.type !== T.M_ME_TF_1 && f.asdu.type !== T.M_ME_NC_1) this.logTelegram(l, f.dir, describeAsdu(f.asdu));
      });
      c.on('asdu', a => this.onAsdu(l, a));
      c.on('close', reason => {
        const wasUp = l.up;
        l.up = false; l.conn = null;
        this.logTelegram(l, 'rx', 'Verbindung beendet: ' + reason);
        for (const w of this.waiters.filter(w => w.ca === l.ca)) w.fail(new Error('Fernwirkverbindung unterbrochen'));
        if (wasUp) this.emit('link', l.station, false);
        retry();
      });
      c.startDataTransfer();
    });
  }

  onAsdu(l, a) {
    switch (a.type) {
      case T.M_SP_NA_1: case T.M_SP_TB_1: case T.M_DP_NA_1: case T.M_DP_TB_1: case T.M_ME_NC_1: case T.M_ME_TF_1:
        for (const o of a.objects) {
          const pt = pointByAddr[`${a.ca}:${o.ioa}`];
          if (!pt) continue;
          if (o.time) this.tMin = Math.max(this.tMin, dateToSimTime(o.time));
          if (o.quality & QUALITY_INVALID) continue;
          let v = o.value;
          if (pt.kind === 'dp') { if (v !== DPI.ON && v !== DPI.OFF) continue; v = v === DPI.ON; }
          if (pt.kind === 'sp' && v === 1 && a.type === T.M_SP_TB_1 && (pt.key.startsWith('trip') || pt.key.startsWith('bbtrip'))) {
            this.events.push({ key: pt.key, t: o.time ? dateToSimTime(o.time) : this.tMin });
          }
          if (this.image.get(pt.key) !== v) { this.image.set(pt.key, v); this.changed.add(pt.key); }
        }
        break;
      case T.C_IC_NA_1:
        if (a.cot === COT.ACT_TERM) { l.gi = true; this.emit('interrogated', l.station); }
        break;
      case T.C_DC_NA_1: case T.C_SC_NA_1: case T.C_SE_NC_1: {
        const o = a.objects[0];
        const i = this.waiters.findIndex(w => w.ca === a.ca && w.type === a.type && w.ioa === o.ioa && (w.cot === a.cot || a.cot >= 44));
        if (i >= 0) this.waiters.splice(i, 1)[0].done(a);
        break;
      }
    }
  }

  expect(ca, type, ioa, cot, ms) {
    return new Promise((resolve, reject) => {
      const w = { ca, type, ioa, cot };
      const timer = setTimeout(() => { this.waiters.splice(this.waiters.indexOf(w), 1); reject(new Error('Zeitüberschreitung: keine Antwort der Station')); }, ms);
      w.done = a => { clearTimeout(timer); resolve(a); };
      w.fail = e => { clearTimeout(timer); const i = this.waiters.indexOf(w); if (i >= 0) this.waiters.splice(i, 1); reject(e); };
      this.waiters.push(w);
    });
  }

  linkFor(station) {
    const l = this.linkOf[station];
    if (!l || !l.up) throw new Error('Fernwirkverbindung zur Station gestört');
    return l;
  }

  // Schaltbefehl: Anwahl, Bestätigung, Ausführung, Bestätigung, Beendigung
  async switchCommand(bay, dev, close) {
    const cmd = commandByKey[`sw|${bay}|${dev}`];
    if (!cmd) throw new Error('Kein Befehl für dieses Schaltgerät projektiert');
    const l = this.linkFor(cmd.station);
    const obj = select => ({ type: cmd.type, cot: COT.ACTIVATION, oa: this.oa, ca: cmd.ca, objects: [{ ioa: cmd.ioa, value: close ? DPI.ON : DPI.OFF, select }] });
    let w = this.expect(cmd.ca, cmd.type, cmd.ioa, COT.ACT_CON, CONFIRM_TIMEOUT_MS);
    l.conn.send(obj(true));
    let a = await w;
    if (a.neg || a.cot !== COT.ACT_CON) throw new Error('Anwahl von der Station abgelehnt');
    w = this.expect(cmd.ca, cmd.type, cmd.ioa, COT.ACT_CON, CONFIRM_TIMEOUT_MS);
    const term = this.expect(cmd.ca, cmd.type, cmd.ioa, COT.ACT_TERM, TERMINATE_TIMEOUT_MS);
    term.catch(() => {});
    l.conn.send(obj(false));
    a = await w;
    if (a.neg || a.cot !== COT.ACT_CON) {
      const i = this.waiters.findIndex(x => x.ca === cmd.ca && x.ioa === cmd.ioa && x.cot === COT.ACT_TERM);
      if (i >= 0) this.waiters[i].fail(new Error('abgelehnt'));
      throw new Error('Befehl von der Station abgelehnt (Feldverriegelung der Station)');
    }
    await term;
  }

  async setpoint(unit, mode, value) {
    const cmd = commandByKey[`${mode === 'hand' ? 'set' : 'auto'}|${unit}`];
    if (!cmd) throw new Error('Kein Sollwertbefehl für diese Einheit projektiert');
    const l = this.linkFor(cmd.station);
    const w = this.expect(cmd.ca, cmd.type, cmd.ioa, COT.ACT_CON, CONFIRM_TIMEOUT_MS);
    l.conn.send({ type: cmd.type, cot: COT.ACTIVATION, oa: this.oa, ca: cmd.ca, objects: [{ ioa: cmd.ioa, value: mode === 'hand' ? value : 1, select: false }] });
    const a = await w;
    if (a.neg || a.cot !== COT.ACT_CON) throw new Error('Sollwert von der Station abgelehnt');
  }

  linkState() {
    return Object.fromEntries(this.links.map(l => [l.station, l.up && l.gi]));
  }

  // Änderungen seit dem letzten Aufruf
  drain() {
    const points = {};
    for (const k of this.changed) points[k] = this.image.get(k);
    this.changed.clear();
    const events = this.events; this.events = [];
    return { t: this.tMin, points, events, links: this.linkState() };
  }

  snapshot() {
    return { full: true, t: this.tMin, points: Object.fromEntries(this.image), events: [], links: this.linkState() };
  }

  get complete() { return this.image.size >= POINTS.length; }
}
