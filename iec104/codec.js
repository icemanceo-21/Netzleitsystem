// IEC 60870-5-104: Kodierung und Dekodierung von APCI-Rahmen und ASDUs.
// Umfang: die Typkennungen, die Leitsystem und Stationssimulator benötigen.
// Feste Parameter nach Norm: COT 2 Oktette, gemeinsame Adresse 2 Oktette, IOA 3 Oktette.

export const T = {
  M_SP_NA_1: 1, M_DP_NA_1: 3, M_ME_NC_1: 13, M_SP_TB_1: 30, M_DP_TB_1: 31, M_ME_TF_1: 36,
  C_SC_NA_1: 45, C_DC_NA_1: 46, C_SE_NC_1: 50, M_EI_NA_1: 70, C_IC_NA_1: 100, C_CS_NA_1: 103,
};
export const TYPE_NAME = Object.fromEntries(Object.entries(T).map(([k, v]) => [v, k]));

export const COT = {
  PERIODIC: 1, SPONTANEOUS: 3, INITIALIZED: 4, REQUEST: 5, ACTIVATION: 6, ACT_CON: 7,
  DEACTIVATION: 8, DEACT_CON: 9, ACT_TERM: 10, RETURN_REMOTE: 11, INTERROGATED: 20,
  UNKNOWN_TYPE: 44, UNKNOWN_COT: 45, UNKNOWN_CA: 46, UNKNOWN_IOA: 47,
};
export const COT_NAME = { 1: 'zyklisch', 3: 'spontan', 4: 'initialisiert', 5: 'Abfrage', 6: 'Aktivierung', 7: 'Bestätigung', 8: 'Abbruch', 9: 'Abbruch bestätigt', 10: 'Beendigung', 11: 'Rückmeldung Fernbefehl', 20: 'Generalabfrage', 44: 'unbekannte Typkennung', 45: 'unbekannte Ursache', 46: 'unbekannte Stationsadresse', 47: 'unbekannte Objektadresse' };

export const U = { STARTDT_ACT: 0x07, STARTDT_CON: 0x0b, STOPDT_ACT: 0x13, STOPDT_CON: 0x23, TESTFR_ACT: 0x43, TESTFR_CON: 0x83 };
export const DPI = { INTERMEDIATE: 0, OFF: 1, ON: 2, BAD: 3 };
export const QUALITY_INVALID = 0x80;

const SIZE = { 1: 1, 3: 1, 13: 5, 30: 8, 31: 8, 36: 12, 45: 1, 46: 1, 50: 5, 70: 1, 100: 1, 103: 7 };
const WITH_TIME = { 30: 1, 31: 1, 36: 5, 103: 0 }; // Offset des Zeitstempels im Element

export function maxObjects(type) {
  return Math.floor((249 - 6) / (3 + SIZE[type]));
}

// CP56Time2a, hier durchgehend UTC
export function encodeCp56(date, buf, off) {
  const ms = date.getUTCSeconds() * 1000 + date.getUTCMilliseconds();
  buf.writeUInt16LE(ms, off);
  buf[off + 2] = date.getUTCMinutes() & 0x3f;
  buf[off + 3] = date.getUTCHours() & 0x1f;
  buf[off + 4] = (date.getUTCDate() & 0x1f) | ((((date.getUTCDay() + 6) % 7) + 1) << 5);
  buf[off + 5] = (date.getUTCMonth() + 1) & 0x0f;
  buf[off + 6] = (date.getUTCFullYear() - 2000) & 0x7f;
}

export function decodeCp56(buf, off) {
  const ms = buf.readUInt16LE(off);
  return new Date(Date.UTC(2000 + (buf[off + 6] & 0x7f), (buf[off + 5] & 0x0f) - 1, buf[off + 4] & 0x1f,
    buf[off + 3] & 0x1f, buf[off + 2] & 0x3f, Math.floor(ms / 1000), ms % 1000));
}

// asdu: { type, cot, neg, test, oa, ca, objects: [{ ioa, value, quality, time, select }] }
export function encodeAsdu(a) {
  const size = SIZE[a.type];
  if (!size) throw new Error('Typkennung nicht unterstützt: ' + a.type);
  const n = a.objects.length;
  if (n < 1 || n > maxObjects(a.type)) throw new Error('Unzulässige Objektanzahl: ' + n);
  const buf = Buffer.alloc(6 + n * (3 + size));
  buf[0] = a.type;
  buf[1] = n; // SQ = 0
  buf[2] = (a.cot & 0x3f) | (a.neg ? 0x40 : 0) | (a.test ? 0x80 : 0);
  buf[3] = a.oa || 0;
  buf.writeUInt16LE(a.ca, 4);
  let o = 6;
  for (const ob of a.objects) {
    buf.writeUIntLE(ob.ioa, o, 3); o += 3;
    const q = ob.quality || 0;
    switch (a.type) {
      case 1: case 30: buf[o] = (ob.value ? 1 : 0) | (q & 0xf0); break;
      case 3: case 31: buf[o] = (ob.value & 0x03) | (q & 0xf0); break;
      case 13: case 36: buf.writeFloatLE(ob.value, o); buf[o + 4] = q; break;
      case 45: buf[o] = (ob.value ? 1 : 0) | (ob.select ? 0x80 : 0); break;
      case 46: buf[o] = (ob.value & 0x03) | (ob.select ? 0x80 : 0); break;
      case 50: buf.writeFloatLE(ob.value, o); buf[o + 4] = ob.select ? 0x80 : 0; break;
      case 70: case 100: buf[o] = ob.value & 0xff; break;
      case 103: break;
    }
    if (a.type in WITH_TIME) encodeCp56(ob.time || new Date(0), buf, o + WITH_TIME[a.type]);
    o += size;
  }
  return buf;
}

