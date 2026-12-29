import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server/app.js';

const ADMIN_PW = 'test-admin-kennwort';

function client(base) {
  let cookie = '';
  const call = async (method, p, body, headers = {}) => {
    const r = await fetch(base + p, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { ...(method === 'POST' ? { 'content-type': 'application/json', 'x-requested-with': 'leitsystem' } : {}), ...(cookie ? { cookie } : {}), ...headers },
    });
    const sc = r.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: r.status, body: await r.json(), setCookie: sc };
  };
  return {
    get: p => call('GET', p), post: (p, b, h) => call('POST', p, b, h),
    rpc: (method, ...args) => call('POST', '/api/rpc', { method, args }).then(r => r.body),
    login: (username, password) => call('POST', '/api/login', { username, password }),
  };
}

test('Server: Anmeldung, Rollen, Befehlshoheit, Protokolle und Archiv', async () => {
  const app = await startServer({ port: 0, adminPassword: ADMIN_PW, tickMs: 50 });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    // Ohne Anmeldung gibt es keine Daten und keine Befehle
    const anon = client(base);
    assert.equal((await anon.get('/api/session')).status, 401);
    assert.equal((await anon.get('/api/stream')).status, 401);
    assert.equal((await anon.post('/api/rpc', { method: 'ackAll', args: [] })).status, 401);
    assert.equal((await anon.login('admin', 'falsch-falsch')).status, 401);
    assert.equal((await anon.login('gibtsnicht', 'falsch-falsch')).status, 401);

    const admin = client(base);
    const li = await admin.login('admin', ADMIN_PW);
    assert.equal(li.status, 200);
    assert.match(li.setCookie, /HttpOnly; SameSite=Strict/);
    assert.equal((await admin.get('/api/session')).body.user.role, 'admin');

    // Schreibende Aufrufe von fremden Seiten werden abgewiesen
    assert.equal((await admin.post('/api/rpc', { method: 'ackAll', args: [] }, { origin: 'http://boese.example' })).status, 403);
    assert.equal((await admin.post('/api/rpc', { method: 'ackAll', args: [] }, { 'x-requested-with': '' })).status, 403);

    // Benutzer anlegen
    const mk = (username, display, role) => admin.post('/api/users', { username, display, role, password: 'kennwort-' + username }).then(r => r.body);
    assert.ok((await mk('anna', 'Anna Schaltmeister', 'schalt')).ok);
    assert.ok((await mk('bernd', 'Bernd Netzführer', 'schalt')).ok);
    assert.ok((await mk('beo', 'Besucher', 'beobachter')).ok);
    assert.ok((await mk('tina', 'Tina Trainer', 'trainer')).ok);
    assert.equal((await mk('x', 'Zu kurz', 'schalt')).ok, false);
    assert.equal((await admin.post('/api/users', { username: 'kurz', display: 'Kurz', role: 'schalt', password: 'kurz' })).body.ok, false);
    assert.equal((await admin.post('/api/users', { username: 'admin', display: 'Administrator', role: 'beobachter' })).body.ok, false, 'letzter Administrator bleibt');

    const anna = client(base), bernd = client(base), beo = client(base), tina = client(base);
    for (const [c, n] of [[anna, 'anna'], [bernd, 'bernd'], [beo, 'beo'], [tina, 'tina']]) assert.equal((await c.login(n, 'kennwort-' + n)).status, 200);

    // Rollen: Beobachter und Trainer schalten nicht, Schaltingenieure spielen keine Störungen ein
    const sw = { kind: 'sw', bay: 'L12:from', dev: 'q0', close: false };
    assert.match((await beo.rpc('select', sw)).error, /Keine Berechtigung/);
    assert.match((await tina.rpc('select', sw)).error, /Keine Berechtigung/);
    assert.match((await anna.rpc('trainerLineFault', 'L08')).error, /Keine Berechtigung/);
    assert.match((await anna.rpc('setSpeed', 15)).error, /Keine Berechtigung/);
    assert.equal((await anna.get('/api/users')).status, 403);
    assert.equal((await anna.post('/api/users', { username: 'anna', display: 'Anna Schaltmeister', role: 'admin' })).status, 403);
    assert.equal((await anna.get('/api/archive/journal?kind=audit')).status, 400);

    // Ungültige Eingaben
    assert.equal((await anna.rpc('select', { kind: 'sw', bay: '__proto__', dev: 'q0', close: false })).ok, false);
    assert.equal((await anna.rpc('constructor')).ok, false);
    assert.equal((await anna.rpc('setUnit', 'G_NHF', 'hand', 'viel')).ok, false);

    // Befehlshoheit: nur eine Anwahl im System
    assert.ok((await anna.rpc('select', sw)).ok);
    assert.match((await bernd.rpc('select', { ...sw, bay: 'L13:from' })).error, /Befehlsgabe belegt: Anna Schaltmeister/);
    assert.match((await bernd.rpc('operate', true)).error, /gehört Anna/);
    assert.match((await bernd.rpc('cancel')).error, /gehört Anna/);
    assert.ok((await anna.rpc('operate', true)).ok);
    assert.equal(app.scada.process.topo.bays['L12:from'].q0, false);
    assert.equal(app.scada.switchLog[0].who, 'Anna Schaltmeister');

    // Schaltfolge gehört ihrem Bediener
    assert.ok((await anna.rpc('planSequence', 'isolate', 'L12')).ok);
    assert.match((await bernd.rpc('planSequence', 'isolate', 'L13')).error, /Anna Schaltmeister bearbeitet/);
    assert.match((await bernd.rpc('sequenceStep', true)).error, /gehört Anna/);
    while (!app.scada.sequence.done) assert.ok((await anna.rpc('sequenceStep', true)).ok);
    assert.ok((await anna.rpc('closeSequence')).ok);

    // Trainer spielt eine Störung ein, Schaltingenieur quittiert
    assert.ok((await tina.rpc('trainerLineFault', 'L08')).result);
    assert.ok(app.scada.lockout.has('L08'));
    assert.ok((await bernd.rpc('ack', 'trip:L08')).ok);
    assert.ok(!app.scada.lockout.has('L08'));
    assert.ok(app.scada.events.some(e => /QUITTIERT.*durch Bernd Netzführer/.test(e.text)));

    // Datenstrom: gemeinsamer Zustand, eigene Anwahl nur beim Besitzer
    const stream = async (c, cookieClient) => {
      const r = await fetch(base + '/api/stream', { headers: { cookie: cookieClient } });
      const reader = r.body.getReader(), dec = new TextDecoder();
      let buf = '';
      while (!buf.includes('\n\n')) buf += dec.decode((await reader.read()).value);
      reader.cancel();
      return JSON.parse(buf.split('\n\n')[0].replace(/^data: /, ''));
    };
    await anna.rpc('select', { ...sw, bay: 'L13:from' });
    const cookieOf = async n => (await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'leitsystem' }, body: JSON.stringify({ username: n, password: 'kennwort-' + n }) })).headers.get('set-cookie').split(';')[0];
    const sa = await stream(anna, await cookieOf('anna')), sb = await stream(beo, await cookieOf('beo'));
    assert.equal(sa.selection.action.bay, 'L13:from');
    assert.equal(sb.selection, null);
    assert.equal(sb.misc.busy.selection, 'Anna Schaltmeister');
    assert.ok(sb.snap.branches.L12 && sb.alarms.list && sb.n1.length && sb.lookahead.length === 25);
    assert.equal(sb.me.role, 'beobachter');
    await anna.rpc('cancel');

    // Journal und Zugriffsprotokoll
    const j = (await anna.get('/api/archive/journal?kind=switch')).body.rows;
    assert.ok(j.some(r => r.who === 'Anna Schaltmeister' && r.ok === 1));
    assert.ok((await anna.get('/api/archive/journal?q=' + encodeURIComponent('L08'))).body.rows.length > 0);
    assert.equal((await anna.get('/api/archive/journal?q=' + encodeURIComponent("%' OR 1=1 --"))).body.rows.length, 0);
    const au = (await admin.get('/api/archive/journal?kind=audit')).body.rows;
    assert.ok(au.some(r => r.text === 'Anmeldung fehlgeschlagen' && r.who === 'gibtsnicht'));
    assert.ok(au.some(r => r.text.startsWith('Benutzer angelegt: anna')));
    assert.ok(au.some(r => r.text.startsWith('Trainer: Leitungsfehler L08') && r.who === 'Tina Trainer'));
    assert.ok(!JSON.stringify(au).includes('kennwort-anna'), 'Kennwörter stehen nicht im Protokoll');

    // Messwertarchiv
    app.scada.setSpeed(15);
    await new Promise(r => setTimeout(r, 700));
    const s = (await beo.get('/api/archive/series?keys=f,load,ld|L09&hours=6')).body;
    assert.ok(s.t.length >= 3, 'Archivwerte vorhanden: ' + s.t.length);
    assert.ok(s.series.f.every(v => v > 49 && v < 51) && s.series.load.every(v => v > 1000) && s.series['ld|L09'].every(v => v >= 0));
    assert.notEqual((await beo.get("/api/archive/series?keys=" + encodeURIComponent("f');DROP TABLE samples;--"))).status, 200);
    assert.ok(app.store.sampleCount() > 0);

    // Kennwort ändern, Sperren beendet die Sitzung
    assert.equal((await beo.post('/api/password', { old: 'falsch', new: 'neues-kennwort-1' })).body.ok, false);
    assert.ok((await beo.post('/api/password', { old: 'kennwort-beo', new: 'neues-kennwort-1' })).body.ok);
    assert.ok((await admin.post('/api/users', { username: 'bernd', display: 'Bernd Netzführer', role: 'schalt', active: false })).body.ok);
    assert.equal((await bernd.get('/api/session')).status, 401);
    assert.equal((await client(base).login('bernd', 'kennwort-bernd')).status, 401);

    // Abmelden
    await anna.post('/api/logout', {});
    assert.equal((await anna.get('/api/session')).status, 401);

    // Fehlversuche werden gebremst
    const bad = client(base);
    for (let i = 0; i < 5; i++) await bad.login('tina', 'falsch-falsch-' + i);
    assert.match((await bad.login('tina', 'kennwort-tina')).body.error, /Zu viele Fehlversuche/);
  } finally {
    await app.close();
  }
});

