// Leitsystemkern: verbindet Prozessanbindung, Alarmverarbeitung, Schaltfolge mit
// Anwahl/Ausführung, Netzsicherheitsrechnung, Vorschaurechnung und Protokolle.

import { NET, branchById, busById, unitById, branchName } from './network.js';
import { GridProcess } from './process.js';
import { AlarmEngine } from './alarms.js';
import { checkSwitching, describeAction } from './switching.js';
import { contingencyAnalysis, isViolation } from './security.js';
import { barInUse } from './topology.js';
import { evaluate, maxLoading } from './gridcalc.js';
import * as SEQ from './sequences.js';
import { lookAhead } from './forecast.js';

export const SELECT_TIMEOUT_S = 30;
export const LIMITS = {
  loadWarn: 90, loadAlarm: 100,
  vLowWarn: 1.0, vLowAlarm: 0.95, vHighWarn: 1.09, vHighAlarm: 1.105,
  fWarn: 0.1, fAlarm: 0.2,
};

export class Scada {
  // process: Prozessanbindung. Ohne Angabe läuft der eingebaute Simulator.
  constructor({ operator = 'Schaltingenieur 1', process = null } = {}) {
    this.net = NET;
    this.operator = operator;
    this.process = process || new GridProcess(NET);
    this.events = [];       // Ereignisprotokoll, neueste zuerst
    this.switchLog = [];    // Schaltprotokoll, neueste zuerst
    this.lockout = new Set();
    this.speed = 1;         // Simulationsminuten je Echtzeitsekunde
    this.selection = null;
    this.sequence = null;
    this.lookaheadDirty = true;
    this.lookaheadAge = 99;
    this.lookaheadHour = -1;
    this.alarms = new AlarmEngine(e => this.log(e.type === 'quittiert' ? 'Quittierung' : 'Alarm',
      `${e.type === 'kommt' ? 'KOMMT' : e.type === 'geht' ? 'GEHT' : 'QUITTIERT'}  ${e.station ? e.station + ': ' : ''}${e.text}${e.type === 'quittiert' && this.actor ? ` (durch ${this.actor})` : ''}`, e.prio));
    this.log('System', `Leitsystem gestartet. Prozessanbindung: ${this.process.label || 'eingebauter Simulator'}.`, 3);
    this.refresh();
  }

  log(cat, text, prio = 3) {
    this.events.unshift({ t: this.process.tMin, cat, text, prio });
    if (this.events.length > 400) this.events.length = 400;
  }

  tick(realDt = 1) {
    if (this.selection) {
      this.selection.remaining -= realDt;
      if (this.selection.remaining <= 0) {
        this.log('Schaltung', `Anwahl abgelaufen: ${describeAction(this.selection.action)}`);
        this.selection = null;
      }
    }
    if (this.sequence && this.sequence.auto && !this.sequence.halt && !this.sequence.done && !this.sequence.busy) this.sequenceStep();
    this.process.step(this.speed * realDt, realDt);
    this.lookaheadAge += realDt;
    this.refresh();
  }

  // Meldungen verarbeiten, Grenzwerte prüfen, Folgerechnungen aktualisieren
  refresh() {
    const p = this.process;
    for (const e of p.drainEvents()) {
      if (e.kind === 'trip-branch') {
        this.lockout.add(e.id);
        const br = branchById[e.id];
        this.alarms.raise({ key: 'trip:' + e.id, prio: 1, station: busById[br.from].name, text: e.text, ref: e.id }, e.t);
        this.switchLog.unshift({ t: e.t, who: 'Schutz', text: `AUS (Schutz): ${branchName(br)}`, ok: true });
        this.lookaheadDirty = true;
      } else if (e.kind === 'trip-unit') {
        this.lockout.add(e.id);
        const u = unitById[e.id];
        this.alarms.raise({ key: 'trip:' + e.id, prio: 1, station: busById[u.bus].name, text: e.text, ref: e.id }, e.t);
        this.lookaheadDirty = true;
      } else if (e.kind === 'trip-bar') {
        this.lockout.add('BB:' + e.id);
        this.alarms.raise({ key: 'trip:BB:' + e.id, prio: 1, station: busById[e.station].name, text: e.text, ref: e.station }, e.t);
        this.switchLog.unshift({ t: e.t, who: 'Schutz', text: `AUS (Sammelschienenschutz): ${busById[e.station].name} SS${e.n}`, ok: true });
        this.lookaheadDirty = true;
      } else {
        this.alarms.raise({ key: 'info:' + e.id + ':' + e.t, prio: 3, station: '', text: e.text }, e.t);
        this.lookaheadDirty = true;
      }
    }
    this.snap = p.measurements();
    this.n1 = contingencyAnalysis(NET, p.topo, p.inputs, p.result);
    this.alarms.update(this.conditions(), p.tMin);

    const hour = Math.floor(p.tMin / 60);
    if ((this.lookaheadDirty && this.lookaheadAge >= 2) || hour !== this.lookaheadHour || !this.lookahead) {
      this.lookahead = lookAhead(NET, p.topo, p.tMin, (t, fc) => p.inputsFor(t, fc));
      this.lookaheadDirty = false;
      this.lookaheadAge = 0;
      this.lookaheadHour = hour;
    }
  }

