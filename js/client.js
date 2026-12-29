// Arbeitsplatz am Leitsystemserver. Bietet der Bedienoberfläche dieselbe Schnittstelle wie
// der Leitsystemkern (js/scada.js): Der Zustand kommt als Datenstrom vom Server, Bedien-
// handlungen gehen als Aufrufe dorthin. Geprüft und ausgeführt wird am Server.

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export async function api(path, body) {
  try {
    const r = await fetch(path, body === undefined ? { cache: 'no-store' }
      : { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'leitsystem' }, body: JSON.stringify(body) });
    const j = await r.json();
    if (r.status === 401 && path !== 'api/login' && path !== 'api/session') location.reload(); // Sitzung beendet
    return j;
  } catch {
    return { ok: false, error: 'Leitsystemserver nicht erreichbar.' };
  }
}

// Anmeldemaske; liefert, sobald eine Sitzung besteht
async function login(modal) {
  if ((await api('api/session')).ok) return;
  await new Promise(resolve => {
    modal.hidden = false;
    modal.innerHTML = `<form class="dlg login" autocomplete="on">
      <p class="eyebrow">Netzleitsystem Regelzone Mitte</p>
      <h2>Anmelden</h2>
      <label>Benutzername<input id="li-user" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
      <label>Kennwort<input id="li-pass" name="password" type="password" autocomplete="current-password" required></label>
      <p class="form-error" id="li-error" role="alert" hidden></p>
      <div class="dlg-foot"><button class="btn primary" type="submit">Anmelden</button></div></form>`;
    const form = modal.querySelector('form'), err = modal.querySelector('#li-error');
    modal.querySelector('#li-user').focus();
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const btn = form.querySelector('button');
      btn.disabled = true;
      const r = await api('api/login', { username: form.username.value, password: form.password.value });
      btn.disabled = false;
      if (r.ok) { modal.hidden = true; modal.innerHTML = ''; resolve(); return; }
      err.hidden = false; err.textContent = r.error || 'Anmeldung nicht möglich.';
      form.password.value = ''; form.password.focus();
    });
  });
}

export class ScadaClient {
  static async connect(modal, onUpdate) {
    await login(modal);
    const c = new ScadaClient(onUpdate);
    await c.ready;
    return c;
  }

  constructor() {
    this.server = true;
    this.onUpdate = () => {};
    this.connected = false;
    this.lockout = new Set();
    this.events = []; this.switchLog = [];
    this.selection = null; this.sequence = null;
    this.speed = 1; this.misc = { busy: {}, online: [] };
    this._alarms = { list: [], counts: { 1: 0, 2: 0, 3: 0, unacked: 0 } };
    this.alarms = { list: () => this._alarms.list, counts: () => this._alarms.counts };
    const self = this;
    this.process = {
      get randomFaults() { return !!self.misc.randomFaults; },
      set randomFaults(on) { self.rpc('setRandomFaults', !!on); },
      setLink: (station, up) => self.rpc('setLink', station, !!up),
    };
    this.ready = new Promise(resolve => { this._ready = resolve; });
    this.es = new EventSource('api/stream');
    this.es.onopen = () => { this.connected = true; };
    this.es.onerror = () => {
      this.connected = false;
      this.onUpdate();
      // Sitzung beendet (abgemeldet, gesperrt, abgelaufen): zurück zur Anmeldung
      fetch('api/session', { cache: 'no-store' }).then(r => { if (r.status === 401) location.reload(); }).catch(() => {});
    };
    this.es.onmessage = e => this.apply(JSON.parse(e.data));
  }

  apply(m) {
    this.connected = true;
    for (const k of ['snap', 'n1', 'lookahead', 'events', 'switchLog', 'selection', 'sequence']) if (k in m) this[k] = m[k];
    if (m.alarms) this._alarms = m.alarms;
    if (m.me) this.user = m.me;
    if (m.misc) { this.misc = m.misc; this.speed = m.misc.speed; this.lockout = new Set(m.misc.lockout); this.telecontrol = m.misc.telecontrol; }
    if (this.snap && this.n1 && this.lookahead && this.user) this._ready();
    this.onUpdate();
  }

  can(perm) { return !!this.user && this.user.perms.includes(perm); }

  rpc(method, ...args) { return api('api/rpc', { method, args }); }

  tick() { /* der Kern läuft am Server */ }
  setSpeed(v) { return this.rpc('setSpeed', v); }
  ack(key) { return this.rpc('ack', key); }
  ackAll() { return this.rpc('ackAll'); }
  select(action) { return this.rpc('select', action); }
  cancel() { return this.rpc('cancel'); }
  operate(override) { return this.rpc('operate', !!override); }
  planSequence(kind, id, n) { return this.rpc('planSequence', kind, id, n ?? null); }
  sequenceStep(override) { return this.rpc('sequenceStep', !!override); }
  sequenceAuto(on) { return this.rpc('sequenceAuto', !!on); }
  closeSequence() { return this.rpc('closeSequence'); }
  setUnit(id, mode, setpoint) { return this.rpc('setUnit', id, mode, mode === 'hand' && isFinite(setpoint) ? setpoint : null); }
  trainerLineFault(id) { return this.rpc('trainerLineFault', id || null).then(r => r.ok ? (r.result || null) : r); }
  trainerUnitTrip(id) { return this.rpc('trainerUnitTrip', id).then(r => r.ok ? !!r.result : r); }
  trainerBusFault(st, n) { return this.rpc('trainerBusFault', st, n).then(r => r.ok ? !!r.result : r); }
  trainerStorm() { return this.rpc('trainerStorm'); }

  async logout() { await api('api/logout', {}); location.reload(); }
}

// Dialog „Kennwort ändern“
export function passwordDialog(modal, done) {
  modal.hidden = false;
  modal.innerHTML = `<form class="dlg login">
    <h2>Kennwort ändern</h2>
    <label>Bisheriges Kennwort<input name="old" type="password" autocomplete="current-password" required></label>
    <label>Neues Kennwort (mindestens 10 Zeichen)<input name="neu" type="password" autocomplete="new-password" minlength="10" required></label>
    <label>Neues Kennwort wiederholen<input name="neu2" type="password" autocomplete="new-password" required></label>
    <p class="form-error" role="alert" hidden></p>
    <div class="dlg-foot"><button class="btn" type="button" data-close>Abbrechen</button><button class="btn primary" type="submit">Kennwort ändern</button></div></form>`;
  const form = modal.querySelector('form'), err = form.querySelector('.form-error');
  const close = () => { modal.hidden = true; modal.innerHTML = ''; };
  form.old.focus();
  form.querySelector('[data-close]').addEventListener('click', close);
  form.addEventListener('submit', async e => {
    e.preventDefault();
    let msg = form.neu.value !== form.neu2.value ? 'Die beiden neuen Kennwörter stimmen nicht überein.' : null;
    if (!msg) { const r = await api('api/password', { old: form.old.value, new: form.neu.value }); if (r.ok) { close(); done(); return; } msg = r.error; }
    err.hidden = false; err.textContent = msg;
  });
}

export { esc };
