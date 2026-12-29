// Prozessanbindung über das Gateway (IEC 60870-5-104). Bietet dem Leitsystemkern dieselbe
// Schnittstelle wie der eingebaute Simulator: measurements(), command(), drainEvents().
//
// Das Leitsystem kennt hier nur, was die Fernwirktechnik liefert: Schaltgerätestellungen,
// Messwerte und Schutzmeldungen. Für Schaltprüfung und Ausfallrechnung rechnet es daraus
// einen eigenen Lastfluss (gemessene Einspeisungen und Lasten im gemeldeten Schaltzustand).

import { NET, bayById, busById, unitById, branchById, branchName } from './network.js';
import { initialTopology } from './topology.js';
import { inputsAt, evaluate } from './gridcalc.js';

const FEEDBACK_TIMEOUT_MS = 5000;

export class RemoteProcess {
  static async connect(base = '') {
    const p = new RemoteProcess(base);
    await p.ready;
    return p;
  }

  constructor(base = '') {
    this.label = 'IEC 60870-5-104 über Gateway';
    this.net = NET; this.base = base;
    this.tMin = 7 * 60 + 30;
    this.topo = initialTopology();
    this.points = {}; this.links = {}; this.online = false;
    this.events = []; this.demand = {}; this.lastTrip = {};
    this._random = false;
    this.inputs = inputsAt(NET, this.tMin); // Platzhalter bis zur ersten Übertragung
    this.result = evaluate(NET, this.topo, this.inputs);
    this.ready = new Promise(resolve => { this._ready = resolve; });
    this.es = new EventSource(base + 'api/events');
    this.es.onopen = () => { this.online = true; };
    this.es.onerror = () => { this.online = false; };
    this.es.onmessage = e => this.onMessage(JSON.parse(e.data));
  }

  onMessage(m) {
    this.online = true;
    if (m.full) this.points = {};
    Object.assign(this.points, m.points);
    this.links = m.links;
    if (m.t > 0) this.tMin = m.t;
    for (const e of m.events) this.onProtection(e);
    this.apply();
    this._ready();
  }

  onProtection(e) {
    const [kind, a, b] = e.key.split('|');
    const now = Date.now();
    const once = id => { if (now - (this.lastTrip[id] || 0) < 3000) return false; this.lastTrip[id] = now; return true; };
    if (kind === 'bbtrip') {
      if (once(`BB:${a}.${b}`)) this.events.push({ t: e.t, kind: 'trip-bar', id: `${a}.${b}`, station: a, n: Number(b), text: `Sammelschienenschutz ${busById[a].name} SS${b} hat ausgelöst` });
      return;
    }
    const bay = bayById[a];
    if (bay.kind === 'unit') {
      if (once(bay.ref)) this.events.push({ t: e.t, kind: 'trip-unit', id: bay.ref, text: `Ausfall ${unitById[bay.ref].name}: Schutzauslösung gemeldet` });
    } else if (once(bay.ref)) {
      this.events.push({ t: e.t, kind: 'trip-branch', id: bay.ref, text: `Schutzauslösung ${branchName(branchById[bay.ref])}, gemeldet aus ${busById[bay.station].name}` });
    }
  }

  // Prozessabbild in Schaltzustand und Eingangsgrößen übersetzen, eigenen Lastfluss rechnen
  apply() {
    const pt = this.points;
    for (const id in this.topo.bays) {
      const s = this.topo.bays[id];
      for (const dev in s) { const v = pt[`sw|${id}|${dev}`]; if (typeof v === 'boolean') s[dev] = v; }
    }
    const load = {}, avail = {}, fixedP = {};
    for (const b of NET.buses) load[b.id] = 0;
    for (const bay of NET.bays) {
      if (bay.kind === 'load') {
        const p = pt[`p|${bay.id}`];
        if (p > 0.5) this.demand[bay.id] = p;                       // letzter bekannter Bedarf des Abgangs
        load[bay.station] += this.demand[bay.id] ?? this.inputs.load[bay.station] * bay.share;
      } else if (bay.kind === 'unit') {
        const u = unitById[bay.ref];
        fixedP[u.id] = pt[`p|${bay.id}`] ?? 0;
        if (u.type === 'wind' || u.type === 'pv') avail[u.id] = pt[`avail|${bay.id}`] ?? 0;
        if (u.type !== 'tie') {
          this.topo.unit[u.id].mode = pt[`hand|${bay.id}`] ? 'hand' : 'auto';
          this.topo.unit[u.id].setpoint = pt[`sp|${bay.id}`] ?? 0;
        }
      }
    }
    this.inputs = { load, avail };
    this.measuredP = fixedP;
    this.result = evaluate(NET, this.topo, this.inputs, { fixedP, init: this.result.lf.buses });
  }

  step() { /* die Zeit kommt mit den Zeitstempeln der Telegramme */ }
  recompute() {}
  windBoostAt() { return 0; }

  // Prognose kommt aus dem eigenen Prognosemodell des Leitsystems, der Istwert aus der Messung
  inputsFor(tMin, forecast = false) {
    return forecast ? inputsAt(NET, tMin, { forecast: true }) : this.inputs;
  }

  drainEvents() {
    const e = this.events;
    this.events = [];
    return e;
  }