  conditions() {
    const s = this.snap, L = LIMITS, out = [];
    const on = (key, limit, value, hyst, above = true) =>
      above ? value >= (this.alarms.isActive(key) ? limit - hyst : limit)
        : value <= (this.alarms.isActive(key) ? limit + hyst : limit);

    if (!s.converged) out.push({ key: 'lf', prio: 1, station: 'Netz', text: 'Lastfluss nicht lösbar, Spannungsstabilität gefährdet' });
    for (const br of NET.branches) {
      const r = s.branches[br.id];
      if (!r.inService) continue;
      const st = busById[br.from].name;
      if (on('ovl:' + br.id, L.loadAlarm, r.loading, 2)) {
        out.push({ key: 'ovl:' + br.id, prio: 1, station: st, ref: br.id, text: `Überlast ${branchName(br)}: ${r.loading.toFixed(0)} % (Schutzauslösung droht ab 110 %)` });
      } else if (on('hi:' + br.id, L.loadWarn, r.loading, 2)) {
        out.push({ key: 'hi:' + br.id, prio: 2, station: st, ref: br.id, text: `Hohe Auslastung ${branchName(br)}: ${r.loading.toFixed(0)} %` });
      }
    }
    for (const b of NET.buses) {
      const view = s.st[b.id];
      for (const n of view.tied ? [1] : [1, 2]) {
        const r = view.bars[n];
        const id = view.tied ? b.id : `${b.id}.${n}`;
        const bar = view.tied ? '' : ` SS${n}`;
        if (!r.energized) {
          const used = view.tied ? (barInUse(this.process.topo, b.id, 1) || barInUse(this.process.topo, b.id, 2)) : barInUse(this.process.topo, b.id, n);
          if (used) out.push({ key: 'dead:' + id, prio: 1, station: b.name, ref: b.id, text: `Sammelschiene${bar} spannungslos` });
          continue;
        }
        const kv = (r.v * b.vn).toFixed(0);
        if (on('ull:' + id, L.vLowAlarm, r.v, 0.005, false)) out.push({ key: 'ull:' + id, prio: 1, station: b.name, ref: b.id, text: `Unterspannung${bar} ${kv} kV` });
        else if (on('ul:' + id, L.vLowWarn, r.v, 0.005, false)) out.push({ key: 'ul:' + id, prio: 2, station: b.name, ref: b.id, text: `Spannung niedrig${bar} ${kv} kV` });
        if (on('uhh:' + id, L.vHighAlarm, r.v, 0.005)) out.push({ key: 'uhh:' + id, prio: 1, station: b.name, ref: b.id, text: `Überspannung${bar} ${kv} kV` });
        else if (on('uh:' + id, L.vHighWarn, r.v, 0.005)) out.push({ key: 'uh:' + id, prio: 2, station: b.name, ref: b.id, text: `Spannung hoch${bar} ${kv} kV` });
      }
      const lost = s.load[b.id] - s.served[b.id];
      if (lost > 0.5) out.push({ key: 'lost:' + b.id, prio: 1, station: b.name, ref: b.id, text: `Versorgungsunterbrechung: ${lost.toFixed(0)} MW Last unversorgt` });
    }
    if (s.links) for (const b of NET.buses) {
      if (!s.links[b.id]) out.push({ key: 'link:' + b.id, prio: 1, station: b.name, ref: b.id, text: 'Fernwirkverbindung gestört, Werte der Station sind nicht aktuell' });
    }
    const df = Math.abs(s.freq - 50);
    if (on('ff', L.fAlarm, df, 0.02)) out.push({ key: 'ff', prio: 1, station: 'Netz', text: `Frequenzabweichung ${s.freq.toFixed(3)} Hz` });
    else if (on('f', L.fWarn, df, 0.02)) out.push({ key: 'f', prio: 2, station: 'Netz', text: `Frequenz außerhalb Normalband: ${s.freq.toFixed(3)} Hz` });

    const viol = this.n1.filter(isViolation);
    if (viol.length) {
      const w = viol[0];
      const what = w.lostLoad > 1 && w.maxLoading <= 100 ? `${w.lostLoad.toFixed(0)} MW Versorgungsausfall`
        : `${branchName(branchById[w.worstBranch])} ${w.maxLoading.toFixed(0)} %`;
      out.push({ key: 'n1', prio: 2, station: 'Netz', text: `(n-1)-Sicherheit verletzt in ${viol.length} Ausfallvariante${viol.length > 1 ? 'n' : ''}. Kritisch: Ausfall ${w.name} führt zu ${what}` });
    }
    return out;
  }

