// Netzmodell: fiktive Regelzone "Mitte" mit 380- und 220-kV-Ebene.
// Alle Namen, Anlagen und Kennwerte sind frei erfunden (Simulations- und Schulungsdaten).

export const SBASE = 100; // MVA

// Leitungsbeläge (typische Größenordnungen für Freileitungen)
const LINE_TYPES = {
  380: { r: 0.03, x: 0.26, b: 4.3e-6 },  // Ohm/km, Ohm/km, S/km
  220: { r: 0.07, x: 0.31, b: 2.8e-6 },
};

// x, y: Lage der Sammelschiene im Netzbild (viewBox 1180 x 730)
export const BUSES = [
  { id: 'NHF', name: 'Nordhafen', vn: 380, x: 190, y: 84, lab: 'l', load: 90, vSet: 1.05 },
  { id: 'WND', name: 'Windau', vn: 380, x: 710, y: 84, load: 90, vSet: 1.05 },
  { id: 'BRG', name: 'Bergheim', vn: 380, x: 450, y: 200, load: 700 },
  { id: 'KWL', name: 'Lindau', vn: 380, x: 900, y: 236, load: 250, vSet: 1.05 },
  { id: 'WTL', name: 'Westtal', vn: 380, x: 200, y: 340, lab: 'l', load: 900, vSet: 1.05 },
  { id: 'MST', name: 'Mittelstadt', vn: 380, x: 500, y: 352, lab: 'l', load: 1350, shuntMvar: 300 },
  { id: 'OST', name: 'Ostmark', vn: 380, x: 960, y: 440, load: 550, vSet: 1.05 },
  { id: 'SDK', name: 'Südkreuz', vn: 380, x: 350, y: 600, lab: 'l', load: 1150, vSet: 1.045, shuntMvar: 150 },
  { id: 'ALP', name: 'Alpsee', vn: 380, x: 800, y: 668, load: 130, vSet: 1.05 },
  { id: 'MS2', name: 'Mittelstadt 220', vn: 220, x: 700, y: 410, lab: 'l', load: 400 },
  { id: 'HGL', name: 'Hügelland', vn: 220, x: 750, y: 478, load: 270, vSet: 1.04 },
  { id: 'SD2', name: 'Südkreuz 220', vn: 220, x: 620, y: 536, load: 320 },
];

// Leitungen: km und thermische Grenzleistung (MVA) je Stromkreis
const LINES = [
  { id: 'L01', from: 'NHF', to: 'BRG', km: 95, rate: 1700, sys: 1 },
  { id: 'L02', from: 'NHF', to: 'BRG', km: 95, rate: 1700, sys: 2 },
  { id: 'L03', from: 'NHF', to: 'WTL', km: 135, rate: 1400 },
  { id: 'L04', from: 'WND', to: 'BRG', km: 110, rate: 1500 },
  { id: 'L05', from: 'WND', to: 'KWL', km: 100, rate: 1250 },
  { id: 'L06', from: 'BRG', to: 'MST', km: 80, rate: 1400, sys: 1 },
  { id: 'L07', from: 'BRG', to: 'MST', km: 80, rate: 1400, sys: 2 },
  { id: 'L08', from: 'KWL', to: 'MST', km: 145, rate: 1500 },
  { id: 'L09', from: 'KWL', to: 'OST', km: 90, rate: 1400 },
  { id: 'L10', from: 'WTL', to: 'MST', km: 150, rate: 1400 },
  { id: 'L11', from: 'WTL', to: 'SDK', km: 140, rate: 1400 },
  { id: 'L12', from: 'MST', to: 'SDK', km: 95, rate: 1400, sys: 1 },
  { id: 'L13', from: 'MST', to: 'SDK', km: 95, rate: 1400, sys: 2 },
  { id: 'L14', from: 'OST', to: 'ALP', km: 85, rate: 1700 },
  { id: 'L15', from: 'SDK', to: 'ALP', km: 125, rate: 1500 },
  { id: 'L16', from: 'MS2', to: 'HGL', km: 55, rate: 520 },
  { id: 'L17', from: 'HGL', to: 'SD2', km: 70, rate: 520 },
];

// Kuppeltransformatoren 380/220 kV: uk in %, Bemessungsleistung in MVA
const TRAFOS = [
  { id: 'T01', from: 'MST', to: 'MS2', sn: 600, uk: 14, sys: 1 },
  { id: 'T02', from: 'MST', to: 'MS2', sn: 600, uk: 14, sys: 2 },
  { id: 'T03', from: 'SDK', to: 'SD2', sn: 600, uk: 14, sys: 1 },
  { id: 'T04', from: 'SDK', to: 'SD2', sn: 600, uk: 14, sys: 2 },
];