export function decodeAsdu(buf) {
  if (buf.length < 6) throw new Error('ASDU zu kurz');
  const type = buf[0], size = SIZE[type];
  const sq = !!(buf[1] & 0x80), n = buf[1] & 0x7f;
  const a = { type, cot: buf[2] & 0x3f, neg: !!(buf[2] & 0x40), test: !!(buf[2] & 0x80), oa: buf[3], ca: buf.readUInt16LE(4), objects: [] };
  if (!size) { a.unsupported = true; return a; }
  const need = sq ? 3 + n * size : n * (3 + size);
  if (buf.length < 6 + need) throw new Error('ASDU-Länge passt nicht zur Objektanzahl');
  let o = 6, ioa = 0;
  for (let i = 0; i < n; i++) {
    if (!sq || i === 0) { ioa = buf.readUIntLE(o, 3); o += 3; } else ioa++;
    const ob = { ioa };
    switch (type) {
      case 1: case 30: ob.value = buf[o] & 1; ob.quality = buf[o] & 0xf0; break;
      case 3: case 31: ob.value = buf[o] & 3; ob.quality = buf[o] & 0xf0; break;
      case 13: case 36: ob.value = buf.readFloatLE(o); ob.quality = buf[o + 4]; break;
      case 45: ob.value = buf[o] & 1; ob.select = !!(buf[o] & 0x80); break;
      case 46: ob.value = buf[o] & 3; ob.select = !!(buf[o] & 0x80); break;
      case 50: ob.value = buf.readFloatLE(o); ob.select = !!(buf[o + 4] & 0x80); break;
      case 70: case 100: ob.value = buf[o]; break;
    }
    if (type in WITH_TIME) ob.time = decodeCp56(buf, o + WITH_TIME[type]);
    a.objects.push(ob);
    o += size;
  }
  return a;
}

// ---- APCI ----
export function iFrame(ns, nr, asdu) {
  const b = Buffer.alloc(6 + asdu.length);
  b[0] = 0x68; b[1] = 4 + asdu.length;
  b.writeUInt16LE((ns << 1) & 0xffff, 2);
  b.writeUInt16LE((nr << 1) & 0xffff, 4);
  asdu.copy(b, 6);
  return b;
}
export function sFrame(nr) {
  const b = Buffer.from([0x68, 4, 0x01, 0, 0, 0]);
  b.writeUInt16LE((nr << 1) & 0xffff, 4);
  return b;
}
export function uFrame(code) {
  return Buffer.from([0x68, 4, code, 0, 0, 0]);
}

// Zerlegt den TCP-Datenstrom in Rahmen
export class FrameParser {
  constructor() { this.buf = Buffer.alloc(0); }
  push(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    const out = [];
    while (this.buf.length >= 2) {
      if (this.buf[0] !== 0x68) throw new Error('Startzeichen 0x68 erwartet');
      const len = this.buf[1];
      if (len < 4 || len > 253) throw new Error('Unzulässige APDU-Länge ' + len);
      if (this.buf.length < 2 + len) break;
      const f = this.buf.subarray(2, 2 + len);
      this.buf = this.buf.subarray(2 + len);
      const c1 = f[0];
      if ((c1 & 1) === 0) out.push({ kind: 'I', ns: f.readUInt16LE(0) >> 1, nr: f.readUInt16LE(2) >> 1, asdu: Buffer.from(f.subarray(4)) });
      else if ((c1 & 3) === 1) out.push({ kind: 'S', nr: f.readUInt16LE(2) >> 1 });
      else out.push({ kind: 'U', code: c1 });
    }
    return out;
  }
}

export function describeAsdu(a) {
  const o = a.objects[0];
  let v = '';
  if (o) {
    if (a.type === 3 || a.type === 31) v = ['Zwischenstellung', 'AUS', 'EIN', 'gestört'][o.value];
    else if (a.type === 46) v = (o.select ? 'Anwahl ' : 'Ausführung ') + (o.value === 2 ? 'EIN' : 'AUS');
    else if (a.type === 45) v = (o.select ? 'Anwahl ' : 'Ausführung ') + (o.value ? 'EIN' : 'AUS');
    else if (a.type === 13 || a.type === 36 || a.type === 50) v = o.value.toFixed(1);
    else if (a.type === 1 || a.type === 30) v = o.value ? 'kommt' : 'geht';
    else if (a.type === 100) v = 'QOI ' + o.value;
  }
  return `${TYPE_NAME[a.type] || 'Typ ' + a.type} · ${COT_NAME[a.cot] || 'COT ' + a.cot}${a.neg ? ' NEGATIV' : ''} · CA ${a.ca}` +
    (o ? ` · IOA ${o.ioa}${v ? ' = ' + v : ''}${a.objects.length > 1 ? ` (+${a.objects.length - 1} weitere)` : ''}` : '');
}
