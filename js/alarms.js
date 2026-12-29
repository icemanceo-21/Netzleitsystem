// Alarmverarbeitung: Zustandsalarme (kommt/geht) und Ereignisalarme, jeweils mit Quittierung.
// Priorität 1 = Alarm, 2 = Warnung, 3 = Hinweis.

export class AlarmEngine {
  constructor(onEvent = () => {}) {
    this.alarms = new Map();
    this.onEvent = onEvent;
  }

  isActive(key) {
    const a = this.alarms.get(key);
    return !!a && a.active;
  }

  // Zustandsalarme abgleichen: conds = [{ key, prio, station, text }]
  update(conds, t) {
    const seen = new Set();
    for (const c of conds) {
      seen.add(c.key);
      const a = this.alarms.get(c.key);
      if (a && a.active) { a.text = c.text; a.prio = c.prio; continue; }
      this.alarms.set(c.key, { ...c, tCome: t, tGo: null, active: true, acked: false, transient: false });
      this.onEvent({ t, type: 'kommt', prio: c.prio, station: c.station, text: c.text });
    }
    for (const [key, a] of this.alarms) {
      if (a.transient || !a.active || seen.has(key)) continue;
      a.active = false; a.tGo = t;
      this.onEvent({ t, type: 'geht', prio: a.prio, station: a.station, text: a.text });
      if (a.acked) this.alarms.delete(key);
    }
  }

  // Ereignisalarm: bleibt bis zur Quittierung stehen
  raise(c, t) {
    this.alarms.set(c.key, { ...c, tCome: t, tGo: null, active: true, acked: false, transient: true });
    this.onEvent({ t, type: 'kommt', prio: c.prio, station: c.station, text: c.text });
  }

  ack(key, t) {
    const a = this.alarms.get(key);
    if (!a || a.acked) return false;
    a.acked = true;
    this.onEvent({ t, type: 'quittiert', prio: a.prio, station: a.station, text: a.text });
    if (a.transient || !a.active) this.alarms.delete(key);
    return true;
  }

  ackAll(t) {
    let n = 0;
    for (const key of [...this.alarms.keys()]) if (this.ack(key, t)) n++;
    return n;
  }

  isUnacked(key) {
    const a = this.alarms.get(key);
    return !!a && !a.acked;
  }

  // Sortierung: unquittiert vor quittiert, dann Priorität, dann neueste zuerst
  list() {
    return [...this.alarms.values()].sort((a, b) =>
      (a.acked - b.acked) || (a.prio - b.prio) || (b.tCome - a.tCome));
  }

  counts() {
    const c = { 1: 0, 2: 0, 3: 0, unacked: 0 };
    for (const a of this.alarms.values()) { c[a.prio]++; if (!a.acked) c.unacked++; }
    return c;
  }
}