export const UNITS = [
  { id: 'G_NHF', name: 'Windpark Nordhafen', short: 'Wind', type: 'wind', bus: 'NHF', pMax: 2000, pMin: 0 },
  { id: 'G_WND', name: 'Windpark Windau', short: 'Wind', type: 'wind', bus: 'WND', pMax: 1500, pMin: 0 },
  { id: 'G_SDK', name: 'PV-Cluster Südkreuz', short: 'PV', type: 'pv', bus: 'SDK', pMax: 1300, pMin: 0 },
  { id: 'G_HGL', name: 'PV-Cluster Hügelland', short: 'PV', type: 'pv', bus: 'HGL', pMax: 450, pMin: 0 },
  { id: 'G_WTL', name: 'Heizkraftwerk Westtal', short: 'HKW', type: 'thermal', bus: 'WTL', pMax: 1200, pMin: 300, merit: 1, slackRank: 2 },
  { id: 'G_KWL', name: 'GuD-Kraftwerk Lindau', short: 'GuD', type: 'thermal', bus: 'KWL', pMax: 1800, pMin: 0, merit: 2, slackRank: 3 },
  { id: 'G_ALP', name: 'Pumpspeicher Alpsee', short: 'PSW', type: 'storage', bus: 'ALP', pMax: 800, pMin: -800, merit: 3, slackRank: 1 },
  { id: 'TIE', name: 'Kuppelstelle Ostmark', short: 'Kuppel', type: 'tie', bus: 'OST', pMax: 3000, pMin: -3000, slackRank: 9 },
];

function buildBranches() {
  const vn = Object.fromEntries(BUSES.map(b => [b.id, b.vn]));
  const out = [];
  for (const l of LINES) {
    const t = LINE_TYPES[vn[l.from]];
    const zb = vn[l.from] ** 2 / SBASE;
    out.push({
      id: l.id, kind: 'line', from: l.from, to: l.to, vn: vn[l.from], km: l.km, sys: l.sys || 0,
      r: t.r * l.km / zb, x: t.x * l.km / zb, b: t.b * l.km * zb, rate: l.rate,
    });
  }
  for (const t of TRAFOS) {
    const x = (t.uk / 100) * SBASE / t.sn;
    out.push({ id: t.id, kind: 'trafo', from: t.from, to: t.to, vn: 380, r: x / 40, x, b: 0, rate: t.sn, sys: t.sys || 0 });
  }
  return out;
}

export const BRANCHES = buildBranches();



export const busById = Object.fromEntries(BUSES.map(b => [b.id, b]));
export const branchById = Object.fromEntries(BRANCHES.map(b => [b.id, b]));
export const unitById = Object.fromEntries(UNITS.map(u => [u.id, u]));

export function branchName(br) {
  const a = busById[br.from].name, b = busById[br.to].name;
  if (br.kind === 'trafo') return `Trafo ${br.id} ${a} 380/220${br.sys ? ' Nr. ' + br.sys : ''}`;
  return `${br.id} ${a} – ${b}${br.sys ? ' Sys. ' + br.sys : ''}`;
}

// Schaltfelder je Station. Jede Station hat eine Doppelsammelschiene (SS1, SS2) mit Kupplung.
// Geräte je Feld: Q1/Q2 Sammelschienentrenner, Q0 Leistungsschalter,
// bei Leitungsfeldern zusätzlich Q9 Abgangstrenner und Q8 Erdungstrenner.
function buildBays() {
  const bays = [], count = {};
  const next = st => { count[st] = (count[st] || 0) + 1; return count[st] % 2 === 1 ? 1 : 2; };
  for (const br of BRANCHES) for (const end of ['from', 'to']) {
    bays.push({ id: `${br.id}:${end}`, station: br[end], kind: br.kind, ref: br.id, end, bar: next(br[end]) });
  }
  for (const u of UNITS) bays.push({ id: 'U:' + u.id, station: u.bus, kind: 'unit', ref: u.id, bar: next(u.bus) });
  for (const b of BUSES) for (const n of [1, 2]) {
    bays.push({ id: `LD:${b.id}:${n}`, station: b.id, kind: 'load', ref: b.id, n, share: 0.5, bar: n });
  }
  for (const b of BUSES) bays.push({ id: 'K:' + b.id, station: b.id, kind: 'coupler', ref: b.id, bar: 0 });
  return bays;
}

export const BAYS = buildBays();
export const bayById = Object.fromEntries(BAYS.map(b => [b.id, b]));
export const baysOf = Object.fromEntries(BUSES.map(b => [b.id, BAYS.filter(x => x.station === b.id)]));

export function bayName(bay) {
  if (bay.kind === 'line' || bay.kind === 'trafo') return `Feld ${branchName(branchById[bay.ref])}`;
  if (bay.kind === 'unit') return `Feld ${unitById[bay.ref].name}`;
  if (bay.kind === 'load') return `Feld Umspanner ${bay.n} (Netzlast)`;
  return 'Kupplung';
}

export const LOAD_PF_TAN = 0.22; // Q/P der Lasten (cos phi ca. 0,98)

export const NET = { sbase: SBASE, buses: BUSES, branches: BRANCHES, units: UNITS, bays: BAYS };
