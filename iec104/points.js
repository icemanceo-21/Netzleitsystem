// Datenpunktliste der Fernwirkanbindung: gemeinsame Projektierung von Leitsystem und
// Stationen. Jede Station ist eine Unterstation mit eigener Verbindung und eigener
// gemeinsamer Adresse (CA). Objektadressen (IOA) je Feld i = 1..n der Station:
//
//   100*i + g          Stellungsmeldung Schaltgerät (Doppelmeldung), g: Q0=0, Q1=1, Q2=2, Q8=8, Q9=9
//   20000 + 100*i + g  Schaltbefehl (Doppelbefehl, Anwahl und Ausführung)
//   30000 + 100*i + m  Messwert, m: 1 = P (MW), 2 = Q (Mvar), 3 = verfügbare Leistung, 4 = Sollwert-Rückmeldung
//   39001, 39002       Spannung SS1, SS2 (kV); 39003 Frequenz (Hz)
//   40000 + 100*i + 1  Schutzauslösung des Felds (Einzelmeldung)
//   49001, 49002       Sammelschienenschutz SS1, SS2
//   42000 + 100*i + 1  Einheit im Handbetrieb (Einzelmeldung)
//   50000 + 100*i      Sollwertbefehl Wirkleistung (MW)
//   51000 + 100*i      Befehl "Fahrplanbetrieb" (Einzelbefehl)

import { BUSES, baysOf, unitById } from '../js/network.js';
import { devicesOf } from '../js/topology.js';
import { T } from './codec.js';

export const BASE_PORT = 2404;
export const TIME_BASE = Date.UTC(2027, 0, 4); // Simulationszeit 0 = Montag, 00:00 UTC

export const simTimeToDate = tMin => new Date(TIME_BASE + Math.round(tMin * 60000));
export const dateToSimTime = d => (d.getTime() - TIME_BASE) / 60000;

export const STATIONS = BUSES.map((b, i) => ({ id: b.id, name: b.name, ca: i + 1, port: BASE_PORT + i }));
export const stationById = Object.fromEntries(STATIONS.map(s => [s.id, s]));

const DEV = { q0: 0, q1: 1, q2: 2, q8: 8, q9: 9 };

function build() {
  const points = [], commands = [];
  for (const st of STATIONS) {
    baysOf[st.id].forEach((bay, idx) => {
      const i = idx + 1, base = 100 * i;
      for (const dev of devicesOf(bay)) {
        points.push({ key: `sw|${bay.id}|${dev}`, station: st.id, ca: st.ca, ioa: base + DEV[dev], kind: 'dp' });
        commands.push({ key: `sw|${bay.id}|${dev}`, station: st.id, ca: st.ca, ioa: 20000 + base + DEV[dev], type: T.C_DC_NA_1, kind: 'sw', bay: bay.id, dev });
      }
      if (bay.kind === 'coupler') return;
      points.push({ key: `p|${bay.id}`, station: st.id, ca: st.ca, ioa: 30000 + base + 1, kind: 'me' });
      if (bay.kind !== 'unit') points.push({ key: `q|${bay.id}`, station: st.id, ca: st.ca, ioa: 30000 + base + 2, kind: 'me' });
      if (bay.kind === 'line' || bay.kind === 'trafo') points.push({ key: `trip|${bay.id}`, station: st.id, ca: st.ca, ioa: 40000 + base + 1, kind: 'sp' });
      if (bay.kind === 'unit') {
        const u = unitById[bay.ref];
        if (u.type === 'tie') return;
        points.push({ key: `trip|${bay.id}`, station: st.id, ca: st.ca, ioa: 40000 + base + 1, kind: 'sp' });
        if (u.type === 'wind' || u.type === 'pv') points.push({ key: `avail|${bay.id}`, station: st.id, ca: st.ca, ioa: 30000 + base + 3, kind: 'me' });
        points.push({ key: `sp|${bay.id}`, station: st.id, ca: st.ca, ioa: 30000 + base + 4, kind: 'me' });
        points.push({ key: `hand|${bay.id}`, station: st.id, ca: st.ca, ioa: 42000 + base + 1, kind: 'sp' });
        commands.push({ key: `set|${u.id}`, station: st.id, ca: st.ca, ioa: 50000 + base, type: T.C_SE_NC_1, kind: 'set', unit: u.id });
        commands.push({ key: `auto|${u.id}`, station: st.id, ca: st.ca, ioa: 51000 + base, type: T.C_SC_NA_1, kind: 'auto', unit: u.id });
      }
    });
    for (const n of [1, 2]) {
      points.push({ key: `u|${st.id}|${n}`, station: st.id, ca: st.ca, ioa: 39000 + n, kind: 'me' });
      points.push({ key: `bbtrip|${st.id}|${n}`, station: st.id, ca: st.ca, ioa: 49000 + n, kind: 'sp' });
    }
    points.push({ key: `f|${st.id}`, station: st.id, ca: st.ca, ioa: 39003, kind: 'me' });
  }
  return { points, commands };
}

const built = build();
export const POINTS = built.points;
export const COMMANDS = built.commands;
export const pointByKey = Object.fromEntries(POINTS.map(p => [p.key, p]));
export const pointByAddr = Object.fromEntries(POINTS.map(p => [`${p.ca}:${p.ioa}`, p]));
export const commandByKey = Object.fromEntries(COMMANDS.map(c => [c.key, c]));
export const commandByAddr = Object.fromEntries(COMMANDS.map(c => [`${c.ca}:${c.type}:${c.ioa}`, c]));
export const pointsOf = Object.fromEntries(STATIONS.map(s => [s.id, POINTS.filter(p => p.station === s.id)]));