test('Server: Protokolle, Sperren und Benutzer überstehen einen Neustart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leitsystem-'));
  const dbFile = path.join(dir, 'test.db');
  try {
    let app = await startServer({ port: 0, dbFile, adminPassword: ADMIN_PW, tickMs: 50 });
    assert.equal(app.first.username, 'admin');
    let c = client(`http://127.0.0.1:${app.port}`);
    await c.login('admin', ADMIN_PW);
    await c.rpc('trainerLineFault', 'L08');
    await c.rpc('select', { kind: 'sw', bay: 'L12:from', dev: 'q0', close: false });
    assert.ok((await c.rpc('operate', true)).ok);
    await app.close();

    app = await startServer({ port: 0, dbFile, adminPassword: 'anderes-kennwort-x', tickMs: 50 });
    assert.equal(app.first, null, 'kein zweiter Administrator');
    assert.ok(app.scada.lockout.has('L08'));
    assert.ok(app.scada.switchLog.some(e => e.who === 'Administrator' && /L12/.test(e.text)));
    assert.ok(app.scada.events.some(e => /Schutzauslösung|L08/.test(e.text)));
    c = client(`http://127.0.0.1:${app.port}`);
    assert.equal((await c.login('admin', ADMIN_PW)).status, 200);
    await app.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