  setSpeed(v) {
    this.speed = v;
    if (this.process.setSpeed) this.process.setSpeed(v);
  }

  // ---- Alarme ----
  // who: Bediener am Arbeitsplatz (Mehrplatzbetrieb). Ohne Angabe gilt der Bediener des Systems.
  ack(key, who = this.operator) {
    const a = this.alarms.alarms.get(key);
    if (!a) return;
    this.actor = who;
    if (this.alarms.ack(key, this.process.tMin) && key.startsWith('trip:')) this.lockout.delete(key.slice(5));
    this.actor = null;
  }

  ackAll(who = this.operator) {
    for (const a of this.alarms.list()) this.ack(a.key, who);
  }

  // ---- Schalten: Anwahl, Prüfung, Ausführung ----
  check(action) {
    const p = this.process;
    return checkSwitching(NET, p.topo, p.inputs, p.result, action, { lockout: this.lockout });
  }

  // Es gibt nur eine Anwahl im System: Wer angewählt hat, hält die Befehlsgabe.
  select(action, who = this.operator) {
    const cur = this.selection;
    if (cur && cur.owner !== who) return { ok: false, error: `Befehlsgabe belegt: ${cur.owner} hat bereits ein Schaltgerät angewählt.` };
    if (cur && cur.busy) return { ok: false, error: 'Der laufende Befehl ist noch nicht abgeschlossen.' };
    const check = this.check(action);
    this.selection = { action, check, remaining: SELECT_TIMEOUT_S, owner: who };
    this.log('Schaltung', `Anwahl: ${describeAction(action)} (${who})`);
    return { ok: true };
  }

  cancel(who) {
    const sel = this.selection;
    if (!sel || sel.busy) return { ok: false, error: 'Keine Anwahl, die abgebrochen werden kann.' };
    if (who && sel.owner !== who) return { ok: false, error: `Die Anwahl gehört ${sel.owner}.` };
    this.log('Schaltung', `Anwahl abgebrochen: ${describeAction(sel.action)}`);
    this.selection = null;
    return { ok: true };
  }

  // override = true: Warnungen wurden vom Bediener ausdrücklich bestätigt
  async operate(override = false, who) {
    const sel = this.selection;
    if (!sel) return { ok: false, error: 'Keine Anwahl aktiv.' };
    if (who && sel.owner !== who) return { ok: false, error: `Die Anwahl gehört ${sel.owner}.` };
    if (sel.busy) return { ok: false, error: 'Der Befehl läuft bereits.' };
    const check = this.check(sel.action); // unmittelbar vor der Ausführung erneut prüfen
    const text = describeAction(sel.action);
    if (check.blocked.length) {
      this.switchLog.unshift({ t: this.process.tMin, who: sel.owner, text, ok: false, note: 'Verriegelt: ' + check.blocked[0] });
      this.log('Schaltung', `Verriegelt: ${text}`, 2);
      sel.check = check;
      return { ok: false, error: check.blocked[0] };
    }
    if (check.warnings.length && !override) {
      sel.check = check;
      return { ok: false, error: 'Warnungen müssen bestätigt werden.' };
    }
    const a = sel.action;
    const cmd = { type: 'sw', bay: a.bay, dev: a.dev, close: a.close };
    sel.busy = true;
    sel.remaining = Math.max(sel.remaining, 15); // Anwahl läuft während der Befehlsausgabe nicht ab
    const res = await this.process.command(cmd);
    if (this.selection === sel) this.selection = null;
    if (!res.ok) {
      this.switchLog.unshift({ t: this.process.tMin, who: sel.owner, text, ok: false, note: res.error });
      this.log('Schaltung', `Befehl nicht ausgeführt: ${text} (${res.error})`, 2);
      return res;
    }
    const note = check.warnings.length ? 'Mit Bestätigung trotz Warnung: ' + check.warnings.join(' ') : '';
    this.switchLog.unshift({ t: this.process.tMin, who: sel.owner, text, ok: true, note });
    this.log('Schaltung', `Ausgeführt: ${text}`);
    this.lookaheadDirty = true;
    this.refresh();
    return { ok: true };
  }

