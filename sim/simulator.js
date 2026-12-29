// Stationssimulator: betreibt das Netzmodell als Prozess und stellt jede Station als
// IEC-60870-5-104-Unterstation bereit (ein TCP-Port je Station). Die Stationen setzen
// Befehle mit Anwahl und Ausführung um und prüfen dabei die Feldverriegelung selbst.
// Zusätzlich gibt es eine kleine HTTP-Schnittstelle für den Trainer (Störungen einspielen).

import net from 'node:net';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { NET, bayById, busById, unitById, LOAD_PF_TAN } from '../js/network.js';
import { GridProcess } from '../js/process.js';
import { interlocks } from '../js/switching.js';
import { bayLive } from '../js/topology.js';
import { Connection } from '../iec104/connection.js';
import { T, COT, DPI, maxObjects } from '../iec104/codec.js';
import { STATIONS, pointsOf, commandByAddr, simTimeToDate } from '../iec104/points.js';

const SELECT_TIMEOUT_MS = 30000;
const TRIP_SIGNAL_MS = 2500;

class Station {
  constructor(sim, def) {
    this.sim = sim; this.def = def;
    this.conns = new Set();
    this.last = new Map();
    this.remote = new Set(); // Stellungsänderungen, die ein Fernbefehl ausgelöst hat
    this.server = null;
    this.port = def.port;
  }

  listen(port, host) {
    return new Promise((resolve, reject) => {
      this.server = net.createServer(sock => this.accept(sock));
      this.server.once('error', reject);
      this.server.listen(port, host, () => { this.port = this.server.address().port; resolve(this.port); });
    });
  }

  accept(sock) {
    const c = new Connection(sock, { role: 'server' });
    c.selected = null;
    this.conns.add(c);
    c.on('asdu', a => this.onAsdu(c, a));
    c.on('close', () => this.conns.delete(c));
  }

  // Fernwirkverbindung der Station unterbrechen oder wiederherstellen (Trainer)
  async setLink(up, host) {
    if (!up && this.server) {
      for (const c of this.conns) c.close('Verbindung vom Trainer unterbrochen');
      await new Promise(r => this.server.close(r));
      this.server = null;
    } else if (up && !this.server) {
      await this.listen(this.port, host);
    }
  }

  sendAll(type, cot, objects) {
    const max = maxObjects(type);
    for (let i = 0; i < objects.length; i += max) {
      const asdu = { type, cot, ca: this.def.ca, objects: objects.slice(i, i + max) };
      for (const c of this.conns) if (c.started) c.send(asdu);
    }
  }

  // Zyklus: Änderungen spontan melden, Frequenz als zyklischer Messwert mit Zeitstempel
  cycle() {
    const time = simTimeToDate(this.sim.process.tMin);
    const dp = [], dpRemote = [], sp = [], me = [];
    for (const pt of pointsOf[this.def.id]) {
      const v = this.sim.read(pt), old = this.last.get(pt.key);
      if (pt.kind === 'dp') {
        if (v !== old) (this.remote.has(pt.key) ? dpRemote : dp).push({ ioa: pt.ioa, value: v, time });
      } else if (pt.kind === 'sp') {
        if (v !== old) sp.push({ ioa: pt.ioa, value: v, time });
      } else {
        const band = pt.key.startsWith('f|') ? 0 : Math.max(0.3, Math.abs(old || 0) * 0.002);
        if (old === undefined || Math.abs(v - old) > band || (v === 0 && old !== 0)) me.push({ ioa: pt.ioa, value: v, time });
        else continue;
      }
      this.last.set(pt.key, v);
    }
    this.remote.clear();
    if (dpRemote.length) this.sendAll(T.M_DP_TB_1, COT.RETURN_REMOTE, dpRemote);
    if (dp.length) this.sendAll(T.M_DP_TB_1, COT.SPONTANEOUS, dp);
    if (sp.length) this.sendAll(T.M_SP_TB_1, COT.SPONTANEOUS, sp);
    if (me.length) this.sendAll(T.M_ME_TF_1, COT.SPONTANEOUS, me);
  }

  reply(c, a, cot, neg = false) {
    c.send({ type: a.type, cot, neg, oa: a.oa, ca: a.ca, objects: a.objects });
  }

  onAsdu(c, a) {
    if (a.unsupported) { this.reply(c, { ...a, objects: [{ ioa: 0, value: 0 }], type: T.C_IC_NA_1 }, COT.UNKNOWN_TYPE, true); return; }
    if (a.ca !== this.def.ca && a.ca !== 0xffff) { this.reply(c, a, COT.UNKNOWN_CA, true); return; }
    if (a.type === T.C_IC_NA_1) return this.interrogation(c, a);
    if (a.type === T.C_CS_NA_1) { this.reply(c, a, COT.ACT_CON); return; }
    if (a.type === T.C_DC_NA_1 || a.type === T.C_SC_NA_1 || a.type === T.C_SE_NC_1) return this.command(c, a);
    this.reply(c, a, COT.UNKNOWN_TYPE, true);
  }

