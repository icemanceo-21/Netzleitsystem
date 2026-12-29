// Leitsystemserver: Der Leitsystemkern läuft hier einmal zentral. Die Arbeitsplätze melden
// sich an, erhalten den Systemzustand als Datenstrom und setzen Bedienhandlungen als
// Aufrufe ab. Rollen werden am Server geprüft, alle Handlungen werden protokolliert.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NET, bayById, busById, unitById, branchById } from '../js/network.js';
import { devicesOf } from '../js/topology.js';
import { Scada } from '../js/scada.js';
import { describeAction } from '../js/switching.js';
import { Store } from './store.js';
import { Auth, ROLES, can } from './auth.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const STATIC = /^\/(index\.html|style\.css|js\/[a-z0-9_-]+\.js)$/i;
const COOKIE = 'ls_session';
const SAMPLE_EVERY_MIN = 5;   // Archivraster in Prozessminuten
const SEQ_SPEEDS = [0, 1, 5, 15];
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

class Fail extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const need = (cond, msg) => { if (!cond) throw new Fail(400, msg); };
const str = v => { need(typeof v === 'string' && v.length <= 80, 'Ungültiges Argument'); return v; };

export async function startServer({
  process: proc = null, master = null, dbFile = ':memory:', port = 8080, host = '127.0.0.1',
  adminPassword = null, tickMs = 1000, archiveDays = 90, secureCookie = false, log = () => {},
} = {}) {
  const store = new Store(dbFile);
  const auth = new Auth(store);
  const first = await auth.bootstrap(adminPassword);
  const scada = new Scada({ operator: 'System', process: proc });

  // ---- Zustand aus der Datenbank übernehmen ----
  const persisted = new WeakSet();
  const startEvent = scada.events.slice();
  scada.events = [...startEvent, ...store.recent('event', 300)];
  scada.switchLog = store.recent('switch', 150).map(e => ({ ...e, ok: !!e.ok, note: e.note || '' }));
  for (const e of scada.events) if (!startEvent.includes(e)) persisted.add(e);
  for (const e of scada.switchLog) persisted.add(e);
  for (const id of store.get('lockout', [])) scada.lockout.add(id);

  const audit = (who, text, ok = true, note = null) => store.journal('audit', { t: scada.process.tMin, who, text, ok, note });

  function persist() {
    for (const [kind, list] of [['event', scada.events], ['switch', scada.switchLog]]) {
      const fresh = [];
      for (const e of list) { if (persisted.has(e)) break; fresh.push(e); }
      for (const e of fresh.reverse()) { store.journal(kind, e); persisted.add(e); }
    }
    const lock = JSON.stringify([...scada.lockout]);
    if (lock !== persist.lock) { store.set('lockout', JSON.parse(lock)); persist.lock = lock; }
  }

  // ---- Messwertarchiv ----
  let lastSampleT = -Infinity, lastPrune = 0;
  function sample() {
    const s = scada.snap, t = s.tMin;
    if (t >= lastSampleT && t - lastSampleT < SAMPLE_EVERY_MIN) return;
    lastSampleT = t;
    const r1 = v => Math.round(v * 10) / 10;
    const d = { f: Math.round(s.freq * 1000) / 1000, load: r1(s.totals.load), gen: r1(s.totals.gen), res: r1(s.totals.res), exchange: r1(s.totals.exchange), losses: r1(s.totals.losses), lost: r1(s.totals.lostLoad) };
    for (const br of NET.branches) { const b = s.branches[br.id]; d['ld|' + br.id] = r1(b.loading); d['p|' + br.id] = r1(b.pFrom); }
    for (const b of NET.buses) { const m = s.st[b.id].main; d['u|' + b.id] = m.energized ? r1(m.v * b.vn) : 0; }
    for (const u of NET.units) d['g|' + u.id] = r1(s.unitP[u.id] || 0);
    store.sample(t, d);
    if (Date.now() - lastPrune > 3600e3) { lastPrune = Date.now(); store.prune(archiveDays); }
  }

  // ---- Datenstrom an die Arbeitsplätze ----
  const clients = new Set(); // { res, user, sent }
  const lastSeen = new Map(); // Anzeigename -> Zeitpunkt der letzten Verbindung

  function commonParts() {
    const sel = scada.selection, q = scada.sequence;
    return {
      snap: JSON.stringify(scada.snap),
      n1: JSON.stringify(scada.n1),
      lookahead: JSON.stringify(scada.lookahead),
      alarms: JSON.stringify({ list: scada.alarms.list(), counts: scada.alarms.counts() }),
      events: JSON.stringify(scada.events.slice(0, 200)),
      switchLog: JSON.stringify(scada.switchLog.slice(0, 100)),
      misc: JSON.stringify({
        speed: scada.speed, lockout: [...scada.lockout], randomFaults: !!scada.process.randomFaults,
        label: scada.process.label || 'eingebauter Simulator', telecontrol: !!master,
        busy: { selection: sel ? sel.owner : null, sequence: q && !q.done ? { owner: q.owner, title: q.title } : null },
        online: [...new Set([...clients].map(c => c.user.display))].sort(),
      }),
    };
  }

  function privateParts(user) {
    const sel = scada.selection, q = scada.sequence;
    return {
      selection: JSON.stringify(sel && sel.owner === user.display
        ? { action: sel.action, check: { blocked: sel.check.blocked, warnings: sel.check.warnings, after: sel.check.after }, remaining: sel.remaining, busy: !!sel.busy, owner: sel.owner } : null),
      sequence: JSON.stringify(q && q.owner === user.display ? q : null),
      me: JSON.stringify(user),
    };
  }

  function broadcast() {
    if (!clients.size) return;
    const common = commonParts();
    for (const c of clients) {
      const user = auth.session(c.token);
      if (!user) { c.res.end(); clients.delete(c); continue; } // abgemeldet, gesperrt oder abgelaufen
      c.user = user;
      lastSeen.set(user.display, Date.now());
      const parts = { ...common, ...privateParts(user) };
      const out = [];
      for (const k in parts) if (c.sent[k] !== parts[k]) { c.sent[k] = parts[k]; out.push(JSON.stringify(k) + ':' + parts[k]); }
      if (out.length) c.res.write(`data: {${out.join(',')}}\n\n`); else c.res.write(': ok\n\n');
    }
  }

  // Eine geplante Schaltfolge darf andere nicht blockieren, wenn ihr Bediener nicht mehr verbunden ist
  function releaseOrphans() {
    const q = scada.sequence;
    if (q && !q.busy && !q.auto && Date.now() - (lastSeen.get(q.owner) || 0) > 60000) {
      scada.log('Schaltung', `Schaltfolge freigegeben, ${q.owner} ist nicht mehr verbunden: ${q.title}`, 2);
      scada.sequence = null;
    }
  }

  let ticking = false;
  const timer = setInterval(() => {
    if (ticking) return;
    ticking = true;
    try { scada.tick(tickMs / 1000); releaseOrphans(); persist(); sample(); broadcast(); }
    catch (e) { log('Fehler im Zyklus: ' + (e.stack || e)); }
    ticking = false;
  }, tickMs);

  // ---- Bedienhandlungen ----
  const bayArg = (bay, dev) => { str(bay); str(dev); need(bayById[bay] && devicesOf(bayById[bay]).includes(dev), 'Unbekanntes Schaltgerät'); };
  const station = id => { need(typeof id === 'string' && busById[id], 'Unbekannte Station'); return id; };
  const SEQ_KINDS = { isolate: id => branchById[id], restore: id => branchById[id], transfer: id => bayById[id], clear: id => busById[id], couple: id => busById[id], normalize: id => busById[id] };

  // Name -> [Berechtigung, Funktion(Bediener, ...Argumente), Text für das Zugriffsprotokoll]
  const RPC = {
    ack: ['operate', (u, key) => { scada.ack(str(key), u.display); return { ok: true }; }, null],
    ackAll: ['operate', u => { scada.ackAll(u.display); return { ok: true }; }, () => 'Alle Meldungen quittiert'],
    select: ['operate', (u, a) => {
      need(a && a.kind === 'sw' && typeof a.close === 'boolean', 'Ungültige Schalthandlung'); bayArg(a.bay, a.dev);
      return scada.select({ kind: 'sw', bay: a.bay, dev: a.dev, close: a.close }, u.display);
    }, null],
    cancel: ['operate', u => scada.cancel(u.display), null],
    operate: ['operate', (u, override) => scada.operate(override === true, u.display),
      () => scada.selection ? 'Schaltbefehl: ' + describeAction(scada.selection.action) : 'Schaltbefehl ohne Anwahl'],
    planSequence: ['operate', (u, kind, id, n) => {
      need(typeof kind === 'string' && Object.hasOwn(SEQ_KINDS, kind) && typeof id === 'string' && SEQ_KINDS[kind](id), 'Unbekannte Schaltfolge');
      if (kind === 'clear') need(n === 1 || n === 2, 'Unbekannte Sammelschiene');
      return scada.planSequence(kind, id, n, u.display);
    }, (kind, id, n) => `Schaltfolge geplant: ${kind} ${id}${n ? ' SS' + n : ''}`],
    sequenceStep: ['operate', (u, override) => scada.sequenceStep(override === true, u.display), null],
    sequenceAuto: ['operate', (u, on) => scada.sequenceAuto(on === true, u.display), on => `Schaltfolge: automatischer Ablauf ${on ? 'ein' : 'aus'}`],
    closeSequence: ['operate', u => scada.closeSequence(u.role === 'admin' ? undefined : u.display), null],
    setUnit: ['operate', (u, id, mode, setpoint) => {
      need(typeof id === 'string' && unitById[id] && unitById[id].type !== 'tie', 'Unbekannte Einheit');
      need(mode === 'hand' || mode === 'auto', 'Unbekannte Betriebsart');
      if (mode === 'hand') need(typeof setpoint === 'number' && isFinite(setpoint), 'Bitte zuerst einen Sollwert in MW eintragen.');
      return scada.setUnit(id, mode, mode === "hand" ? setpoint : undefined, u.display);
    }, null],
    setSpeed: ['trainer', (u, v) => { need(SEQ_SPEEDS.includes(v), 'Ungültige Geschwindigkeit'); scada.setSpeed(v); return { ok: true }; }, v => `Simulationsgeschwindigkeit ${v} min/s`],
    trainerLineFault: ['trainer', (u, id) => { if (id !== null) need(typeof id === 'string' && branchById[id] && branchById[id].kind === 'line', 'Unbekannte Leitung'); return { ok: true, result: scada.trainerLineFault(id) }; }, id => `Trainer: Leitungsfehler ${id || 'zufällig'}`],
    trainerUnitTrip: ['trainer', (u, id) => { need(typeof id === 'string' && unitById[id], 'Unbekannte Einheit'); return { ok: true, result: scada.trainerUnitTrip(id) }; }, id => `Trainer: Ausfall ${id}`],
    trainerBusFault: ['trainer', (u, st, n) => { station(st); need(n === 1 || n === 2, 'Unbekannte Sammelschiene'); return { ok: true, result: scada.trainerBusFault(st, n) }; }, (st, n) => `Trainer: Sammelschienenfehler ${st} SS${n}`],
    trainerStorm: ['trainer', () => { scada.trainerStorm(); return { ok: true }; }, () => 'Trainer: Sturmfront'],
    setRandomFaults: ['trainer', (u, on) => { scada.process.randomFaults = on === true; return { ok: true }; }, on => `Trainer: zufällige Leitungsfehler ${on ? 'ein' : 'aus'}`],
    setLink: ['trainer', async (u, st, up) => { station(st); need(typeof scada.process.setLink === 'function', 'Ohne Fernwirkanbindung nicht möglich'); return await scada.process.setLink(st, up === true); }, (st, up) => `Trainer: Fernwirkverbindung ${st} ${up ? 'wiederhergestellt' : 'unterbrochen'}`],
  };

  // ---- HTTP ----
  const send = (res, code, body, headers = {}) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
    res.end(JSON.stringify(body));
  };
  const readBody = req => new Promise((resolve, reject) => {
    let b = '';
    req.on('data', d => { b += d; if (b.length > 20000) { reject(new Fail(413, 'Anfrage zu groß')); req.destroy(); } });
    req.on('end', () => { try { const j = JSON.parse(b || '{}'); if (!j || typeof j !== 'object') throw 0; resolve(j); } catch { reject(new Fail(400, 'Ungültiges JSON')); } });
    req.on('error', () => reject(new Fail(400, 'Übertragungsfehler')));
  });
  const tokenOf = req => {
    for (const part of String(req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
    }
    return null;
  };
  const cookie = (token, maxAge) => `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secureCookie ? '; Secure' : ''}`;
  // Schreibende Aufrufe nur von der eigenen Oberfläche (Schutz vor fremden Webseiten)
  const sameOrigin = req => {
    if (req.headers['x-requested-with'] !== 'leitsystem') return false;
    if (!String(req.headers['content-type'] || '').startsWith('application/json')) return false;
    const o = req.headers.origin;
    if (!o) return true;
    try { return new URL(o).host === req.headers.host; } catch { return false; }
  };
  const ipOf = req => req.socket.remoteAddress || '';

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://x');
    const p = url.pathname;
    try {
      if (req.method === 'GET' && !p.startsWith('/api/')) {
        const f = p === '/' ? '/index.html' : p;
        if (!STATIC.test(f)) return send(res, 404, { ok: false, error: 'Nicht gefunden' });
        let data = await fs.promises.readFile(path.join(ROOT, f));
        if (f === '/index.html') data = Buffer.from(data.toString('utf8').replace('<head>', '<head>\n<meta name="leitsystem-mode" content="server">'));
        res.writeHead(200, { 'content-type': MIME[path.extname(f)], 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': CSP });
        return res.end(data);
      }
      if (req.method !== 'GET' && req.method !== 'POST') throw new Fail(405, 'Methode nicht erlaubt');
      if (req.method === 'POST' && !sameOrigin(req)) throw new Fail(403, 'Aufruf nicht zulässig');
      const token = tokenOf(req);

      if (req.method === 'POST' && p === '/api/login') {
        const b = await readBody(req);
        const r = await auth.login(b.username, b.password);
        audit(String(r.username).slice(0, 40), r.ok ? 'Anmeldung' : 'Anmeldung fehlgeschlagen', r.ok, ipOf(req));
        if (!r.ok) return send(res, 401, { ok: false, error: r.error });
        return send(res, 200, { ok: true }, { 'set-cookie': cookie(r.token, 12 * 3600) });
      }

      const user = auth.session(token);
      if (!user) throw new Fail(401, 'Nicht angemeldet');
      const allow = perm => { if (!can(user.role, perm)) throw new Fail(403, `Keine Berechtigung (Rolle ${user.roleName}).`); };

      if (req.method === 'GET') {
        if (p === '/api/session') return send(res, 200, { ok: true, user });
        if (p === '/api/stream') {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
          const c = { res, token, user, sent: {} };
          clients.add(c);
          req.on('close', () => clients.delete(c));
          lastSeen.set(user.display, Date.now());
          broadcast();
          return;
        }
        if (p === '/api/archive/series') {
          const keys = String(url.searchParams.get('keys') || '').split(',').filter(Boolean).slice(0, 4);
          const hours = Math.max(1, Math.min(24 * 30, Number(url.searchParams.get('hours')) || 6));
          need(keys.length > 0, 'Kein Archivschlüssel');
          const now = scada.process.tMin;
          return send(res, 200, { ok: true, now, ...store.series(keys, now - hours * 60, now) });
        }
        if (p === '/api/archive/journal') {
          const kind = url.searchParams.get('kind') || 'alle';
          const allowed = user.role === 'admin' ? ['event', 'switch', 'audit'] : ['event', 'switch'];
          const kinds = kind === 'alle' ? allowed : allowed.filter(k => k === kind);
          need(kinds.length > 0, 'Dieses Protokoll ist für die Rolle nicht freigegeben');
          const rows = store.searchJournal({ kinds, q: String(url.searchParams.get('q') || '').slice(0, 80), before: Number(url.searchParams.get('before')) || null, limit: 100 });
          return send(res, 200, { ok: true, rows });
        }
        if (p === '/api/telecontrol') {
          return send(res, 200, master
            ? { ok: true, links: master.links.map(l => ({ station: l.station, ca: l.ca, host: l.host, port: l.port, up: l.up, interrogated: l.gi, rxI: l.rxI, txI: l.txI })), telegrams: master.telegrams.slice(-80), points: master.image.size }
            : { ok: true, links: null });
        }
        if (p === '/api/users') { allow('users'); return send(res, 200, { ok: true, users: store.users(), roles: Object.fromEntries(Object.entries(ROLES).map(([k, v]) => [k, v.name])) }); }
        throw new Fail(404, 'Nicht gefunden');
      }

      const b = await readBody(req);
      if (p === '/api/logout') {
        auth.logout(token); audit(user.username, 'Abmeldung');
        return send(res, 200, { ok: true }, { 'set-cookie': cookie('', 0) });
      }
      if (p === '/api/password') {
        const r = await auth.changePassword(user.username, b.old, b.new, token);
        audit(user.username, 'Kennwort geändert', r.ok);
        return send(res, 200, r);
      }
      if (p === '/api/users') {
        allow('users');
        const r = await auth.saveUser(b, user.username);
        audit(user.username, `Benutzer ${r.created ? 'angelegt' : 'geändert'}: ${String(b.username).slice(0, 40)} (Rolle ${ROLES[b.role]?.name || '?'}, ${b.active === false ? 'gesperrt' : 'aktiv'}${b.password ? ', Kennwort gesetzt' : ''})`, r.ok, r.ok ? null : r.error);
        return send(res, 200, r);
      }
      if (p === '/api/rpc') {
        const def = typeof b.method === 'string' && Object.hasOwn(RPC, b.method) ? RPC[b.method] : null;
        if (!def) throw new Fail(404, 'Unbekannter Aufruf');
        allow(def[0]);
        lastSeen.set(user.display, Date.now());
        const args = Array.isArray(b.args) ? b.args.slice(0, 4) : [];
        const text = def[2] ? def[2](...args) : null; // vor der Ausführung bilden: danach ist die Anwahl weg
        let r;
        try { r = await def[1](user, ...args); }
        finally { persist(); }
        r = r || { ok: true };
        if (text) audit(user.display, text, r.ok !== false, r.ok === false ? r.error : null);
        broadcast();
        return send(res, 200, r);
      }
      throw new Fail(404, 'Nicht gefunden');
    } catch (e) {
      if (e instanceof Fail) return send(res, e.code, { ok: false, error: e.message });
      log('Fehler bei ' + p + ': ' + (e.stack || e));
      if (!res.headersSent) send(res, 500, { ok: false, error: 'Interner Fehler' });
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });

  return {
    scada, store, auth, server, first, port: server.address().port,
    async close() {
      clearInterval(timer);
      for (const c of clients) c.res.end();
      persist();
      await new Promise(r => { server.close(r); server.closeAllConnections?.(); });
      store.close();
    },
  };
}
