// Prozesssimulator: ersetzt im Prototyp die Feldebene (Stationsleittechnik, Fernwirktechnik).
// Das Leitsystem spricht ausschließlich über measurements(), command() und drainEvents()
// mit dem Prozess. An dieser Stelle dockt später eine echte Protokollanbindung an
// (z. B. IEC 60870-5-104 oder IEC 61850), ohne dass sich die Leitsystemlogik ändert.

import { branchName, unitById, branchById, busById, bayById } from './network.js';
import { inputsAt, evaluate } from './gridcalc.js';
import { initialTopology, branchInService, unitOn, openBranch, tripBusbar, barInUse } from './topology.js';

const TRIP_INSTANT = 135;   // % Auslastung: sofortige Schutzauslösung
const TRIP_DELAYED = 110;   // % Auslastung: Auslösung nach TRIP_DELAY_MIN
const TRIP_DELAY_MIN = 20;

export class GridProcess {
  constructor(net, startMin = 7 * 60 + 30) {
    this.net = net;
    this.tMin = startMin;
    this.topo = initialTopology();
    this.freqDev = 0;
    this.boost = { value: 0, from: 0, until: 0 };
    this.overload = {};
    this.events = [];
    this.randomFaults = false;
    this.rng = mulberry32(20260101);
    this.recompute();
  }

  windBoostAt(tMin) {
    const b = this.boost;
    if (tMin < b.from || tMin >= b.until) return 0;
    const ramp = Math.min(1, (tMin - b.from) / 45, (b.until - tMin) / 45);
    return b.value * ramp;
  }

  inputsFor(tMin, forecast = false) {
    return inputsAt(this.net, tMin, { forecast, windBoost: this.windBoostAt(tMin) });
  }

  recompute() {
    this.inputs = this.inputsFor(this.tMin);
    const init = this.result ? this.result.lf.buses : null;
    this.result = evaluate(this.net, this.topo, this.inputs, { init });
  }

  emit(kind, id, text, extra = {}) {
    this.events.push({ t: this.tMin, kind, id, text, ...extra });
  }

  drainEvents() {
    const e = this.events;
    this.events = [];
    return e;
  }

  // dtMin: Simulationsfortschritt in Minuten, realDt: vergangene Echtzeit in Sekunden
  step(dtMin, realDt = 1) {
    const lostBefore = this.result.lostLoad;
    if (dtMin > 0) {
      this.tMin += dtMin;
      if (this.randomFaults && this.rng() < dtMin * 0.03 / 60) this.randomFault();
    }
    this.recompute();
    if (dtMin > 0) this.protection(dtMin);
    // Frequenz: stark vereinfachtes Modell (Störung klingt durch Regelleistung ab)
    this.freqDev += (lostBefore - this.result.lostLoad) / -9000;
    this.freqDev += (-this.freqDev / 14) * realDt + (this.rng() - 0.5) * 0.006;
  }

  protection(dtMin) {
    for (let round = 0; round < 8; round++) {
      let tripped = false;
      for (const br of this.net.branches) {
        const r = this.result.lf.branches[br.id];
        if (!r.inService) { this.overload[br.id] = 0; continue; }
        if (r.loading >= TRIP_DELAYED) this.overload[br.id] = (this.overload[br.id] || 0) + (round === 0 ? dtMin : 0);
        else if (r.loading < 104) this.overload[br.id] = 0;
        if (r.loading >= TRIP_INSTANT || this.overload[br.id] >= TRIP_DELAY_MIN) {
          this.tripBranch(br.id, `Überlastschutz (${r.loading.toFixed(0)} %)`);
          tripped = true;
          break;
        }
      }
      if (!tripped) break;
      this.recompute();
    }
  }

  tripBranch(id, cause) {
    if (!branchInService(this.topo, id)) return false;
    openBranch(this.topo, id);
    this.overload[id] = 0;
    this.emit('trip-branch', id, `Schutzauslösung ${branchName(branchById[id])}: ${cause}`, { cause });
    return true;
  }

