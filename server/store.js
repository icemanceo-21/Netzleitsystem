// Datenhaltung des Leitsystemservers in einer SQLite-Datei: Benutzer, Journal
// (Ereignisse, Schalthandlungen, Zugriffsprotokoll) und Messwertarchiv.

import { DatabaseSync } from 'node:sqlite';

const KEY_RE = /^[A-Za-z0-9_|]{1,40}$/;

export class Store {
  constructor(file = ':memory:') {
    const db = this.db = new DatabaseSync(file);
    if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        username TEXT PRIMARY KEY, display TEXT NOT NULL, role TEXT NOT NULL,
        salt TEXT NOT NULL, hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
        created INTEGER NOT NULL, last_login INTEGER);
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS journal (
        id INTEGER PRIMARY KEY, wall INTEGER NOT NULL, t REAL NOT NULL, kind TEXT NOT NULL,
        cat TEXT, prio INTEGER, who TEXT, text TEXT NOT NULL, ok INTEGER, note TEXT);
      CREATE INDEX IF NOT EXISTS journal_kind ON journal (kind, id);
      CREATE TABLE IF NOT EXISTS samples (
        id INTEGER PRIMARY KEY, wall INTEGER NOT NULL, epoch INTEGER NOT NULL, t REAL NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS samples_time ON samples (epoch, t);
      CREATE INDEX IF NOT EXISTS samples_wall ON samples (wall);
    `);
    this.q = {
      addJournal: db.prepare('INSERT INTO journal (wall, t, kind, cat, prio, who, text, ok, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
      addSample: db.prepare('INSERT INTO samples (wall, epoch, t, data) VALUES (?, ?, ?, ?)'),
      getKv: db.prepare('SELECT value FROM kv WHERE key = ?'),
      setKv: db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value'),
      getUser: db.prepare('SELECT * FROM users WHERE username = ?'),
      listUsers: db.prepare('SELECT username, display, role, active, created, last_login FROM users ORDER BY username'),
      putUser: db.prepare(`INSERT INTO users (username, display, role, salt, hash, active, created) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (username) DO UPDATE SET display = excluded.display, role = excluded.role, salt = excluded.salt, hash = excluded.hash, active = excluded.active`),
      touchLogin: db.prepare('UPDATE users SET last_login = ? WHERE username = ?'),
      countAdmins: db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1"),
      countUsers: db.prepare('SELECT COUNT(*) AS n FROM users'),
      recent: db.prepare('SELECT t, cat, prio, who, text, ok, note FROM journal WHERE kind = ? ORDER BY id DESC LIMIT ?'),
      lastSample: db.prepare('SELECT epoch, t FROM samples ORDER BY id DESC LIMIT 1'),
      pruneSamples: db.prepare('DELETE FROM samples WHERE wall < ?'),
    };
  }

  // ---- Schlüsselwerte ----
  get(key, fallback = null) {
    const r = this.q.getKv.get(key);
    return r ? JSON.parse(r.value) : fallback;
  }
  set(key, value) { this.q.setKv.run(key, JSON.stringify(value)); }

  // ---- Benutzer ----
  user(username) { return this.q.getUser.get(username) || null; }
  users() { return this.q.listUsers.all(); }
  userCount() { return this.q.countUsers.get().n; }
  activeAdmins() { return this.q.countAdmins.get().n; }
  putUser(u) { this.q.putUser.run(u.username, u.display, u.role, u.salt, u.hash, u.active ? 1 : 0, u.created || Date.now()); }
  touchLogin(username) { this.q.touchLogin.run(Date.now(), username); }

  // ---- Journal ----
  // kind: 'event' (Ereignisprotokoll), 'switch' (Schaltprotokoll), 'audit' (Zugriffsprotokoll)
  journal(kind, e) {
    this.q.addJournal.run(Date.now(), e.t ?? 0, kind, e.cat ?? null, e.prio ?? null, e.who ?? null, String(e.text), e.ok === undefined ? null : (e.ok ? 1 : 0), e.note ?? null);
  }

  recent(kind, limit) { return this.q.recent.all(kind, limit); }

  searchJournal({ kinds, q = '', before = null, limit = 100 }) {
    const where = [`kind IN (${kinds.map(() => '?').join(',')})`], args = [...kinds];
    if (q) {
      where.push("(text LIKE ? ESCAPE '\\' OR IFNULL(who, '') LIKE ? ESCAPE '\\' OR IFNULL(note, '') LIKE ? ESCAPE '\\')");
      const like = '%' + q.replace(/[\\%_]/g, c => '\\' + c) + '%';
      args.push(like, like, like);
    }
    if (before) { where.push('id < ?'); args.push(before); }
    args.push(Math.max(1, Math.min(500, limit)));
    return this.db.prepare(`SELECT id, wall, t, kind, cat, prio, who, text, ok, note FROM journal WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`).all(...args);
  }

  // ---- Messwertarchiv ----
  // Läuft die Prozesszeit rückwärts (Neustart der Simulation), beginnt ein neuer Abschnitt.
  sample(t, data) {
    if (this.epoch === undefined) {
      const last = this.q.lastSample.get();
      this.epoch = last ? last.epoch : 1;
      this.lastT = last ? last.t : -Infinity;
    }
    if (t < this.lastT - 1) this.epoch++;
    this.lastT = t;
    this.q.addSample.run(Date.now(), this.epoch, t, JSON.stringify(data));
  }

  // Zeitreihen der letzten Stunden (Prozesszeit) im aktuellen Abschnitt, auf maxPoints ausgedünnt
  series(keys, fromT, toT, maxPoints = 480) {
    for (const k of keys) if (!KEY_RE.test(k)) throw new Error('Ungültiger Archivschlüssel');
    if (this.epoch === undefined) { const last = this.q.lastSample.get(); if (!last) return { t: [], series: Object.fromEntries(keys.map(k => [k, []])) }; this.epoch = last.epoch; this.lastT = last.t; }
    const cols = keys.map((k, i) => `json_extract(data, ?) AS c${i}`).join(', ');
    const rows = this.db.prepare(`SELECT t, ${cols} FROM samples WHERE epoch = ? AND t >= ? AND t <= ? ORDER BY t`)
      .all(...keys.map(k => `$."${k}"`), this.epoch, fromT, toT).map(r => [r.t, ...keys.map((k, i) => r['c' + i])]);
    const stride = Math.max(1, Math.ceil(rows.length / maxPoints));
    const out = { t: [], series: Object.fromEntries(keys.map(k => [k, []])) };
    for (let i = (rows.length - 1) % stride; i < rows.length; i += stride) {
      out.t.push(rows[i][0]);
      keys.forEach((k, j) => out.series[k].push(rows[i][j + 1]));
    }
    return out;
  }

  prune(days) { this.q.pruneSamples.run(Date.now() - days * 86400000); }
  sampleCount() { return this.db.prepare('SELECT COUNT(*) AS n FROM samples').get().n; }
  close() { this.db.close(); }
}