  interrogation(c, a) {
    if (a.cot !== COT.ACTIVATION) { this.reply(c, a, COT.UNKNOWN_COT, true); return; }
    this.reply(c, a, COT.ACT_CON);
    const by = { dp: [], sp: [], me: [] };
    for (const pt of pointsOf[this.def.id]) by[pt.kind].push({ ioa: pt.ioa, value: this.sim.read(pt) });
    const send = (type, list) => {
      const max = maxObjects(type);
      for (let i = 0; i < list.length; i += max) c.send({ type, cot: COT.INTERROGATED, ca: this.def.ca, objects: list.slice(i, i + max) });
    };
    send(T.M_DP_NA_1, by.dp); send(T.M_SP_NA_1, by.sp); send(T.M_ME_NC_1, by.me);
    this.reply(c, a, COT.ACT_TERM);
  }

  command(c, a) {
    const o = a.objects[0];
    const cmd = commandByAddr[`${this.def.ca}:${a.type}:${o.ioa}`];
    if (!cmd) { this.reply(c, a, COT.UNKNOWN_IOA, true); return; }
    if (a.cot === COT.DEACTIVATION) { c.selected = null; this.reply(c, a, COT.DEACT_CON); return; }
    if (a.cot !== COT.ACTIVATION) { this.reply(c, a, COT.UNKNOWN_COT, true); return; }
    const p = this.sim.process;

    if (cmd.kind === 'sw') {
      if (o.value !== DPI.OFF && o.value !== DPI.ON) { this.reply(c, a, COT.ACT_CON, true); return; }
      const close = o.value === DPI.ON;
      if (o.select) {
        c.selected = { ioa: o.ioa, value: o.value, until: Date.now() + SELECT_TIMEOUT_MS };
        this.reply(c, a, COT.ACT_CON);
        return;
      }
      const sel = c.selected;
      c.selected = null;
      // Ausführung nur nach passender, nicht abgelaufener Anwahl
      if (!sel || sel.ioa !== o.ioa || sel.value !== o.value || Date.now() > sel.until) { this.reply(c, a, COT.ACT_CON, true); return; }
      // Feldverriegelung der Station
      if (interlocks(p.topo, bayById[cmd.bay], cmd.dev, close).length) { this.reply(c, a, COT.ACT_CON, true); return; }
      const res = p.command({ type: 'sw', bay: cmd.bay, dev: cmd.dev, close });
      if (!res.ok) { this.reply(c, a, COT.ACT_CON, true); return; }
      this.reply(c, a, COT.ACT_CON);
      this.remote.add(cmd.key);
      this.sim.publish();
      this.reply(c, a, COT.ACT_TERM);
      return;
    }
    const u = unitById[cmd.unit];
    let res;
    if (cmd.kind === 'set') {
      if (!(o.value >= u.pMin && o.value <= u.pMax)) { this.reply(c, a, COT.ACT_CON, true); return; }
      res = p.command({ type: 'unit-set', id: u.id, mode: 'hand', setpoint: o.value });
    } else {
      res = p.command({ type: 'unit-set', id: u.id, mode: o.value ? 'auto' : 'hand', setpoint: p.result.unitP[u.id] || 0 });
    }
    this.reply(c, a, COT.ACT_CON, !res.ok);
    if (res.ok) { this.sim.publish(); this.reply(c, a, COT.ACT_TERM); }
  }
}

export class Simulator {
  constructor({ host = '127.0.0.1' } = {}) {
    this.host = host;
    this.process = new GridProcess(NET);
    this.speed = 1;
    this.trips = new Map(); // Schutzmeldungen stehen kurz an und gehen dann wieder
    this.stations = STATIONS.map(d => new Station(this, d));
    this.stationById = Object.fromEntries(this.stations.map(s => [s.def.id, s]));
  }