  tripUnit(id, cause = 'Kraftwerksschutz') {
    if (!unitOn(this.topo, id)) return false;
    const p = this.result.unitP[id] || 0;
    this.topo.bays['U:' + id].q0 = false;
    this.freqDev -= p / 9000;
    this.emit('trip-unit', id, `Ausfall ${unitById[id].name}: ${cause}, ${p.toFixed(0)} MW`, { cause, p });
    return true;
  }

  // Sammelschienenfehler: der Sammelschienenschutz öffnet alle Felder an dieser Schiene
  busbarFault(station, n) {
    if (!barInUse(this.topo, station, n)) return false;
    const lostGen = this.net.units.filter(u => u.bus === station && this.topo.bays['U:' + u.id]['q' + n])
      .reduce((s, u) => s + (this.result.unitP[u.id] || 0), 0);
    const tripped = tripBusbar(this.topo, station, n);
    if (!tripped.length) return false;
    this.freqDev -= lostGen / 9000;
    this.emit('trip-bar', `${station}.${n}`, `Sammelschienenschutz ${busById[station].name} SS${n}: ${tripped.length} Felder ausgelöst`, { station, n });
    return true;
  }

  randomFault() {
    const cand = this.net.branches.filter(b => b.kind === 'line' && branchInService(this.topo, b.id));
    if (!cand.length) return null;
    const br = cand[Math.floor(this.rng() * cand.length)];
    this.tripBranch(br.id, 'Distanzschutz, Leiter-Erde-Fehler');
    return br.id;
  }

  stormFront(hours = 4) {
    this.boost = { value: 0.5, from: this.tMin, until: this.tMin + hours * 60 };
    this.emit('info', 'storm', `Unwetterwarnung: Sturmfront, hohe Windeinspeisung für ca. ${hours} h erwartet`);
  }

  // Befehlsrichtung. Rückgabe { ok } oder { ok: false, error }
  command(cmd) {
    if (cmd.type === 'sw') {
      const st = this.topo.bays[cmd.bay];
      if (!st || !(cmd.dev in st)) return { ok: false, error: 'Unbekanntes Schaltgerät' };
      if (st[cmd.dev] === cmd.close) return { ok: false, error: 'Schaltgerät ist bereits in dieser Stellung' };
      const bay = bayById[cmd.bay];
      if (bay.kind === 'unit' && cmd.dev === 'q0' && !cmd.close) this.freqDev -= (this.result.unitP[bay.ref] || 0) / 9000;
      st[cmd.dev] = cmd.close;
      if (bay.kind === 'line' || bay.kind === 'trafo') this.overload[bay.ref] = 0;
    } else if (cmd.type === 'unit-set') {
      const st = this.topo.unit[cmd.id];
      if (!st) return { ok: false, error: 'Unbekannte Einheit' };
      st.mode = cmd.mode;
      if (cmd.mode === 'hand') st.setpoint = cmd.setpoint;
    } else {
      return { ok: false, error: 'Unbekannter Befehl' };
    }
    this.recompute();
    return { ok: true };
  }

  // Melde- und Messrichtung
  measurements() {
    const r = this.result;
    let load = 0, gen = 0, res = 0;
    load = r.servedLoad;
    for (const u of this.net.units) {
      if (u.type === 'tie') continue;
      const p = r.unitP[u.id];
      if (p > 0) gen += p; else load += -p;
      if (u.type === 'wind' || u.type === 'pv') res += p;
    }
    return {
      tMin: this.tMin,
      freq: 50 + this.freqDev,
      converged: r.lf.converged,
      st: r.st,
      served: r.served,
      branches: r.lf.branches,
      unitP: r.unitP,
      avail: this.inputs.avail,
      load: this.inputs.load,
      topo: this.topo,
      totals: { load, gen, res, exchange: r.unitP.TIE, losses: r.lf.losses, lostLoad: r.lostLoad },
    };
  }
}

function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
