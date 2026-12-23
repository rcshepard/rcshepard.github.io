// Reading and writing lengths. Everything inside the app is metres.
export const UNITS = {
  m: { name: 'Metres', per: 1, digits: 3, suffix: ' m' },
  cm: { name: 'Centimetres', per: 0.01, digits: 1, suffix: ' cm' },
  mm: { name: 'Millimetres', per: 0.001, digits: 1, suffix: ' mm' },
  ft: { name: 'Feet and inches', per: 0.3048, suffix: "'" },
  in: { name: 'Inches', per: 0.0254, digits: 3, suffix: '"' },
};

const trim = (v, digits) => {
  const s = v.toFixed(digits);
  const t = s.includes('.') ? s.replace(/\.?0+$/, '') : s;
  return t === '-0' ? '0' : t;
};

const gcd = (a, b) => (b ? gcd(b, a % b) : a);

export function formatLength(v, unit = 'm') {
  if (!isFinite(v)) return '';
  if (unit === 'ft') {
    const neg = v < 0 ? '-' : '';
    let n = Math.round((Math.abs(v) / 0.0254) * 16); // sixteenths of an inch
    const ft = Math.floor(n / 192);
    n -= ft * 192;
    const inch = Math.floor(n / 16), num = n % 16, g = num ? gcd(num, 16) : 1;
    const frac = num ? `${num / g}/${16 / g}` : '';
    const ins = [inch || !frac ? String(inch) : '', frac].filter(Boolean).join(' ') + '"';
    return neg + (ft ? `${ft}'` + (n ? ' ' + ins : '') : ins);
  }
  const u = UNITS[unit];
  return trim(v / u.per, u.digits) + u.suffix;
}

export function formatArea(v, unit = 'm') {
  if (unit === 'ft') return trim(v / 0.09290304, 2) + ' ft²';
  if (unit === 'in') return trim(v / 0.00064516, 2) + ' in²';
  const u = UNITS[unit];
  return trim(v / (u.per * u.per), unit === 'm' ? 3 : 1) + u.suffix + '²';
}

export function formatVolume(v, unit = 'm') {
  if (unit === 'ft') return trim(v / 0.028316846592, 2) + ' ft³';
  if (unit === 'in') return trim(v / 1.6387064e-5, 2) + ' in³';
  const u = UNITS[unit];
  return trim(v / u.per ** 3, unit === 'm' ? 4 : 1) + u.suffix + '³';
}

export const formatAngle = (rad) => trim((rad * 180) / Math.PI, 1) + '°';

const NUM = '(?:\\d+\\s+\\d+\\/\\d+|\\d+\\/\\d+|\\d*\\.?\\d+)';
const number = (s) => {
  const m = s.trim().match(/^(?:(\d+)\s+)?(\d+)\/(\d+)$/);
  if (m) return (m[1] ? +m[1] : 0) + +m[2] / +m[3];
  return parseFloat(s);
};
const PER = { m: 1, cm: 0.01, mm: 0.001, km: 1000, ft: 0.3048, "'": 0.3048, '’': 0.3048, in: 0.0254, '"': 0.0254, '”': 0.0254, "''": 0.0254, yd: 0.9144 };

/** One length such as 3.2, 320cm, 5'6", 5' 6 1/2", 1/2". Returns metres or NaN. */
export function parseLength(text, unit = 'm') {
  let s = text.trim().toLowerCase().replace(/″/g, '"').replace(/′/g, "'");
  if (!s) return NaN;
  let sign = 1;
  if (s[0] === '-' || s[0] === '−') { sign = -1; s = s.slice(1).trim(); }
  if (s[0] === '+' || s[0] === '~') s = s.slice(1).trim();
  const plain = new RegExp(`^${NUM}$`);
  if (plain.test(s)) return sign * number(s) * UNITS[unit].per;
  const part = new RegExp(`^(${NUM})\\s*(mm|cm|km|m|ft|in|yd|''|'|’|"|”)\\s*-?\\s*`);
  let total = 0, last = '';
  while (s) {
    const m = s.match(part);
    if (m) {
      total += number(m[1]) * PER[m[2]];
      last = m[2];
      s = s.slice(m[0].length);
      continue;
    }
    // 5'6 means 5 feet 6 inches
    if (plain.test(s) && (last === "'" || last === 'ft' || last === '’')) { total += number(s) * 0.0254; s = ''; continue; }
    return NaN;
  }
  return sign * total;
}

/**
 * A list of lengths. A comma separates values; when only one value is expected, or a
 * semicolon is used, a comma is read as a decimal comma instead.
 */
export function parseLengths(text, unit = 'm', want = 2) {
  const s = text.trim();
  let parts;
  if (s.includes(';')) parts = s.split(';').map((p) => p.replace(',', '.'));
  else if (want === 1) parts = [s.replace(',', '.')];
  else parts = s.split(',');
  return parts.map((p) => (p.trim() ? parseLength(p, unit) : null));
}

export function parseAngle(text) {
  const s = text.trim().replace(/°|deg(rees)?/i, '').replace(',', '.');
  const slope = s.match(/^(-?[\d.]+)\s*:\s*([\d.]+)$/);
  if (slope) return Math.atan2(+slope[1], +slope[2]);
  return /^-?\d*\.?\d+$/.test(s) ? (parseFloat(s) * Math.PI) / 180 : NaN;
}

/** Spacing steps for grid lines and tape graduations, from fine to coarse. */
export function rulerSteps(unit) {
  if (unit === 'ft' || unit === 'in') return [0.0254 / 8, 0.0254, 0.3048, 3.048, 30.48, 304.8, 3048];
  return [0.001, 0.01, 0.1, 1, 10, 100, 1000];
}