  // Wert eines Datenpunkts aus dem Prozess lesen
  read(pt) {
    const p = this.process, r = p.result, [kind, a, b] = pt.key.split('|');
    if (kind === 'sw') return p.topo.bays[a][b] ? DPI.ON : DPI.OFF;
    if (kind === 'trip' || kind === 'bbtrip') return (this.trips.get(pt.key) || 0) > Date.now() ? 1 : 0;
    if (kind === 'u') { const bar = r.st[a].bars[b]; return bar.energized ? bar.v * busById[a].vn : 0; }
    if (kind === 'f') return r.st[a].energized ? 50 + p.freqDev : 0;
    const bay = bayById[a];
    if (kind === 'hand') return p.topo.unit[bay.ref].mode === 'hand' ? 1 : 0;
    if (kind === 'sp') return p.topo.unit[bay.ref].setpoint || 0;
    if (kind === 'avail') return p.inputs.avail[bay.ref] || 0;
    if (bay.kind === 'unit') return kind === 'p' ? (r.unitP[bay.ref] || 0) : 0;
    if (bay.kind === 'load') {
      const n = r.nodeOf[bay.id];
      const mw = n && r.lf.buses[n].energized ? p.inputs.load[bay.station] * bay.share : 0;
      return kind === 'p' ? mw : mw * LOAD_PF_TAN;
    }
    const br = r.lf.branches[bay.ref];
    if (!br.inService) return 0;
    return bay.end === 'from' ? (kind === 'p' ? br.pFrom : br.qFrom) : (kind === 'p' ? br.pTo : br.qTo);
  }

  handleEvents() {
    const until = Date.now() + TRIP_SIGNAL_MS;
    for (const e of this.process.drainEvents()) {
      if (e.kind === 'trip-branch') { this.trips.set(`trip|${e.id}:from`, until); this.trips.set(`trip|${e.id}:to`, until); }
      else if (e.kind === 'trip-unit') this.trips.set(`trip|U:${e.id}`, until);
      else if (e.kind === 'trip-bar') this.trips.set(`bbtrip|${e.station}|${e.n}`, until);
    }
  }

  publish() {
    this.handleEvents();
    for (const s of this.stations) s.cycle();
  }

  tick(realDt = 1) {
    this.process.step(this.speed * realDt, realDt);
    this.publish();
  }

  // ports: 'auto' wählt freie Ports (für Tests), sonst die Ports der Datenpunktliste
  async start({ ports = 'fixed', httpPort = 8104, interval = 1000 } = {}) {
    for (const s of this.stations) await s.listen(ports === 'auto' ? 0 : s.def.port, this.host);
    if (httpPort !== null) {
      this.http = http.createServer((req, res) => this.onHttp(req, res));
      await new Promise((resolve, reject) => { this.http.once('error', reject); this.http.listen(httpPort, this.host, resolve); });
      this.httpPort = this.http.address().port;
    }
    if (interval) { this.timer = setInterval(() => this.tick(interval / 1000), interval); }
    return this;
  }

  links() {
    return this.stations.map(s => ({ station: s.def.id, ca: s.def.ca, host: this.host, port: s.port }));
  }

  async trainer(cmd) {
    const p = this.process;
    let ok = true;
    switch (cmd.action) {
      case 'line': ok = cmd.id ? p.tripBranch(cmd.id, 'Distanzschutz, Leiter-Erde-Fehler') : !!p.randomFault(); break;
      case 'unit': ok = p.tripUnit(cmd.id); break;
      case 'bus': ok = p.busbarFault(cmd.station, cmd.n); break;
      case 'storm': p.stormFront(4); break;
      case 'speed': this.speed = Math.max(0, Math.min(60, Number(cmd.value) || 0)); break;
      case 'random': p.randomFaults = !!cmd.on; break;
      case 'link': await this.stationById[cmd.station].setLink(!!cmd.up, this.host); break;
      default: return { ok: false, error: 'Unbekannte Trainer-Aktion' };
    }
    if (ok) { p.recompute(); this.publish(); }
    return { ok: !!ok };
  }

  onHttp(req, res) {
    const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method === 'GET' && req.url === '/status') {
      return json(200, { tMin: this.process.tMin, speed: this.speed, randomFaults: this.process.randomFaults, links: Object.fromEntries(this.stations.map(s => [s.def.id, !!s.server])) });
    }
    if (req.method === 'POST' && req.url === '/trainer') {
      let body = '';
      req.on('data', d => { body += d; if (body.length > 10000) req.destroy(); });
      req.on('end', async () => {
        try { json(200, await this.trainer(JSON.parse(body || '{}'))); } catch (e) { json(400, { ok: false, error: String(e.message || e) }); }
      });
      return;
    }
    json(404, { ok: false, error: 'Nicht gefunden' });
  }

  async close() {
    clearInterval(this.timer);
    for (const s of this.stations) await s.setLink(false);
    if (this.http) await new Promise(r => this.http.close(r));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const sim = await new Simulator().start({ httpPort: Number(process.env.SIM_HTTP_PORT) || 8104 });
  console.log(`Stationssimulator läuft: ${sim.stations.length} Unterstationen, IEC 104 auf den Ports ${sim.stations[0].port} bis ${sim.stations.at(-1).port}, Trainer auf http://127.0.0.1:${sim.httpPort}`);
}