  // ---- Schaltfolgen ----
  // kind: 'isolate' | 'restore' (id = Zweig), 'transfer' (id = Feld),
  //       'clear' (id = Station, n = Schiene), 'couple' | 'normalize' (id = Station)
  planSequence(kind, id, n, who = this.operator) {
    const p = this.process, topo = p.topo, cur = this.sequence;
    if (cur && !cur.done && cur.owner !== who) return { ok: false, error: `${cur.owner} bearbeitet gerade eine Schaltfolge („${cur.title}“).` };
    if (cur && cur.busy) return { ok: false, error: 'Der laufende Schritt ist noch nicht abgeschlossen.' };
    const plan = kind === 'isolate' ? SEQ.seqIsolate(topo, id) : kind === 'restore' ? SEQ.seqRestore(topo, id)
      : kind === 'transfer' ? SEQ.seqBayTransfer(topo, id) : kind === 'clear' ? SEQ.seqClearBusbar(topo, id, n)
        : kind === 'couple' ? SEQ.seqCouple(topo, id) : SEQ.seqNormalize(topo, id);
    if (!plan.steps.length) return { ok: false, error: 'Der Zielzustand ist bereits erreicht.' };
    // Vorschau: Netzzustand nach der vollständigen Schaltfolge
    const res = evaluate(NET, plan.final, p.inputs, { fixedP: p.result.unitP, init: p.result.lf.buses });
    const m = maxLoading(res), mb = maxLoading(p.result);
    this.sequence = {
      title: plan.title, owner: who,
      steps: plan.steps.map(a => ({ action: a, label: SEQ.stepLabel(a), status: 'offen', note: '' })),
      pos: 0, auto: false, halt: null, done: false, started: false,
      preview: { before: mb.max, after: m.max, worstBranch: m.id, lostLoad: res.lostLoad - p.result.lostLoad, converged: res.lf.converged },
    };
    return { ok: true };
  }

