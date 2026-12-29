// IEC 60870-5-104: Verbindungsschicht über einem TCP-Socket.
// Sende- und Empfangsfolgenummern, Quittierung (k, w), Zeitüberwachungen t1 bis t3,
// Datenübertragung starten/stoppen und Testrahmen.

import { EventEmitter } from 'node:events';
import { FrameParser, iFrame, sFrame, uFrame, U, decodeAsdu, encodeAsdu } from './codec.js';

const MOD = 32768;

export class Connection extends EventEmitter {
  // role: 'client' = Zentrale (startet die Datenübertragung), 'server' = Unterstation
  constructor(socket, { role, k = 12, w = 8, t1 = 15000, t2 = 10000, t3 = 20000 } = {}) {
    super();
    this.socket = socket; this.role = role;
    this.k = k; this.w = w; this.t1 = t1; this.t2 = t2; this.t3 = t3;
    this.vs = 0; this.vr = 0; this.ack = 0; this.pendingAck = 0;
    this.started = false; this.closed = false;
    this.queue = [];
    this.stats = { rxI: 0, txI: 0 };
    this.parser = new FrameParser();
    this.timers = {};
    socket.setNoDelay(true);
    socket.on('data', d => this.onData(d));
    socket.on('error', () => this.close('Socketfehler'));
    socket.on('close', () => this.close('Verbindung geschlossen'));
    this.arm('t3', this.t3, () => this.testLink());
  }

  arm(name, ms, fn) {
    clearTimeout(this.timers[name]);
    this.timers[name] = setTimeout(fn, ms);
    this.timers[name].unref?.();
  }
  disarm(name) { clearTimeout(this.timers[name]); this.timers[name] = null; }

  write(buf) { if (!this.closed) this.socket.write(buf); }

  startDataTransfer() {
    this.write(uFrame(U.STARTDT_ACT));
    this.arm('t1u', this.t1, () => this.close('Keine Antwort auf STARTDT'));
  }

  testLink() {
    this.write(uFrame(U.TESTFR_ACT));
    this.arm('t1u', this.t1, () => this.close('Keine Antwort auf Testrahmen'));
  }

  onData(chunk) {
    let frames;
    try { frames = this.parser.push(chunk); } catch (e) { this.close(e.message); return; }
    this.arm('t3', this.t3, () => this.testLink());
    for (const f of frames) {
      if (this.closed) return;
      if (f.kind === 'I') this.onI(f);
      else if (f.kind === 'S') this.onAck(f.nr);
      else this.onU(f.code);
    }
  }

  onI(f) {
    if (f.ns !== this.vr) { this.close(`Folgenummernfehler: erwartet ${this.vr}, empfangen ${f.ns}`); return; }
    this.vr = (this.vr + 1) % MOD;
    this.stats.rxI++;
    this.onAck(f.nr);
    this.pendingAck++;
    if (this.pendingAck >= this.w) this.sendAck();
    else if (!this.timers.t2) this.arm('t2', this.t2, () => this.sendAck());
    let asdu;
    try { asdu = decodeAsdu(f.asdu); } catch (e) { this.close(e.message); return; }
    this.emit('frame', { dir: 'rx', asdu });
    this.emit('asdu', asdu);
  }

  sendAck() {
    this.disarm('t2');
    if (!this.pendingAck) return;
    this.pendingAck = 0;
    this.write(sFrame(this.vr));
  }

  onAck(nr) {
    const outstanding = (this.vs - this.ack + MOD) % MOD;
    const acked = (nr - this.ack + MOD) % MOD;
    if (acked > outstanding) { this.close('Ungültige Quittung'); return; }
    this.ack = nr;
    if (this.ack === this.vs) this.disarm('t1'); else if (acked > 0) this.arm('t1', this.t1, () => this.close('Quittung fehlt (t1)'));
    this.flush();
  }

  onU(code) {
    switch (code) {
      case U.STARTDT_ACT: this.started = true; this.write(uFrame(U.STARTDT_CON)); this.emit('started'); this.flush(); break;
      case U.STARTDT_CON: this.disarm('t1u'); this.started = true; this.emit('started'); this.flush(); break;
      case U.STOPDT_ACT: this.started = false; this.write(uFrame(U.STOPDT_CON)); break;
      case U.TESTFR_ACT: this.write(uFrame(U.TESTFR_CON)); break;
      case U.TESTFR_CON: this.disarm('t1u'); break;
    }
  }

  // ASDU als Objekt senden (wird bei gestoppter Übertragung oder vollem Fenster gepuffert)
  send(asdu) {
    if (this.closed) return false;
    this.queue.push(asdu);
    this.flush();
    return true;
  }

  flush() {
    while (this.started && !this.closed && this.queue.length && (this.vs - this.ack + MOD) % MOD < this.k) {
      const asdu = this.queue.shift();
      this.write(iFrame(this.vs, this.vr, encodeAsdu(asdu)));
      this.vs = (this.vs + 1) % MOD;
      this.stats.txI++;
      this.pendingAck = 0; this.disarm('t2'); // I-Rahmen quittiert mit
      if (!this.timers.t1) this.arm('t1', this.t1, () => this.close('Quittung fehlt (t1)'));
      this.emit('frame', { dir: 'tx', asdu });
    }
  }

  close(reason = '') {
    if (this.closed) return;
    this.closed = true; this.started = false;
    for (const k in this.timers) clearTimeout(this.timers[k]);
    this.socket.destroy();
    this.emit('close', reason);
  }
}
