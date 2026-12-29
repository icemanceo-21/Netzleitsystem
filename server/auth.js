// Anmeldung, Sitzungen und Rollen des Leitsystemservers.

import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);

export const ROLES = {
  beobachter: { name: 'Beobachter', perms: [] },
  schalt: { name: 'Schaltingenieur', perms: ['operate'] },
  trainer: { name: 'Trainer', perms: ['trainer'] },
  admin: { name: 'Administrator', perms: ['operate', 'trainer', 'users'] },
};
export const can = (role, perm) => !!ROLES[role] && ROLES[role].perms.includes(perm);

export const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;
export const MIN_PASSWORD = 10;
const IDLE_MS = 8 * 3600e3, MAX_MS = 12 * 3600e3;
const DUMMY = { salt: crypto.randomBytes(16).toString('hex'), hash: crypto.randomBytes(64).toString('hex') };

export async function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = (await scrypt(password.normalize('NFKC'), salt, 64)).toString('hex');
  return { salt, hash };
}

async function verify(password, rec) {
  const got = await scrypt(String(password).normalize('NFKC'), rec.salt, 64);
  return crypto.timingSafeEqual(got, Buffer.from(rec.hash, 'hex'));
}

export function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < MIN_PASSWORD) return `Das Kennwort braucht mindestens ${MIN_PASSWORD} Zeichen.`;
  if (pw.length > 200) return 'Das Kennwort ist zu lang.';
  return null;
}

export class Auth {
  constructor(store) {
    this.store = store;
    this.sessions = new Map(); // SHA-256 des Tokens -> Sitzung
    this.fails = new Map();    // Benutzername -> { n, until }
  }

  // Beim ersten Start gibt es noch keinen Benutzer: Administrator anlegen
  async bootstrap(password) {
    if (this.store.userCount() > 0) return null;
    const generated = !password;
    const pw = password || crypto.randomBytes(12).toString('base64url');
    const err = checkPassword(pw);
    if (err) throw new Error('Kennwort für den ersten Administrator: ' + err);
    this.store.putUser({ username: 'admin', display: 'Administrator', role: 'admin', active: true, ...(await hashPassword(pw)) });
    return { username: 'admin', password: generated ? pw : null };
  }

  async login(username, password) {
    username = String(username || '').trim().toLowerCase();
    const f = this.fails.get(username);
    if (f && f.until > Date.now()) return { ok: false, error: `Zu viele Fehlversuche. Bitte ${Math.ceil((f.until - Date.now()) / 1000)} Sekunden warten.`, username };
    const rec = USERNAME_RE.test(username) ? this.store.user(username) : null;
    const good = await verify(password, rec || DUMMY) && !!rec && !!rec.active; // auch ohne Benutzer rechnen: gleiche Antwortzeit
    if (!good) {
      const n = (f ? f.n : 0) + 1;
      this.fails.set(username, { n, until: n >= 5 ? Date.now() + Math.min(900, 30 * 2 ** (n - 5)) * 1000 : 0 });
      if (this.fails.size > 5000) this.fails.clear();
      return { ok: false, error: 'Benutzername oder Kennwort ist falsch.', username };
    }
    this.fails.delete(username);
    this.store.touchLogin(username);
    const token = crypto.randomBytes(32).toString('base64url');
    this.sessions.set(this.key(token), { username, created: Date.now(), seen: Date.now() });
    return { ok: true, token, username };
  }

  key(token) { return crypto.createHash('sha256').update(String(token)).digest('hex'); }

  // Liefert den Benutzer zur Sitzung; Rolle und Sperre werden bei jeder Anfrage neu gelesen
  session(token) {
    if (!token) return null;
    const k = this.key(token), s = this.sessions.get(k);
    if (!s) return null;
    const now = Date.now();
    if (now - s.seen > IDLE_MS || now - s.created > MAX_MS) { this.sessions.delete(k); return null; }
    const rec = this.store.user(s.username);
    if (!rec || !rec.active) { this.sessions.delete(k); return null; }
    s.seen = now;
    return { username: rec.username, display: rec.display, role: rec.role, roleName: ROLES[rec.role].name, perms: ROLES[rec.role].perms };
  }

  logout(token) { if (token) this.sessions.delete(this.key(token)); }

  dropSessions(username, exceptToken = null) {
    const keep = exceptToken ? this.key(exceptToken) : null;
    for (const [k, s] of this.sessions) if (s.username === username && k !== keep) this.sessions.delete(k);
  }

  async changePassword(username, oldPw, newPw, token) {
    const rec = this.store.user(username);
    if (!rec || !(await verify(oldPw, rec))) return { ok: false, error: 'Das bisherige Kennwort ist falsch.' };
    const err = checkPassword(newPw);
    if (err) return { ok: false, error: err };
    this.store.putUser({ ...rec, ...(await hashPassword(newPw)) });
    this.dropSessions(username, token);
    return { ok: true };
  }

  // Benutzer anlegen oder ändern (nur Administrator)
  async saveUser({ username, display, role, password, active }, actor) {
    username = String(username || '').trim().toLowerCase();
    display = String(display || '').trim();
    if (!USERNAME_RE.test(username)) return { ok: false, error: 'Benutzername: 3 bis 32 Zeichen aus Kleinbuchstaben, Ziffern, Punkt, Bindestrich oder Unterstrich.' };
    if (!display || display.length > 60) return { ok: false, error: 'Bitte einen Anzeigenamen mit höchstens 60 Zeichen angeben.' };
    if (!ROLES[role]) return { ok: false, error: 'Unbekannte Rolle.' };
    const old = this.store.user(username);
    if (!old && !password) return { ok: false, error: 'Für einen neuen Benutzer ist ein Kennwort nötig.' };
    if (password) { const err = checkPassword(password); if (err) return { ok: false, error: err }; }
    const clash = this.store.users().find(u => u.username !== username && u.display.toLowerCase() === display.toLowerCase());
    if (clash) return { ok: false, error: 'Dieser Anzeigename ist bereits vergeben.' };
    active = active !== false;
    const losesAdmin = old && old.role === 'admin' && old.active && (role !== 'admin' || !active);
    if (losesAdmin && (username === actor || this.store.activeAdmins() <= 1)) return { ok: false, error: 'Es muss mindestens ein aktiver Administrator bleiben; das eigene Konto lässt sich nicht herabstufen.' };
    const cred = password ? await hashPassword(password) : { salt: old.salt, hash: old.hash };
    this.store.putUser({ username, display, role, active, created: old ? old.created : Date.now(), ...cred });
    if (old && (password || !active || role !== old.role)) this.dropSessions(username);
    return { ok: true, created: !old, username };
  }
}