  // Führt den nächsten Schritt aus. override = Warnung des Schritts wurde bestätigt.
  async sequenceStep(override = false, who) {
    const q = this.sequence;
    if (!q || q.done) return { ok: false, error: 'Keine Schaltfolge aktiv.' };
    if (who && q.owner !== who) return { ok: false, error: `Die Schaltfolge gehört ${q.owner}.` };
    if (q.busy) return { ok: false, error: 'Der laufende Schritt ist noch nicht abgeschlossen.' };
    if (!q.started) { q.started = true; this.log('Schaltung', `Schaltfolge gestartet: ${q.title} (${q.steps.length} Schritte, ${q.owner})`); }
    const st = q.steps[q.pos], a = st.action;
    const text = describeAction(a), tag = `Schaltfolge „${q.title}“, Schritt ${q.pos + 1} von ${q.steps.length}`;
    q.halt = null;
    if (this.process.topo.bays[a.bay][a.dev] === a.close) {
      st.status = 'übersprungen'; st.note = 'bereits in Zielstellung';
    } else {
      const check = this.check(a);
      if (check.blocked.length) {
        st.status = 'gesperrt'; q.halt = { type: 'blocked', reasons: check.blocked }; q.auto = false;
        this.switchLog.unshift({ t: this.process.tMin, who: q.owner, text, ok: false, note: `${tag}. Verriegelt: ${check.blocked[0]}` });
        this.log('Schaltung', `Schaltfolge angehalten, Schritt verriegelt: ${text}`, 2);
        return { ok: false, error: check.blocked[0] };
      }
      if (check.warnings.length && !override) {
        st.status = 'Warnung'; q.halt = { type: 'warn', reasons: check.warnings }; q.auto = false;
        this.log('Schaltung', `Schaltfolge angehalten, Warnung bei: ${text}`, 2);
        return { ok: false, error: 'Warnung muss bestätigt werden.' };
      }
      q.busy = true; st.status = 'läuft';
      const res = await this.process.command({ type: 'sw', bay: a.bay, dev: a.dev, close: a.close });
      q.busy = false;
      if (this.sequence !== q) return { ok: false, error: 'Schaltfolge wurde abgebrochen.' };
      if (!res.ok) {
        st.status = 'gesperrt'; q.halt = { type: 'blocked', reasons: [res.error] }; q.auto = false;
        this.switchLog.unshift({ t: this.process.tMin, who: q.owner, text, ok: false, note: `${tag}. ${res.error}` });
        return res;
      }
      st.status = 'erledigt';
      st.note = check.warnings.length ? 'mit Bestätigung trotz Warnung' : '';
      this.switchLog.unshift({ t: this.process.tMin, who: q.owner, text, ok: true, note: tag + (check.warnings.length ? '. Mit Bestätigung trotz Warnung: ' + check.warnings.join(' ') : '') });
      this.lookaheadDirty = true;
    }
    q.pos++;
    if (q.pos >= q.steps.length) {
      q.done = true; q.auto = false;
      this.log('Schaltung', `Schaltfolge abgeschlossen: ${q.title}`);
    }
    this.refresh();
    return { ok: true };
  }

  sequenceAuto(on, who) {
    const q = this.sequence;
    if (!q || q.done) return { ok: false, error: 'Keine Schaltfolge aktiv.' };
    if (who && q.owner !== who) return { ok: false, error: `Die Schaltfolge gehört ${q.owner}.` };
    q.auto = !!on;
    return { ok: true };
  }

  closeSequence(who) {
    const q = this.sequence;
    if (!q) return { ok: true };
    if (who && q.owner !== who) return { ok: false, error: `Die Schaltfolge gehört ${q.owner}.` };
    if (q.busy) return { ok: false, error: 'Der laufende Schritt ist noch nicht abgeschlossen.' };
    if (q.started && !q.done) this.log('Schaltung', `Schaltfolge abgebrochen nach ${q.pos} von ${q.steps.length} Schritten: ${q.title}`, 2);
    this.sequence = null;
    return { ok: true };
  }

  // ---- Erzeugung: Betriebsart und Sollwert ----
  async setUnit(id, mode, setpoint, who = this.operator) {
    const u = unitById[id];
    if (mode === 'hand') {
      if (!isFinite(setpoint)) return { ok: false, error: 'Bitte zuerst einen Sollwert in MW eintragen.' };
      const lo = u.pMin, hi = u.pMax;
      if (setpoint < lo || setpoint > hi) return { ok: false, error: `Sollwert außerhalb ${lo} bis ${hi} MW.` };
    }
    const res = await this.process.command({ type: 'unit-set', id, mode, setpoint });
    if (res.ok) {
      const text = mode === 'hand' ? `Sollwert ${u.name}: ${setpoint.toFixed(0)} MW (Handbetrieb)` : `${u.name}: zurück in Fahrplanbetrieb`;
      this.switchLog.unshift({ t: this.process.tMin, who, text, ok: true, note: '' });
      this.log('Befehl', text);
      this.lookaheadDirty = true;
      this.refresh();
    }
    return res;
  }

  // ---- Trainer: Störungen einspielen ----
  trainerLineFault(id) {
    const p = this.process;
    const done = id ? (p.tripBranch(id, 'Distanzschutz, Leiter-Erde-Fehler') ? id : null) : p.randomFault();
    if (done) { p.recompute(); this.refresh(); }
    return done;
  }

  trainerUnitTrip(id) {
    const ok = this.process.tripUnit(id);
    if (ok) { this.process.recompute(); this.refresh(); }
    return ok;
  }

  trainerBusFault(station, n) {
    const ok = this.process.busbarFault(station, n);
    if (ok) { this.process.recompute(); this.refresh(); }
    return ok;
  }

  trainerStorm() {
    this.process.stormFront(4);
    this.refresh();
  }
}
