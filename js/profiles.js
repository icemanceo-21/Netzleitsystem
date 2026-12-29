// Zeitprofile für Last, Wind und PV. Alles sind reine Funktionen der Simulationszeit
// (Minuten seit Tagesbeginn des Starttags), damit Ist und Prognose reproduzierbar sind.
// Die Prognose kennt nur den glatten Verlauf, der Istwert enthält zusätzliche Schwankungen.

const LOAD_CURVE = [0.62, 0.58, 0.56, 0.55, 0.57, 0.63, 0.74, 0.86, 0.94, 0.96, 0.95, 0.96,
  0.97, 0.94, 0.92, 0.91, 0.93, 0.98, 1.0, 0.97, 0.9, 0.82, 0.74, 0.67];

const TAU = 2 * Math.PI;
const clamp01 = v => Math.max(0, Math.min(1, v));

export function loadForecast(tMin) {
  const h = ((tMin / 60) % 24 + 24) % 24;
  const i = Math.floor(h), f = h - i;
  const a = LOAD_CURVE[i], b = LOAD_CURVE[(i + 1) % 24];
  const s = (1 - Math.cos(Math.PI * f)) / 2;
  return a + (b - a) * s;
}

export function loadActual(tMin) {
  return loadForecast(tMin) * (1 + 0.018 * Math.sin(TAU * tMin / 83 + 1.3) + 0.012 * Math.sin(TAU * tMin / 29 + 0.4));
}

function pvClearSky(tMin) {
  const h = ((tMin / 60) % 24 + 24) % 24;
  if (h < 6.5 || h > 19.5) return 0;
  return Math.pow(Math.sin(Math.PI * (h - 6.5) / 13), 1.3);
}

export function pvForecast(tMin) { return 0.8 * pvClearSky(tMin); }

export function pvActual(tMin, k = 0) {
  const cloud = 0.8 + 0.12 * Math.sin(TAU * tMin / 170 + 2.1 + k) + 0.07 * Math.sin(TAU * tMin / 37 + k * 3);
  return clamp01(cloud * pvClearSky(tMin));
}

// k unterscheidet die Windparks (0 = Nordhafen/Offshore, 1 = Windau)
export function windForecast(tMin, k = 0) {
  const h = tMin / 60;
  const mean = k === 0 ? 0.6 : 0.48;
  return clamp01(mean + 0.3 * Math.sin(TAU * h / 31 + 0.6 + k * 0.5) + 0.14 * Math.sin(TAU * h / 11 + 2.0 + k * 1.1));
}

export function windActual(tMin, k = 0) {
  const gust = 0.06 * Math.sin(TAU * tMin / 97 + k * 2.2) + 0.035 * Math.sin(TAU * tMin / 23 + 1 + k);
  return clamp01(windForecast(tMin, k) + gust);
}

// Dargebot je Einheit als Anteil der installierten Leistung
export function resFactor(unit, tMin, forecast = false) {
  if (unit.type === 'wind') {
    const k = unit.id === 'G_NHF' ? 0 : 1;
    return forecast ? windForecast(tMin, k) : windActual(tMin, k);
  }
  if (unit.type === 'pv') {
    const k = unit.id === 'G_SDK' ? 0 : 1;
    return forecast ? pvForecast(tMin) : pvActual(tMin, k);
  }
  return 1;
}

export function loadFactor(tMin, forecast = false) {
  return forecast ? loadForecast(tMin) : loadActual(tMin);
}
