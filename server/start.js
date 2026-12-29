// Startet den Leitsystemserver. Ohne weitere Angaben läuft der Stationssimulator im selben
// Programm mit; beide sprechen trotzdem über TCP (IEC 60870-5-104) miteinander.
//
// Umgebungsvariablen:
//   PORT, HOST            Adresse der Bedienoberfläche (Vorgabe 127.0.0.1:8080)
//   LEITSYSTEM_DB         Datenbankdatei (Vorgabe data/leitsystem.db)
//   LEITSYSTEM_ADMIN_PASSWORD  Kennwort des ersten Administrators (sonst wird eines erzeugt)
//   LEITSYSTEM_SIM=extern Stationssimulator läuft getrennt (npm run sim)
//   COOKIE_SECURE=1       Sitzungscookie nur über HTTPS (hinter einem TLS-Proxy)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Simulator } from '../sim/simulator.js';
import { Master } from './master.js';
import { TelecontrolProcess } from './telecontrol.js';
import { startServer } from './app.js';
import { STATIONS } from '../iec104/points.js';

const env = process.env;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dbFile = env.LEITSYSTEM_DB || path.join(root, 'data', 'leitsystem.db');
fs.mkdirSync(path.dirname(dbFile), { recursive: true });

let links, simUrl = env.SIM_URL || 'http://127.0.0.1:8104';
if (env.LEITSYSTEM_SIM === 'extern') {
  links = STATIONS.map(s => ({ station: s.id, ca: s.ca, host: '127.0.0.1', port: s.port }));
} else {
  const sim = await new Simulator().start({ httpPort: Number(env.SIM_HTTP_PORT) || 8104 });
  links = sim.links(); simUrl = `http://127.0.0.1:${sim.httpPort}`;
  console.log(`Stationssimulator: ${sim.stations.length} Unterstationen, IEC 104 auf den Ports ${sim.stations[0].port} bis ${sim.stations.at(-1).port}`);
}
const master = new Master(links).start();
// Erst starten, wenn das Prozessabbild vollständig ist (höchstens 10 Sekunden warten)
for (let i = 0; i < 100 && !master.complete; i++) await new Promise(r => setTimeout(r, 100));
const proc = new TelecontrolProcess(master, { simUrl });

const app = await startServer({
  process: proc, master, dbFile, port: Number(env.PORT) || 8080, host: env.HOST || '127.0.0.1',
  adminPassword: env.LEITSYSTEM_ADMIN_PASSWORD || null, secureCookie: env.COOKIE_SECURE === '1', log: console.error,
});
console.log(`Leitsystemserver: http://${env.HOST || '127.0.0.1'}:${app.port}  (Datenbank: ${dbFile})`);
if (app.first) {
  console.log('Erster Start: Administrator angelegt.');
  console.log(`  Benutzer: ${app.first.username}`);
  console.log(app.first.password ? `  Kennwort: ${app.first.password}   (wird nur jetzt angezeigt, bitte nach der Anmeldung ändern)` : '  Kennwort: wie in LEITSYSTEM_ADMIN_PASSWORD angegeben');
}