  // Anzeige: gemessene Werte, wo die Fernwirktechnik sie liefert, sonst der eigene Lastfluss
  measurements() {
    const r = this.result, pt = this.points;
    const branches = {};
    for (const br of NET.branches) {
      const c = r.lf.branches[br.id];
      const pf = pt[`p|${br.id}:from`], qf = pt[`q|${br.id}:from`], p2 = pt[`p|${br.id}:to`], q2 = pt[`q|${br.id}:to`];
      if (pf === undefined || p2 === undefined) { branches[br.id] = c; continue; }
      const s = Math.max(Math.hypot(pf, qf || 0), Math.hypot(p2, q2 || 0));
      branches[br.id] = { inService: c.inService, pFrom: pf, qFrom: qf || 0, pTo: p2, qTo: q2 || 0, s, loading: c.inService ? 100 * s / br.rate : 0 };
    }
    const st = {}, served = {};
    let fSum = 0, fN = 0, servedLoad = 0;
    for (const b of NET.buses) {
      const c = r.st[b.id];
      const bar = n => {
        const kv = pt[`u|${b.id}|${n}`];
        return kv === undefined ? c.bars[n] : { ...c.bars[n], v: kv / b.vn, energized: kv > 1 };
      };
      const b1 = bar(1), b2 = bar(2);
      st[b.id] = { tied: c.tied, bars: { 1: b1, 2: b2 }, main: b1.energized || !b2.energized ? b1 : b2, energized: b1.energized || b2.energized };
      const f = pt[`f|${b.id}`];
      if (f > 1) { fSum += f; fN++; }
      served[b.id] = 0;
    }
    for (const bay of NET.bays) {
      if (bay.kind !== 'load') continue;
      const p = pt[`p|${bay.id}`];
      const mw = p === undefined ? 0 : p;
      served[bay.station] += mw; servedLoad += mw;
    }
    const unitP = {};
    let gen = 0, res = 0, load = servedLoad, total = 0;
    for (const b of NET.buses) total += this.inputs.load[b.id];
    for (const u of NET.units) {
      const p = this.measuredP ? this.measuredP[u.id] : r.unitP[u.id];
      unitP[u.id] = p;
      if (u.type === 'tie') continue;
      if (p > 0) gen += p; else load += -p;
      if (u.type === 'wind' || u.type === 'pv') res += p;
    }
    const losses = Object.values(branches).reduce((s, x) => s + (x.inService ? x.pFrom + x.pTo : 0), 0);
    const links = {};
    for (const b of NET.buses) links[b.id] = this.online && !!this.links[b.id];
    return {
      tMin: this.tMin,
      freq: fN ? fSum / fN : 50,
      converged: r.lf.converged,
      st, served, branches, unitP, links,
      avail: this.inputs.avail,
      load: this.inputs.load,
      topo: this.topo,
      totals: { load, gen, res, exchange: unitP.TIE, losses, lostLoad: Math.max(0, total - servedLoad) },
    };
  }

  async post(path, body) {
    try {
      const r = await fetch(this.base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return await r.json();
    } catch {
      return { ok: false, error: 'Gateway nicht erreichbar' };
    }
  }

  waitFor(pred, ms) {
    return new Promise(resolve => {
      const t0 = Date.now();
      const poll = () => { if (pred()) resolve(true); else if (Date.now() - t0 > ms) resolve(false); else setTimeout(poll, 40); };
      poll();
    });
  }

  // Befehlsrichtung: Befehl absetzen, danach die Rückmeldung aus dem Prozess abwarten
  async command(cmd) {
    if (cmd.type === 'sw') {
      const r = await this.post('api/switch', { bay: cmd.bay, dev: cmd.dev, close: cmd.close });
      if (!r.ok) return r;
      const ok = await this.waitFor(() => this.topo.bays[cmd.bay][cmd.dev] === cmd.close, FEEDBACK_TIMEOUT_MS);
      return ok ? { ok: true } : { ok: false, error: 'Stellungsrückmeldung der Station fehlt (Laufzeitüberwachung).' };
    }
    if (cmd.type === 'unit-set') {
      const r = await this.post('api/setpoint', { unit: cmd.id, mode: cmd.mode, value: cmd.setpoint });
      if (!r.ok) return r;
      await this.waitFor(() => this.topo.unit[cmd.id].mode === cmd.mode, FEEDBACK_TIMEOUT_MS);
      return { ok: true };
    }
    return { ok: false, error: 'Unbekannter Befehl' };
  }

  // ---- Trainer: wirkt auf den Stationssimulator hinter dem Gateway ----
  trainer(cmd) { return this.post('api/trainer', cmd); }
  tripBranch(id) { this.trainer({ action: 'line', id }); return true; }
  randomFault() { this.trainer({ action: 'line' }); return 'zufällig'; }
  tripUnit(id) { this.trainer({ action: 'unit', id }); return true; }
  busbarFault(station, n) { this.trainer({ action: 'bus', station, n }); return true; }
  stormFront() { this.trainer({ action: 'storm' }); }
  setSpeed(v) { this.trainer({ action: 'speed', value: v }); }
  setLink(station, up) { return this.trainer({ action: 'link', station, up }); }
  get randomFaults() { return this._random; }
  set randomFaults(on) { this._random = on; this.trainer({ action: 'random', on }); }
}
