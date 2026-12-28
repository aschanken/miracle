/* viz.js: charts for Miracle artifacts. One global, `viz`. No dependencies, no network, no storage.
 *
 *   var c = viz.chart(el, { type: 'bar', data: rows, x: 'month', y: 'sales', title: 'Sales doubled in May' });
 *   c.update(newRows);  c.update({ highlight: 'May' });  c.destroy();
 *   viz.chart(el, { type: 'line', data: 'weights', x: 'date', y: 'kg' });   // a dataset name follows hub.data.on
 *
 * x is the dimension (category, date), y is the measure (one field or several), series splits rows by a field.
 * Colours, fonts and corners come from the page's CSS tokens: --paper --card --ink --muted --line --accent
 * --accent-2 --good --warn --bad --s1..--s6 --body --head --mono --radius. Any that are missing get a fallback.
 * Full spec: references/spec.md in the miracle-dataviz skill.
 */
(function (root) {
'use strict';
const NS = 'http://www.w3.org/2000/svg', doc = root.document;
const TYPES = {}, ALIAS = {}, LIVE = new Set();
let DEFAULTS = {}, uid = 0;

// ---------------------------------------------------------------- helpers
const isNum = v => typeof v === 'number' && isFinite(v);
const num = v => {
  if (isNum(v)) return v;
  if (typeof v === 'string') { const t = v.trim().replace(/[$€£,%\s]/g, ''); if (t !== '' && isFinite(+t)) return +t; }
  return null;
};
const arr = v => v == null ? [] : Array.isArray(v) ? v : [v];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const uniq = a => Array.from(new Set(a));
const sum = a => a.reduce((t, v) => t + (v || 0), 0);
const r1 = v => Math.round(v * 10) / 10;
const str = v => v == null ? '' : String(v);
const pretty = name => { const t = str(name).replace(/[_-]+/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1); };
function extent(a) { let lo = Infinity, hi = -Infinity; a.forEach(v => { if (v == null) return; if (v < lo) lo = v; if (v > hi) hi = v; }); return lo > hi ? [0, 1] : [lo, hi]; }
function quantile(sorted, q) { const p = (sorted.length - 1) * q, i = Math.floor(p), b = sorted[i + 1]; return sorted[i] + ((b === undefined ? sorted[i] : b) - sorted[i]) * (p - i); }
function merge(a, b) {
  const out = Object.assign({}, a);
  for (const k in b) {
    const v = b[k], o = out[k];
    out[k] = v && o && k !== 'data' && typeof v === 'object' && typeof o === 'object' && !Array.isArray(v) && !Array.isArray(o) ? merge(o, v) : v;
  }
  return out;
}
// HTML and SVG builders. Text always goes in as a text node, never as markup.
function setAttrs(n, a) { for (const k in a) { const v = a[k]; if (v == null || v === false) continue; if (k === 'text') n.textContent = str(v); else n.setAttribute(k, v === true ? '' : str(v)); } return n; }
function H(tag, a, kids) { const n = setAttrs(doc.createElement(tag), a || {}); arr(kids).forEach(k => k && n.appendChild(k)); return n; }
// A text's own colour goes on as a style: the stylesheet's rule for text would beat a fill attribute.
function S(parent, tag, a) { const n = setAttrs(doc.createElementNS(NS, tag), a || {}); if (tag === 'text' && a && a.fill) n.style.fill = a.fill; if (parent) parent.appendChild(n); return n; }

// A mistake in the spec. It is drawn in place of the chart, naming the field, and never reaches the console.
function VizError(field, msg) { this.field = field; this.message = msg; }
const fail = (field, msg) => { throw new VizError(field, msg); };

// ---------------------------------------------------------------- colour
const colorCache = {}; let cctx;
function rgb(css) {
  css = str(css).trim();
  if (colorCache[css]) return colorCache[css];
  let out = null, m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(css);
  if (m) {
    let x = m[1]; if (x.length === 3) x = x[0] + x[0] + x[1] + x[1] + x[2] + x[2];
    out = [0, 2, 4].map(i => parseInt(x.slice(i, i + 2), 16));
  } else if ((m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(css))) {
    out = [1, 2, 3].map(i => Math.round(+m[i]));
  } else {
    // Anything else the browser understands (oklch, hsl, color-mix, names) is painted once and read back.
    try {
      if (!cctx) { const cv = doc.createElement('canvas'); cv.width = cv.height = 1; cctx = cv.getContext('2d', { willReadFrequently: true }); }
      cctx.clearRect(0, 0, 1, 1); cctx.fillStyle = '#000'; cctx.fillStyle = css; cctx.fillRect(0, 0, 1, 1);
      out = Array.from(cctx.getImageData(0, 0, 1, 1).data.slice(0, 3));
    } catch (e) { out = [0, 0, 0]; }
  }
  return (colorCache[css] = out);
}
const hex = c => '#' + c.map(v => (v < 16 ? '0' : '') + v.toString(16)).join('');
const lin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
const lum = c => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
function contrast(a, b) { const x = lum(rgb(a)), y = lum(rgb(b)); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
function toLab(c) {
  const l = c.map(lin);
  const L = Math.cbrt(0.4122214708 * l[0] + 0.5363325363 * l[1] + 0.0514459929 * l[2]);
  const M = Math.cbrt(0.2119034982 * l[0] + 0.6806995451 * l[1] + 0.1073969566 * l[2]);
  const Z = Math.cbrt(0.0883024619 * l[0] + 0.2817188376 * l[1] + 0.6299787005 * l[2]);
  return [0.2104542553 * L + 0.793617785 * M - 0.0040720468 * Z, 1.9779984951 * L - 2.428592205 * M + 0.4505937099 * Z, 0.0259040371 * L + 0.7827717662 * M - 0.808675766 * Z];
}
function fromLab(o) {
  const L = Math.pow(o[0] + 0.3963377774 * o[1] + 0.2158037573 * o[2], 3);
  const M = Math.pow(o[0] - 0.1055613458 * o[1] - 0.0638541728 * o[2], 3);
  const Z = Math.pow(o[0] - 0.0894841775 * o[1] - 1.291485548 * o[2], 3);
  return [4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * Z, -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * Z, -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * Z]
    .map(v => Math.round(clamp(v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055, 0, 1) * 255));
}
// Mix in OKLab so a midpoint keeps its strength. t = 0 gives a, t = 1 gives b.
function mix(a, b, t) { const x = toLab(rgb(a)), y = toLab(rgb(b)); return hex(fromLab(x.map((v, i) => v + (y[i] - v) * t))); }
// The readable text colour on top of a fill.
const onFill = (c, fill) => contrast(c.th.ink, fill) >= contrast(c.th.ground, fill) ? c.th.ink : c.th.ground;

// ---------------------------------------------------------------- theme: the page's tokens, with fallbacks
const FALLBACK = {
  light: { s: ['#2f6fde', '#d9541e', '#16876a', '#a23b92', '#8a6a00', '#55607a'], accent: '#2456d6', accent2: '#b4380f', good: '#16794a', warn: '#8a5a00', bad: '#b42318' },
  dark: { s: ['#76adff', '#ff9a5c', '#4fd1a5', '#e792d8', '#eccb52', '#a9b4c8'], accent: '#8ab8ff', accent2: '#ffab7a', good: '#7ee2a8', warn: '#ffd166', bad: '#ff9c9c' },
};
function px(v) { const n = parseFloat(v); return !isFinite(n) ? null : /r?em\s*$/.test(v) ? n * 16 : n; }
function readTheme(el) {
  const cs = root.getComputedStyle(el), get = n => cs.getPropertyValue(n).trim();
  // The ground is whatever is actually painted behind the chart: gaps and text halos are drawn in it.
  let ground = '', n = el;
  while (n && n.nodeType === 1 && !ground) { const bg = root.getComputedStyle(n).backgroundColor; if (bg && !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(bg)) ground = bg; n = n.parentNode; }
  ground = hex(rgb(ground || get('--paper') || '#ffffff'));
  const col = (name, fb) => { const v = get(name); return hex(rgb(v || fb)); };
  const ink = col('--ink', cs.color || '#1b1b1f'), dark = lum(rgb(ground)) < 0.2, fb = FALLBACK[dark ? 'dark' : 'light'];
  const body = get('--body') || cs.fontFamily || 'system-ui, sans-serif';
  const th = {
    ground, ink, dark, paper: col('--paper', ground), card: col('--card', ground),
    muted: col('--muted', mix(ink, ground, 0.4)), line: col('--line', mix(ink, ground, 0.82)),
    accent: col('--accent', fb.accent), accent2: col('--accent-2', get('--accent2') || fb.accent2),
    good: col('--good', fb.good), warn: col('--warn', fb.warn), bad: col('--bad', fb.bad),
    s: fb.s.map((c, i) => col('--s' + (i + 1), c)),
    body, head: get('--head') || body, mono: get('--mono') || 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    radius: px(get('--radius')), css: {},
  };
  th.dim = mix(th.muted, ground, 0.55);   // marks that are context, not the point
  STYLE_KEYS.forEach(k => { const v = get('--viz-' + k.replace(/[A-Z]/g, m => '-' + m.toLowerCase())); if (v) th.css[k] = isFinite(+v) ? +v : v.replace(/^["']|["']$/g, ''); });
  return th;
}
// Style hooks. Each can be set per chart (spec.style), for every chart (viz.defaults({style})) or from CSS
// as --viz-<name> (camelCase becomes kebab-case: --viz-line-width).
const STYLE = {
  corner: null,        // px radius on the data end of bars and on cells; null follows --radius, capped at 6
  stroke: 0,           // outline width on filled marks
  strokeColor: 'ink',  // outline colour: a token name or any CSS colour
  lineWidth: 2.5,      // line and slope stroke
  curve: 'linear',     // linear | smooth | step
  dots: 'auto',        // auto | none | filled | hollow : markers on lines
  texture: 'solid',    // solid | hatch | dots | cross : how filled marks are painted
  fillOpacity: null,   // areas and bubbles; null picks per type
  grid: 'lines',       // lines | dashed | dots | none
  axis: 'line',        // line | none : the baseline rule
  gap: 0.28,           // share of a band left empty between bars
  offset: 0,           // px: a hard shadow under bars and cells, drawn in strokeColor
  blend: 'normal',     // mix-blend-mode on marks: multiply gives overprint
  font: 'body',        // body | head | mono | any font-family: labels inside the plot
  cell: 'square',      // square | round : waffle and calendar cells
};
const STYLE_KEYS = Object.keys(STYLE);
function tokenColor(th, v) {
  if (v == null || v === '') return null;
  v = str(v).trim();
  const m = /^(?:var\(--)?(s[1-6]|ink|muted|line|accent|accent-?2|good|warn|bad|paper|card|ground|dim)\)?$/.exec(v);
  if (m) { const k = m[1].replace('-', ''); return k[0] === 's' && k.length === 2 ? th.s[+k[1] - 1] : th[k]; }
  return hex(rgb(v));
}

// ---------------------------------------------------------------- numbers and dates
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const sep = s => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
function parseFormat(f) {
  if (!f || typeof f !== 'string') return f || {};
  const o = {}; let m;
  if ((m = /^[$€£¥]/.exec(f))) o.prefix = m[0];
  if (/pct/.test(f)) { o.scale = 100; o.suffix = '%'; } else if (/%/.test(f)) o.suffix = '%';
  if ((m = /\.(\d)/.exec(f))) o.decimals = +m[1];
  if (/full/.test(f)) o.compact = false; else if (/compact/.test(f)) o.compact = true;
  if (/year/.test(f)) { o.plain = true; o.compact = false; }
  return o;
}
// '$' '%' 'pct' '.1' 'full' 'compact' 'year', combined freely ('$.2', 'pct.1'), an object, or a function.
function formatter(f, unit) {
  if (typeof f === 'function') return v => v == null ? '–' : str(f(v));
  const o = parseFormat(f), tail = (o.suffix || '') + (unit && !o.suffix ? (/^[%°]/.test(unit) ? '' : ' ') + unit : '');
  return (v, bare) => {
    if (v == null || !isFinite(v)) return '–';
    const n = v * (o.scale || 1), a = Math.abs(n); let body;
    const big = o.compact === false ? 0 : a >= (o.compact ? 1e3 : 1e4) ? (a >= 1e12 ? 1e12 : a >= 1e9 ? 1e9 : a >= 1e6 ? 1e6 : 1e3) : 0;
    const fix = (x, d) => { let s = x.toFixed(d); if (o.decimals == null && d) s = s.replace(/\.?0+$/, ''); return s; };
    if (a >= 1e15 && o.compact !== false) { const e = Math.floor(Math.log10(a)); body = fix(a / Math.pow(10, e), o.decimals != null ? o.decimals : 2) + '\u00D710' + str(e).replace(/\d/g, d => '\u2070\u00B9\u00B2\u00B3\u2074\u2075\u2076\u2077\u2078\u2079'[d]); }
    else if (big) { const x = a / big; body = fix(x, o.decimals != null ? o.decimals : x >= 100 ? 0 : x >= 10 ? 1 : 2) + { 1e3: 'k', 1e6: 'M', 1e9: 'B', 1e12: 'T' }[big]; }
    else if (a > 0 && a < 1 && o.decimals == null) body = str(+a.toPrecision(2));
    else { body = fix(a, o.decimals != null ? o.decimals : Number.isInteger(a) || a >= 1000 ? 0 : a >= 100 ? 1 : 2); if (!o.plain) { const p = body.split('.'); p[0] = sep(p[0]); body = p.join('.'); } }
    return (n < 0 ? '\u2212' : '') + (o.prefix || '') + body + (bare ? (o.suffix || '') : tail);
  };
}
// ISO dates and date-times, 'YYYY-MM', 'YYYY-Qn', Date objects. Date-only strings are local days, not UTC.
function toDate(v, loose) {
  if (v instanceof Date) return isNaN(v) ? null : v;
  if (isNum(v)) return !loose ? null : v > 1e11 ? new Date(v) : v > 1e9 ? new Date(v * 1000) : v >= 1000 && v < 3000 ? new Date(v, 0, 1) : null;
  if (typeof v !== 'string') return null;
  let m = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(v.trim());
  if (m) { if (m[7]) { const d = new Date(v.trim().replace(' ', 'T')); return isNaN(d) ? null : d; } return new Date(+m[1], +m[2] - 1, +(m[3] || 1), +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)); }
  if ((m = /^(\d{4})-?Q([1-4])$/i.exec(v.trim()))) return new Date(+m[1], (+m[2] - 1) * 3, 1);
  if (loose) { if (/^\d{4}$/.test(v.trim())) return new Date(+v, 0, 1); const d = new Date(v); return isNaN(d) ? null : d; }
  return null;
}
const DAY = 864e5;
function grainOf(dates) {
  let gap = Infinity;
  for (let i = 1; i < dates.length; i++) { const d = Math.abs(dates[i] - dates[i - 1]); if (d > 0 && d < gap) gap = d; }
  if (gap === Infinity) gap = dates.length && (dates[0].getHours() || dates[0].getMinutes()) ? 36e5 : DAY;
  return gap >= 360 * DAY ? 'year' : gap >= 27 * DAY ? 'month' : gap >= DAY * 0.9 ? 'day' : 'hour';
}
const pad2 = n => (n < 10 ? '0' : '') + n;
function fmtDate(d, grain) {
  if (!d) return '–';
  const y = d.getFullYear(), md = MON[d.getMonth()] + ' ' + d.getDate();
  return grain === 'year' ? str(y) : grain === 'month' ? MON[d.getMonth()] + ' ' + y : grain === 'day' ? md + ', ' + y : md + ', ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
// Short axis labels for a run of dates: the year rides on a second line where it changes.
function dateLabels(dates, grain) {
  return dates.map((d, i) => {
    const y = str(d.getFullYear()), turn = i === 0 || dates[i - 1].getFullYear() !== d.getFullYear();
    if (grain === 'year') return { label: y };
    if (grain === 'month') return { label: MON[d.getMonth()], sub: turn ? y : '' };
    if (grain === 'day') return { label: MON[d.getMonth()] + ' ' + d.getDate(), sub: turn ? y : '' };
    return { label: pad2(d.getHours()) + ':' + pad2(d.getMinutes()), sub: i === 0 || dates[i - 1].getDate() !== d.getDate() ? MON[d.getMonth()] + ' ' + d.getDate() : '' };
  });
}
function niceTicks(lo, hi, n) {
  if (lo === hi) { if (lo === 0) hi = 1; else if (lo > 0) lo = 0; else hi = 0; }
  const raw = (hi - lo) / Math.max(1, n), p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p;
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
  const a = Math.floor(lo / step + 1e-9) * step, b = Math.ceil(hi / step - 1e-9) * step, ticks = [];
  for (let v = a; v <= b + step / 1e6; v += step) ticks.push(+v.toPrecision(12));
  return { lo: a, hi: b, step, ticks };
}
// Log scales: a tick at each power of ten, with 2 and 5 between when the range is short.
function logTicks(lo, hi) {
  const a = Math.floor(Math.log10(lo) + 1e-9), b = Math.max(a + 1, Math.ceil(Math.log10(hi) - 1e-9)), ticks = [];
  for (let e = a; e <= b; e++) [1, 2, 5].forEach(m => { const v = m * Math.pow(10, e); if ((m === 1 || b - a <= 2) && v <= Math.pow(10, b) * 1.0001) ticks.push(+v.toPrecision(12)); });
  return { lo: Math.pow(10, a), hi: Math.pow(10, b), ticks };
}
function timeTicks(t0, t1, maxN) {
  const ms = { h: 36e5, d: DAY, m: 30.44 * DAY, y: 365.25 * DAY };
  const steps = [['h', 1], ['h', 3], ['h', 6], ['h', 12], ['d', 1], ['d', 2], ['d', 7], ['d', 14], ['m', 1], ['m', 3], ['m', 6], ['y', 1], ['y', 2], ['y', 5], ['y', 10], ['y', 20], ['y', 50], ['y', 100]];
  let at = steps.findIndex(s => (t1 - t0) / (ms[s[0]] * s[1]) <= Math.max(1, maxN));
  if (at < 0) at = steps.length - 1;
  if (at > 0 && (t1 - t0) / (ms[steps[at][0]] * steps[at][1]) < 2.5) at--;   // too few: take the finer step, crowded labels are dropped later
  const u = steps[at][0], k = steps[at][1], dates = [], d0 = new Date(t0);
  if (u === 'y') { let y = d0.getFullYear(); if (+new Date(y, 0, 1) < t0) y++; for (y = Math.ceil(y / k) * k; +new Date(y, 0, 1) <= t1; y += k) dates.push(new Date(y, 0, 1)); }
  else if (u === 'm') { let M = d0.getFullYear() * 12 + d0.getMonth(); if (+new Date(d0.getFullYear(), d0.getMonth(), 1) < t0) M++; for (M = Math.ceil(M / k) * k; +new Date(Math.floor(M / 12), M % 12, 1) <= t1; M += k) dates.push(new Date(Math.floor(M / 12), M % 12, 1)); }
  else if (u === 'd') { const d = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate()); if (+d < t0) d.setDate(d.getDate() + 1); for (; +d <= t1; d.setDate(d.getDate() + k)) dates.push(new Date(+d)); }
  else { const d = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate(), d0.getHours()); if (+d < t0) d.setHours(d.getHours() + 1); while (d.getHours() % k) d.setHours(d.getHours() + 1); for (; +d <= t1; d.setHours(d.getHours() + k)) dates.push(new Date(+d)); }
  const labels = dateLabels(dates, u === 'y' ? 'year' : u === 'm' ? 'month' : u === 'd' ? 'day' : 'hour');
  return dates.map((d, i) => ({ v: +d, label: labels[i].label, sub: labels[i].sub }));
}
// What a column of x values is: 'time', 'num' or 'cat'.
function kindOf(vals, forced) {
  if (forced === 'time' || forced === 'num' || forced === 'cat') return forced;
  const v = vals.filter(x => x != null && x !== '');
  if (!v.length) return 'cat';
  if (v.every(x => x instanceof Date || (typeof x === 'string' && toDate(x)))) return 'time';
  if (v.every(x => isNum(x) || (typeof x === 'string' && num(x) != null))) return 'num';
  return 'cat';
}

// ---------------------------------------------------------------- text measurement
let mctx;
function textW(text, font) {
  if (mctx === undefined) { try { mctx = doc.createElement('canvas').getContext('2d'); } catch (e) { mctx = null; } }
  if (!mctx) return str(text).length * 7;
  mctx.font = font; return mctx.measureText(str(text)).width;
}
function ellipsis(text, maxW, font) {
  text = str(text);
  if (textW(text, font) <= maxW) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (textW(text.slice(0, mid).trimEnd() + '…', font) <= maxW) lo = mid; else hi = mid - 1; }
  return lo < 1 ? '' : text.slice(0, lo).trimEnd() + '…';
}
function wrap(text, maxW, font, maxLines) {
  const words = str(text).split(/\s+/), lines = []; let cur = '';
  words.forEach(w => { const t = cur ? cur + ' ' + w : w; if (cur && textW(t, font) > maxW) { lines.push(cur); cur = w; } else cur = t; });
  if (cur) lines.push(cur);
  if (lines.length > maxLines) { lines.length = maxLines; lines[maxLines - 1] = ellipsis(lines[maxLines - 1] + ' …', maxW, font) || '…'; }
  return lines.map(l => ellipsis(l, maxW, font));
}

// ---------------------------------------------------------------- the stylesheet (once per page)
const CSS = `
.viz{margin:0;min-width:0;position:relative;color:var(--viz-ink);font-size:14px;line-height:1.4;font-family:var(--body,inherit)}
.viz-title{font-weight:600;font-size:1.06rem;line-height:1.25;font-family:var(--head,inherit);margin:0 0 .2rem;text-wrap:balance}
.viz-sub{color:var(--viz-muted);font-size:.86rem;line-height:1.35;margin:0 0 .35rem;text-wrap:pretty}
.viz-head{margin:0 0 .5rem}
.viz-note{color:var(--viz-muted);font-size:12px;line-height:1.4;margin:.45rem 0 0}
.viz-legend{display:flex;flex-wrap:wrap;gap:.2rem 1rem;margin:0 0 .5rem;padding:0;list-style:none;font-size:13px;color:var(--viz-ink)}
.viz-legend li{display:inline-flex;align-items:center;gap:.4rem}
.viz-legend i{flex:none;width:.75rem;height:.75rem;border-radius:2px}
.viz-legend i.l{height:3px;width:1rem;border-radius:2px}
.viz-legend i.o{background:none!important;border:2px solid;border-radius:50%}
.viz-plot{position:relative;outline:none;touch-action:pan-y;-webkit-tap-highlight-color:transparent}
.viz-plot:focus-visible{outline:2px solid var(--viz-accent);outline-offset:4px;border-radius:3px}
.viz svg{display:block;overflow:visible}
.viz svg text{font-family:var(--viz-font);font-size:12px;fill:var(--viz-ink);font-variant-numeric:tabular-nums}
.viz .viz-tick{fill:var(--viz-muted)}
.viz .viz-val{font-weight:600}
.viz .viz-halo{paint-order:stroke;stroke:var(--viz-ground);stroke-width:3.5px;stroke-linejoin:round}
.viz .viz-grid{stroke:var(--viz-line);stroke-width:1;shape-rendering:crispEdges}
.viz .viz-axis{stroke:var(--viz-muted);stroke-width:1;shape-rendering:crispEdges}
.viz .viz-ref{stroke:var(--viz-ink);stroke-width:1.25;stroke-dasharray:5 4}
.viz .viz-band{fill:var(--viz-ink);opacity:.07}
.viz .viz-hi{fill:none;stroke:var(--viz-ink);stroke-width:2;pointer-events:none}
.viz .viz-guide{stroke:var(--viz-ink);stroke-width:1;opacity:.5;pointer-events:none}
.viz-tip{position:absolute;z-index:5;left:0;top:0;pointer-events:none;max-width:min(260px,90%);padding:.4rem .6rem;background:var(--viz-card);color:var(--viz-ink);border:1px solid var(--viz-ink);border-radius:min(var(--radius,6px),8px);font-size:13px;line-height:1.35;font-family:var(--body,inherit);box-shadow:0 4px 14px rgba(0,0,0,.18);font-variant-numeric:tabular-nums}
.viz-tip[hidden]{display:none}
.viz-tip b{display:block;font-weight:600;margin-bottom:.1rem}
.viz-tip div{display:flex;align-items:baseline;gap:.4rem}
.viz-tip div span:last-child{margin-left:auto;padding-left:.8rem;font-weight:600;white-space:nowrap}
.viz-tip i{flex:none;width:.6rem;height:.6rem;border-radius:2px;align-self:center}
.viz-table{margin:.5rem 0 0;font-size:13px}
.viz-table summary{cursor:pointer;color:var(--viz-muted);font-size:12px;width:fit-content;padding:.2rem 0}
.viz-table summary:focus-visible{outline:2px solid var(--viz-accent);outline-offset:2px}
.viz-table div{overflow:auto;max-height:18rem;margin-top:.3rem}
.viz-table table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
.viz-table th,.viz-table td{padding:.25rem .6rem .25rem 0;text-align:left;border-bottom:1px solid var(--viz-line);white-space:nowrap}
.viz-table th{color:var(--viz-muted);font-weight:600}
.viz-table .n{text-align:right;padding-right:0;padding-left:.6rem}
.viz-msg{padding:.9rem 1rem;border:1px dashed var(--viz-line);border-radius:min(var(--radius,6px),10px);color:var(--viz-muted);font-size:14px;line-height:1.45}
.viz-msg b{color:var(--viz-ink);font-weight:600}
.viz-msg code{font-family:var(--mono,monospace);font-size:.92em;color:var(--viz-ink)}
.viz-error{border-style:solid;border-color:var(--viz-bad)}
.viz-facets{display:grid;gap:1.1rem 1.25rem}
.viz-facets .viz-title{font-size:.9rem;margin-bottom:.25rem}
.viz-stat{display:grid;gap:.1rem}
.viz-stat-label{color:var(--viz-muted);font-size:.82rem;line-height:1.3}
.viz-stat-value{font-weight:600;font-size:clamp(1.7rem,1.2rem + 2vw,2.5rem);line-height:1.1;font-family:var(--head,inherit);font-variant-numeric:tabular-nums;letter-spacing:-.01em}
.viz-stat-delta{font-size:.82rem;font-weight:600;font-variant-numeric:tabular-nums}
.viz-stat-delta span{color:var(--viz-muted);font-weight:400}
.viz-stat .viz-plot{margin-top:.35rem}
@media (prefers-reduced-motion:no-preference){.viz-in .viz-marks{animation:viz-in .45s ease-out both}}
@keyframes viz-in{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
`;
function ensureCss() {
  if (doc.getElementById('viz-css')) return;
  const el = H('style', { id: 'viz-css', text: CSS });
  (doc.head || doc.documentElement).insertBefore(el, (doc.head || doc.documentElement).firstChild);   // first, so the page's CSS wins
}

// ---------------------------------------------------------------- data in
function rowsOf(data, spec) {
  if (data == null && spec.value != null) return [{}];   // a stat tile given its number directly
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    if (Array.isArray(data.columns) && Array.isArray(data.rows) && Array.isArray(data.rows[0])) {
      data = data.rows.map(r => { const o = {}; data.columns.forEach((k, i) => { o[k] = r[i]; }); return o; });
    } else {
      const k = spec.pick || ['rows', 'data', 'items', 'values'].find(n => Array.isArray(data[n]));
      if (!k || !Array.isArray(data[k])) fail('data', 'is an object with no list of rows in it. Give an array of row objects, or set pick to the key that holds one. Keys: ' + Object.keys(data).slice(0, 12).join(', ') + '.');
      data = data[k];
    }
  }
  if (!Array.isArray(data)) fail('data', 'must be an array of row objects or the name of a dataset, not ' + (data === null ? 'null' : typeof data) + '.');
  if (data.length && data.every(v => v === null || typeof v !== 'object')) return data.map((v, i) => ({ index: i + 1, value: v }));
  return data.filter(r => r && typeof r === 'object' && !Array.isArray(r));
}
// Check a spec key names real fields. Returns the name (or names).
function field(c, key, optional) {
  const f = c.spec[key];
  if (f == null || f === '') { if (optional) return null; fail(key, 'is missing. It should name a field in the data. Fields: ' + c.cols.join(', ') + '.'); }
  arr(f).forEach(n => {
    if (typeof n !== 'string' || c.cols.indexOf(n) < 0) fail(key, 'is ' + JSON.stringify(n) + ', which is not a field in the data. Fields: ' + c.cols.join(', ') + '.');
    c.fields.add(n);
  });
  return f;
}
const nameOf = (c, f) => (c.spec.names && c.spec.names[f]) || pretty(f);
// A name keeps its colour in every chart on the page: the first chart that draws it with others settles which. Two names in one chart never share.
const SLOTS = new Map();
const given = (c, name, i) => { const m = c.spec.colors; return m && (Array.isArray(m) ? m[i] : m[name]); };
function claim(c, names) {
  const mine = c.slots = new Map(), used = new Set(), take = (n, k) => { mine.set(n, k); used.add(k); };
  names.forEach((n, i) => { const m = /^s([1-6])$/.exec(str(given(c, n, i))); if (m) { mine.set(n, m[1] - 1); used.add(m[1] - 1); } });
  names.forEach(n => { const k = SLOTS.get(str(n)); if (!mine.has(n) && k != null && !used.has(k)) take(n, k); });
  names.forEach((n, i) => {
    if (mine.has(n) || i > 5) return;
    const k = [i, 0, 1, 2, 3, 4, 5].find(j => !used.has(j));
    if (k != null) take(n, k);
  });
  if (names.length > 1) mine.forEach((k, n) => { if (!SLOTS.has(str(n))) SLOTS.set(str(n), k); });
}
function colorOf(c, name, i) {
  const v = given(c, name, i), k = c.slots && c.slots.has(name) ? c.slots.get(name) : c.slots ? 6 : i;
  return (v && tokenColor(c.th, v)) || (k < 6 ? c.th.s[k] : c.th.muted);
}
// The one thing emphasised: with spec.highlight set, every other mark steps back to a quiet tone.
const isHl = (c, key) => { const hit = !!c.hl && c.hl.has(str(key)); if (hit) c.hlHit = true; return hit; };
const tone = (c, key, color) => (c.hl && !isHl(c, key) ? c.th.dim : color);
// On a time axis the keys are moments, so a highlighted day (highlight: '2026-12-16') is turned into one too.
function timeHl(c, cats) { if (c.hl) Array.from(c.hl).forEach(h => { const t = +toDate(h, true); if (cats.indexOf(t) >= 0) c.hl.add(str(t)); }); }

// spec.log names the axes to draw on a log scale ('x', 'y', 'xy'). An axis with a value at or below zero stays linear, and says so.
function logOk(c, want, xs, ys) {
  const w = want === true ? 'y' : str(want || '').toLowerCase(); let out = '';
  [['x', xs], ['y', ys]].forEach(p => { if (w.indexOf(p[0]) < 0) return; if (p[1].length && p[1].every(v => v > 0)) out += p[0]; else c.notes.push('The ' + p[0] + ' axis has zero or negative values, so it is drawn on a linear scale, not a log scale.'); });
  return out;
}
// Rows to { cats, kind, series } for bar, line and area. Wide (y: [a, b]) and long (series: 'field') both work.
function tidy(c) {
  const sp = c.spec, xf = field(c, 'x'), ys = arr(field(c, 'y')), sf = field(c, 'series', true);
  if (sf && ys.length > 1) fail('series', 'cannot be combined with several y fields. Use one y field with series, or several y fields without it.');
  const kind = kindOf(c.rows.map(r => r[xf]), sp.xType);
  const keyed = c.rows.map(r => { const v = r[xf]; return { r, k: kind === 'time' ? +toDate(v, true) : kind === 'num' ? num(v) : str(v) }; }).filter(o => o.k !== '' && o.k != null && !(typeof o.k === 'number' && isNaN(o.k)));
  let cats = uniq(keyed.map(o => o.k));
  if (kind !== 'cat') cats.sort((a, b) => a - b);
  if (kind === 'time') timeHl(c, cats);
  const at = new Map(cats.map((k, i) => [k, i]));
  const names = sf ? uniq(keyed.map(o => str(o.r[sf]))) : ys;
  claim(c, names.map(n => (sf ? n : nameOf(c, n))));
  const series = names.map((n, i) => ({ key: n, name: sf ? n : nameOf(c, n), color: colorOf(c, sf ? n : nameOf(c, n), i), vals: cats.map(() => null), rows: cats.map(() => null) }));
  const si = new Map(names.map((n, i) => [n, i]));
  keyed.forEach(o => {
    const i = at.get(o.k);
    (sf ? [si.get(str(o.r[sf]))] : ys.map((_, j) => j)).forEach(j => {
      const v = num(o.r[sf ? ys[0] : ys[j]]), s = series[j];
      if (v != null) { s.vals[i] = (s.vals[i] || 0) + v; s.rows[i] = o.r; }
    });
  });
  if (kind === 'cat' && (sp.sort === 'asc' || sp.sort === 'desc')) {
    const tot = cats.map((_, i) => sum(series.map(s => s.vals[i]))), order = cats.map((_, i) => i).sort((a, b) => sp.sort === 'asc' ? tot[a] - tot[b] : tot[b] - tot[a]);
    cats = order.map(i => cats[i]); series.forEach(s => { s.vals = order.map(i => s.vals[i]); s.rows = order.map(i => s.rows[i]); });
  }
  const dates = kind === 'time' ? cats.map(t => new Date(t)) : null, grain = dates ? (sp.grain || grainOf(dates)) : null;
  const fx = formatter(c.fmt.x || (kind === 'num' && cats.every(v => Number.isInteger(v) && v > 1000 && v < 2200) ? 'year' : ''));
  if (kind === 'num') c.fx = fx;
  return {
    cats, kind, series, dates, grain, yName: ys.length === 1 ? nameOf(c, ys[0]) : '',
    labels: dates ? dateLabels(dates, grain) : cats.map(k => ({ label: kind === 'num' ? fx(k) : k })),
    full: i => dates ? fmtDate(dates[i], grain) : kind === 'num' ? fx(cats[i]) : str(cats[i]),
  };
}

// ---------------------------------------------------------------- drawing helpers
function pattern(c, color, i) {
  const kind = c.st.texture, key = kind + color + (i % 2);
  if (c.pats[key]) return c.pats[key];
  const id = 'viz-p' + (++uid), p = S(c.defs, 'pattern', { id, width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: kind === 'dots' ? null : 'rotate(' + (i % 2 ? -45 : 45) + ')' });
  S(p, 'rect', { width: 6, height: 6, fill: color, opacity: 0.16 });
  if (kind === 'dots') S(p, 'circle', { cx: 3, cy: 3, r: 1.5, fill: color });
  else { S(p, 'line', { x1: 0, y1: 3, x2: 6, y2: 3, stroke: color, 'stroke-width': 2 }); if (kind === 'cross') S(p, 'line', { x1: 3, y1: 0, x2: 3, y2: 6, stroke: color, 'stroke-width': 2 }); }
  return (c.pats[key] = 'url(#' + id + ')');
}
const paint = (c, color, i) => (c.st.texture === 'solid' || !c.st.texture ? color : pattern(c, color, i || 0));
// A filled rectangle with the page's corner on its data end. end: up | down | left | right | all | none.
function rect(c, g, x, y, w, h, color, o) {
  o = o || {}; w = Math.max(0, w); h = Math.max(0, h);
  const st = c.st, r = Math.min(o.r != null ? o.r : st.corner, w / 2, h / 2), e = o.end || 'all';
  const tl = e === 'all' || e === 'up' || e === 'left' ? r : 0, tr = e === 'all' || e === 'up' || e === 'right' ? r : 0;
  const br = e === 'all' || e === 'down' || e === 'right' ? r : 0, bl = e === 'all' || e === 'down' || e === 'left' ? r : 0;
  const d = 'M' + r1(x + tl) + ' ' + r1(y) + 'H' + r1(x + w - tr) + (tr ? 'a' + tr + ' ' + tr + ' 0 0 1 ' + tr + ' ' + tr : '') + 'V' + r1(y + h - br) + (br ? 'a' + br + ' ' + br + ' 0 0 1 ' + -br + ' ' + br : '') +
    'H' + r1(x + bl) + (bl ? 'a' + bl + ' ' + bl + ' 0 0 1 ' + -bl + ' ' + -bl : '') + 'V' + r1(y + tl) + (tl ? 'a' + tl + ' ' + tl + ' 0 0 1 ' + tl + ' ' + -tl : '') + 'Z';
  const sc = tokenColor(c.th, st.strokeColor) || c.th.ink, textured = st.texture && st.texture !== 'solid';
  if (st.offset && !o.flat) S(g, 'path', { d, fill: sc, transform: 'translate(' + st.offset + ' ' + st.offset + ')', class: 'viz-shadow' });
  if (textured || st.offset) S(g, 'path', { d, fill: c.th.ground });
  return S(g, 'path', { d, fill: o.fill || paint(c, color, o.i), stroke: st.stroke ? sc : textured ? color : null, 'stroke-width': st.stroke || (textured ? 1.5 : null), opacity: o.opacity, class: 'viz-mark' + (o.cls ? ' ' + o.cls : '') });
}
// Text with an optional halo, recorded so later labels can keep clear of it. Returns null when it would collide
// and o.avoid is set.
function label(c, g, text, x, y, o) {
  o = o || {};
  const font = o.bold ? c.fontB : c.font, w = o.w != null ? o.w : textW(text, font), ax = o.anchor || 'start';
  const box = { x: (ax === 'end' ? x - w : ax === 'middle' ? x - w / 2 : x) - 2, y: y - 12, w: w + 4, h: 16 };
  if (o.avoid && !isFree(c, box)) return null;
  if (!o.loose) c.boxes.push(box);
  if (o.plate) S(g || c.gTop, 'rect', { x: r1(box.x - 1), y: r1(box.y), width: r1(box.w + 2), height: box.h, rx: 2, fill: c.th.ground, opacity: 0.84, class: 'viz-plate' });
  return S(g || c.gTop, 'text', { x: r1(x), y: r1(y), 'text-anchor': ax === 'start' ? null : ax, class: (o.cls || '') + (o.bold ? ' viz-val' : '') + (o.halo ? ' viz-halo' : ''), fill: o.fill, text });
}
const isFree = (c, b) => !c.boxes.some(o => b.x < o.x + o.w && b.x + b.w > o.x && b.y < o.y + o.h && b.y + b.h > o.y);
// Push label positions apart so none sit closer than `gap`, staying inside [lo, hi] where there is room.
function spread(ys, gap, lo, hi) {
  const idx = ys.map((y, i) => i).sort((a, b) => ys[a] - ys[b]), out = ys.slice();
  let prev = -Infinity;
  idx.forEach(i => { out[i] = Math.max(out[i], prev + gap, lo); prev = out[i]; });
  let next = Infinity;
  idx.slice().reverse().forEach(i => { out[i] = Math.min(out[i], next - gap, Math.max(hi, lo + gap * (ys.length - 1))); next = out[i]; });
  return out;
}
function linePath(pts, curve) {
  if (!pts.length) return '';
  let d = 'M' + r1(pts[0][0]) + ' ' + r1(pts[0][1]);
  if (curve === 'step') { for (let i = 1; i < pts.length; i++) d += 'H' + r1(pts[i][0]) + 'V' + r1(pts[i][1]); return d; }
  if (curve !== 'smooth' || pts.length < 3) { for (let i = 1; i < pts.length; i++) d += 'L' + r1(pts[i][0]) + ' ' + r1(pts[i][1]); return d; }
  // Monotone cubic: smooth, and it never overshoots a data point.
  const n = pts.length, dx = [], m = [], t = [];
  for (let i = 0; i < n - 1; i++) { dx[i] = pts[i + 1][0] - pts[i][0]; m[i] = (pts[i + 1][1] - pts[i][1]) / (dx[i] || 1); }
  t[0] = m[0]; t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : 3 * (dx[i - 1] + dx[i]) / ((2 * dx[i] + dx[i - 1]) / m[i - 1] + (dx[i] + 2 * dx[i - 1]) / m[i]);
  for (let i = 0; i < n - 1; i++) d += 'C' + r1(pts[i][0] + dx[i] / 3) + ' ' + r1(pts[i][1] + t[i] * dx[i] / 3) + ' ' + r1(pts[i + 1][0] - dx[i] / 3) + ' ' + r1(pts[i + 1][1] - t[i + 1] * dx[i] / 3) + ' ' + r1(pts[i + 1][0]) + ' ' + r1(pts[i + 1][1]);
  return d;
}
function gridLine(c, x1, y1, x2, y2) {
  const g = c.st.grid;
  if (g === 'none') return;
  S(c.gGrid, 'line', { x1: r1(x1), y1: r1(y1), x2: r1(x2), y2: r1(y2), class: 'viz-grid', 'stroke-dasharray': g === 'dashed' ? '4 4' : g === 'dots' ? '0.1 5' : null, 'stroke-linecap': g === 'dots' ? 'round' : null, 'stroke-width': g === 'dots' ? 1.6 : null, 'shape-rendering': g === 'dots' ? 'auto' : null });
}

// ---------------------------------------------------------------- frames
// Shared scales across small multiples: the first pass records each panel's range, the second uses the union.
function shared(c, key, lo, hi) {
  const sh = c.share;
  if (!sh || sh.free) return [lo, hi];
  const d = sh[key] || (sh[key] = [Infinity, -Infinity]);
  if (sh.pass === 1) { d[0] = Math.min(d[0], lo); d[1] = Math.max(d[1], hi); return [lo, hi]; }
  return d[0] <= d[1] ? d.slice() : [lo, hi];
}
function refValues(c, key) { const out = []; arr(c.spec.refs).forEach(r => { if (r && r[key] != null) arr(r[key]).forEach(v => { const n = num(v); if (n != null) out.push(n); }); }); return out; }

// Dimension across, measure up. o: { lo, hi, zero, right, x: { kind: band|point|time|num, labels, keys, min, max, nice, ordered } }
function frameXY(c, o) {
  const sp = c.spec, W = c.W, st = c.st, X = o.x;
  let lo = o.lo, hi = o.hi;
  refValues(c, 'y').forEach(v => { lo = Math.min(lo, v); hi = Math.max(hi, v); });
  if (o.zero) { lo = Math.min(0, lo); hi = Math.max(0, hi); }
  if (Array.isArray(sp.yDomain)) { lo = num(sp.yDomain[0]) != null ? +sp.yDomain[0] : lo; hi = num(sp.yDomain[1]) != null ? +sp.yDomain[1] : hi; }
  [lo, hi] = shared(c, 'y', lo, hi);
  const PH = sp.height || (c.compact ? 150 : W < 420 ? 220 : W < 760 ? 260 : 300);
  const nt = o.log ? logTicks(lo, hi) : niceTicks(lo, hi, clamp(Math.round(PH / 56), 2, 6)), L = o.log ? Math.log10 : (v => v);
  if (Array.isArray(sp.yDomain) && !o.log) { nt.lo = lo; nt.hi = hi; nt.ticks = nt.ticks.filter(v => v >= lo && v <= hi); }
  const yl = nt.ticks.map(v => c.fy(v, true)), cap = sp.yLabel != null ? sp.yLabel : (o.yLabel || c.unit || ''), xLabel = sp.xLabel != null ? sp.xLabel : o.xLabel;
  const x0 = Math.ceil(Math.max.apply(null, yl.map(t => textW(t, c.font)))) + 10, x1 = W - Math.max(o.right || 0, 12);
  const y0 = cap ? 24 : 9, y1 = y0 + PH, y = v => y0 + (L(nt.hi) - L(o.log ? Math.max(v, nt.lo) : v)) / (L(nt.hi) - L(nt.lo)) * PH;
  if (cap) S(c.gGrid, 'text', { x: 0, y: 12, class: 'viz-tick', text: cap });
  nt.ticks.forEach((v, i) => {
    gridLine(c, x0, y(v), x1, y(v));
    S(c.gGrid, 'text', { x: x0 - 8, y: r1(y(v)), dy: '0.35em', 'text-anchor': 'end', class: 'viz-tick', text: yl[i] });
  });
  const base = nt.lo <= 0 && nt.hi >= 0 ? y(0) : y1;
  if (st.axis !== 'none') S(c.gGrid, 'line', { x1: x0, x2: x1, y1: r1(base), y2: r1(base), class: 'viz-axis' });
  // x
  const f = { x0, x1, y0, y1, y, vpx: y, base, horiz: false };
  let ticks = [];
  if (X.kind === 'band' || X.kind === 'point') {
    const n = X.labels.length, span = x1 - x0, step = X.kind === 'band' ? span / n : n > 1 ? (span - 2 * Math.min(18, span / (2 * n))) / (n - 1) : 0;
    const padP = X.kind === 'point' ? (n > 1 ? Math.min(18, span / (2 * n)) : span / 2) : 0;
    f.step = X.kind === 'band' ? step : (step || span);
    f.cx = i => X.kind === 'band' ? x0 + step * (i + 0.5) : x0 + padP + step * i;
    f.band = i => [x0 + step * i + step * st.gap / 2, step * (1 - st.gap)];
    const at = new Map(X.keys.map((k, i) => [str(k), i]));
    f.dpx = v => { let i = at.get(str(v)); if (i == null && X.time) { const d = toDate(v, true); i = d ? at.get(str(+d)) : null; } return i == null ? null : f.cx(i); };
    const maxW = Math.max.apply(null, X.labels.map(l => Math.max(textW(l.label, c.font), textW(l.sub || '', c.font)))), room = f.step || span;
    let every = 1, cut = 0;
    if (maxW + 10 > room) { if (X.ordered || room < 40) every = Math.ceil((maxW + 12) / room); else cut = room - 6; }
    X.labels.forEach((l, i) => { if (i % every === 0) ticks.push({ px: f.cx(i), label: cut ? ellipsis(l.label, cut, c.font) : l.label, sub: l.sub, key: X.keys[i] }); });
    if (every > 1) { let sub = ''; X.labels.forEach((l, i) => { if (l.sub) sub = l.sub; if (i % every === 0 && ticks[i / every]) { if (!ticks[i / every].sub && sub && i) ticks[i / every].sub = sub; sub = ''; } }); }
  } else {
    let a = X.min, b = X.max;
    if (a === b) { const p = X.kind === 'time' ? DAY : Math.abs(a) || 1; a -= p; b += p; }
    if (Array.isArray(sp.xDomain)) { const q = sp.xDomain.map(v => X.kind === 'time' ? +toDate(v, true) : num(v)); if (isNum(q[0])) a = q[0]; if (isNum(q[1])) b = q[1]; }
    [a, b] = shared(c, 'x', a, b);
    let tk;
    if (X.kind === 'time') tk = timeTicks(a, b, Math.floor((x1 - x0) / 58));
    else { const t = X.log ? logTicks(a, b) : niceTicks(a, b, clamp(Math.floor((x1 - x0) / 70), 2, 8)); if (X.nice || X.log) { a = t.lo; b = t.hi; } tk = t.ticks.filter(v => v >= a && v <= b).map(v => ({ v, label: c.fx(v, true) })); }
    const LX = X.log ? Math.log10 : (v => v);
    f.xs = v => x0 + (LX(X.log ? Math.max(v, a) : v) - LX(a)) / (LX(b) - LX(a)) * (x1 - x0);
    f.dpx = v => { const n = X.kind === 'time' ? toDate(v, true) : num(v); return n == null ? null : f.xs(+n); };
    f.xmin = a; f.xmax = b;
    ticks = tk.map(t => ({ px: f.xs(t.v), label: t.label, sub: t.sub }));
    if (st.grid !== 'none' && X.gridX) ticks.forEach(t => gridLine(c, t.px, y0, t.px, y1));
  }
  let edge = -Infinity, anySub = false;
  ticks.forEach(t => {
    const w = Math.max(textW(t.label, c.font), textW(t.sub || '', c.font)), cx = clamp(t.px, w / 2, W - w / 2);
    if (cx - w / 2 < edge + 6) return;
    edge = cx + w / 2;
    S(c.gGrid, 'text', { x: r1(cx), y: y1 + 17, 'text-anchor': 'middle', class: 'viz-tick' + (isHl(c, t.key) ? ' viz-val' : ''), fill: isHl(c, t.key) ? c.th.ink : null, text: t.label });
    if (t.sub) { anySub = true; S(c.gGrid, 'text', { x: r1(cx), y: y1 + 32, 'text-anchor': 'middle', class: 'viz-tick', text: t.sub }); }
  });
  f.H = y1 + 22 + (anySub ? 15 : 0);
  if (xLabel) { S(c.gGrid, 'text', { x: r1((x0 + x1) / 2), y: f.H + 12, 'text-anchor': 'middle', class: 'viz-tick', text: xLabel }); f.H += 18; }
  drawRefs(c, f);
  c.after.push(() => drawNotes(c, f));
  return f;
}

// Categories down, measure (number or time) across. o: { labels, keys, lo, hi, zero, kind, rowH, axis, right, above }
function frameRows(c, o) {
  const sp = c.spec, W = c.W, n = o.labels.length;
  let lo = o.lo, hi = o.hi;
  if (o.kind !== 'time') refValues(c, 'y').forEach(v => { lo = Math.min(lo, v); hi = Math.max(hi, v); });
  if (o.zero) { lo = Math.min(0, lo); hi = Math.max(0, hi); }
  if (Array.isArray(sp.yDomain)) { const q = sp.yDomain.map(v => o.kind === 'time' ? +toDate(v, true) : num(v)); if (isNum(q[0])) lo = q[0]; if (isNum(q[1])) hi = q[1]; }
  [lo, hi] = shared(c, 'y', lo, hi);
  if (lo === hi) { const p = o.kind === 'time' ? DAY : Math.abs(lo) || 1; hi += p; if (!o.zero) lo -= p; }
  const maxLw = Math.max.apply(null, [0].concat(o.labels.map(l => textW(l, c.fontB))));
  const above = o.above != null ? o.above : (W < 460 && maxLw > W * 0.3);
  const lw = above ? 0 : Math.min(maxLw, W * 0.38), negPad = lo < 0 && o.right > 14 ? o.right : 0;
  const x0 = above ? negPad : Math.ceil(lw) + 10 + negPad, x1 = W - Math.max(o.right || 0, 10);
  let tk = [];
  if (o.kind === 'time') tk = timeTicks(lo, hi, Math.floor((x1 - x0) / 62));
  else { const t = niceTicks(lo, hi, clamp(Math.floor((x1 - x0) / 76), 2, 7)); if (o.axis && !Array.isArray(sp.yDomain)) { lo = t.lo; hi = t.hi; } tk = t.ticks.filter(v => v >= lo && v <= hi).map(v => ({ v, label: c.fy(v, true) })); }
  const rowH = o.rowH || 30, stepY = rowH + (above ? 20 : 0), top = sp.yLabel || (c.unit && o.axis) ? 22 : 4, bottom = top + n * stepY;
  const val = v => x0 + (v - lo) / (hi - lo) * (x1 - x0);
  const f = { x0, x1, y0: top, y1: bottom, val, vpx: val, horiz: true, above, lo, hi };
  f.band = i => [top + i * stepY + (above ? 20 : 0), rowH];
  const at = new Map((o.keys || o.labels).map((k, i) => [str(k), i]));
  f.dpx = v => { const i = at.get(str(v)); return i == null ? null : f.band(i)[0] + rowH / 2; };
  if (top > 4) S(c.gGrid, 'text', { x: x0, y: 12, class: 'viz-tick', text: sp.yLabel || c.unit });
  o.labels.forEach((l, i) => {
    const b = f.band(i), k = (o.keys || o.labels)[i], hl = isHl(c, k), font = hl ? c.fontB : c.font;
    if (above) S(c.gGrid, 'text', { x: 0, y: b[0] - 6, class: hl ? 'viz-val' : null, text: ellipsis(l, W - 4, font) });
    else S(c.gGrid, 'text', { x: x0 - negPad - 10, y: r1(b[0] + rowH / 2), dy: '0.35em', 'text-anchor': 'end', class: hl ? 'viz-val' : null, fill: c.hl && !hl ? c.th.muted : null, text: ellipsis(l, lw, font) });
  });
  f.H = bottom + 4;
  if (o.axis) {
    let edge = -Infinity, anySub = false;
    tk.forEach(t => {
      const px = val(t.v); gridLine(c, px, top, px, bottom);
      const w = Math.max(textW(t.label, c.font), textW(t.sub || '', c.font)), cx = clamp(px, w / 2, W - w / 2);
      if (cx - w / 2 < edge + 6) return;
      edge = cx + w / 2;
      S(c.gGrid, 'text', { x: r1(cx), y: bottom + 17, 'text-anchor': 'middle', class: 'viz-tick', text: t.label });
      if (t.sub) { anySub = true; S(c.gGrid, 'text', { x: r1(cx), y: bottom + 32, 'text-anchor': 'middle', class: 'viz-tick', text: t.sub }); }
    });
    f.H = bottom + 22 + (anySub ? 15 : 0);
  }
  if (o.kind !== 'time' && lo <= 0 && hi >= 0 && (o.zero || lo < 0) && c.st.axis !== 'none' && !(above && lo >= 0)) S(c.gGrid, 'line', { x1: r1(val(0)), x2: r1(val(0)), y1: top - (above ? 0 : 2), y2: bottom + 2, class: 'viz-axis' });
  drawRefs(c, f);
  c.after.push(() => drawNotes(c, f));
  return f;
}

const toV = v => { const n = num(v); return n != null ? n : +toDate(v, true); };   // a measure: number or date
// Reference lines and bands. { y: 100, label } or { y: [lo, hi], label } on the measure; { x: value } on the dimension.
function drawRefs(c, f) {
  arr(c.spec.refs).forEach(r => {
    if (!r || typeof r !== 'object') return;
    const onY = r.y != null;
    if (!onY && r.x == null) return;
    const vertical = f.horiz || !onY, p = arr(onY ? r.y : r.x).map(v => (f.horiz || onY ? f.vpx(toV(v)) : f.dpx(v))).filter(isNum);
    if (!p.length) return;
    const col = tokenColor(c.th, r.color), a = Math.min.apply(null, p), b = Math.max.apply(null, p);
    if (p.length > 1) S(c.gGrid, 'rect', vertical ? { x: r1(a), y: f.y0, width: r1(b - a), height: f.y1 - f.y0, class: 'viz-band', fill: col } : { x: f.x0, y: r1(a), width: f.x1 - f.x0, height: r1(b - a), class: 'viz-band', fill: col });
    else S(c.gGrid, 'line', vertical ? { x1: r1(a), x2: r1(a), y1: f.y0, y2: f.y1, class: 'viz-ref', stroke: col } : { x1: f.x0, x2: f.x1, y1: r1(a), y2: r1(a), class: 'viz-ref', stroke: col });
    if (!r.label) return;
    c.after.push(() => {
      const w = textW(r.label, c.font), o = { halo: true, plate: true, fill: col || c.th.ink, w };
      // Try the usual spot first, then the others, and take the first that is clear of labels already drawn.
      const spots = vertical ? [[a + 5, f.y0 + 12, 'start'], [a - 5, f.y0 + 12, 'end'], [a + 5, f.y1 - 6, 'start'], [a - 5, f.y1 - 6, 'end']].filter(s => s[2] === 'start' ? s[0] + w <= c.W : s[0] - w >= 0)
        : p.length > 1 ? [[f.x0 + 6, a + 14, 'start'], [f.x1 - 4, a + 14, 'end']]
        : [[f.x1 - 2, a - 6, 'end'], [f.x1 - 2, a + 15, 'end'], [f.x0 + 4, a - 6, 'start'], [f.x0 + 4, a + 15, 'start']].filter(s => s[1] > f.y0 + 8);
      const ok = spots.find(s => isFree(c, { x: (s[2] === 'end' ? s[0] - w : s[0]) - 2, y: s[1] - 12, w: w + 4, h: 16 })) || spots[0];
      if (ok) label(c, c.gTop, r.label, ok[0], ok[1], Object.assign(o, { anchor: ok[2] }));
    });
  });
}
// Annotations. { x, y, text } marks a point; only x or only y draws a rule across the plot. dx and dy nudge the text.
function drawNotes(c, f) {
  arr(c.spec.annotations).forEach(a => {
    if (!a || typeof a !== 'object' || a.text == null) return;
    const d = a.x != null ? f.dpx(a.x) : null, v = a.y != null ? f.vpx(toV(a.y)) : null;
    const X = f.horiz ? v : d, Y = f.horiz ? d : v;
    if (!isNum(X) && !isNum(Y)) return;
    const lines = wrap(a.text, Math.min(170, c.W * 0.46), c.fontB, 3), w = Math.max.apply(null, lines.map(l => textW(l, c.fontB))), h = lines.length * 15;
    const col = tokenColor(c.th, a.color) || c.th.ink;
    let tx, ty;   // top-left of the text block
    if (isNum(X) && isNum(Y)) {
      S(c.gTop, 'circle', { cx: r1(X), cy: r1(Y), r: 5, fill: 'none', stroke: col, 'stroke-width': 1.5 });
      const cand = [[X - w / 2, Y - 12 - h], [X - w / 2, Y + 12], [X + 12, Y - h / 2], [X - 12 - w, Y - h / 2], [X - w / 2, Y - 34 - h], [X - w / 2, Y + 34]]
        .map(p => [clamp(p[0], 2, c.W - w - 2), clamp(p[1], 2, f.H - h)]);
      const ok = cand.find(p => isFree(c, { x: p[0] - 2, y: p[1] - 1, w: w + 4, h: h + 2 })) || cand[0];
      tx = ok[0] + (a.dx || 0); ty = ok[1] + (a.dy || 0);
      const mx = clamp(X, tx, tx + w), my = clamp(Y, ty, ty + h), far = Math.hypot(mx - X, my - Y);
      if (far > 16) S(c.gTop, 'line', { x1: r1(X + (mx - X) * 6 / far), y1: r1(Y + (my - Y) * 6 / far), x2: r1(mx - (mx - X) * 3 / far), y2: r1(my - (my - Y) * 3 / far), stroke: col, 'stroke-width': 1 });
    } else if (isNum(X)) {
      S(c.gTop, 'line', { x1: r1(X), x2: r1(X), y1: f.y0, y2: f.y1, stroke: col, 'stroke-width': 1.25, 'stroke-dasharray': '2 3' });
      tx = (X + 6 + w <= c.W ? X + 6 : X - 6 - w) + (a.dx || 0); ty = f.y0 + 2 + (a.dy || 0);
      while (ty + h < f.y1 && !isFree(c, { x: tx - 2, y: ty, w: w + 4, h })) ty += 16;
    } else {
      S(c.gTop, 'line', { x1: f.x0, x2: f.x1, y1: r1(Y), y2: r1(Y), stroke: col, 'stroke-width': 1.25, 'stroke-dasharray': '2 3' });
      tx = f.x0 + 6 + (a.dx || 0); ty = Y - h - 4 + (a.dy || 0);
    }
    c.boxes.push({ x: tx - 2, y: ty - 1, w: w + 4, h: h + 2 });
    S(c.gTop, 'rect', { x: r1(tx - 3), y: r1(ty - 1), width: r1(w + 6), height: h + 3, rx: 2, fill: c.th.ground, opacity: 0.84, class: 'viz-plate' });
    const t = S(c.gTop, 'text', { class: 'viz-note-text viz-val viz-halo', fill: col });
    lines.forEach((l, i) => S(t, 'tspan', { x: r1(tx), y: r1(ty + 12 + i * 15), text: l }));
  });
}

// ---------------------------------------------------------------- bar: grouped, stacked, horizontal, diverging
TYPES.bar = function (c) {
  const sp = c.spec, d = tidy(c), n = d.cats.length, ser = d.series, ns = ser.length, single = ns === 1;
  const stack = !!sp.stack && ns > 1, pct = sp.stack === 'percent' && stack;
  if (pct) c.fy = formatter('pct');
  const totals = d.cats.map((_, i) => sum(ser.map(s => Math.abs(s.vals[i] || 0))) || 1);
  let lo = 0, hi = 0;
  d.cats.forEach((_, i) => {
    if (stack) { let up = 0, dn = 0; ser.forEach(s => { const v = (s.vals[i] || 0) / (pct ? totals[i] : 1); if (v >= 0) up += v; else dn += v; }); hi = Math.max(hi, up); lo = Math.min(lo, dn); }
    else ser.forEach(s => { const v = s.vals[i]; if (v != null) { hi = Math.max(hi, v); lo = Math.min(lo, v); } });
  });
  const labs = d.labels.map(l => l.label), maxLab = Math.max.apply(null, labs.map(l => textW(l, c.font)));
  const horiz = sp.horizontal != null ? !!sp.horizontal : d.kind === 'cat' && maxLab + 8 > (c.W - 56) / n;
  const valW = Math.max(textW(c.fy(hi, true), c.fontB), textW(c.fy(lo, true), c.fontB));
  let showVal = sp.labels === true || (sp.labels !== false && single && (horiz ? n <= 40 : n <= 24 && valW + 2 <= (c.W - 56) / n));
  if (stack && sp.labels !== true) showVal = false;
  if (showVal && !horiz) { const room = (hi - lo) * 0.08; if (hi > 0) hi += room; if (lo < 0) lo -= room; }   // space for the value above the tallest bar
  const base = tokenColor(c.th, sp.color) || ser[0].color, neg = sp.diverging ? (tokenColor(c.th, arr(sp.colors)[1]) || c.th.s[1]) : null;
  const pos = sp.diverging ? (tokenColor(c.th, arr(sp.colors)[0]) || c.th.s[0]) : base;
  const f = horiz
    ? frameRows(c, { labels: d.dates ? d.cats.map((_, i) => d.full(i)) : labs, keys: d.cats, lo, hi, zero: true, kind: 'num', axis: !showVal, right: showVal ? valW + 10 : 12, rowH: single || stack ? 28 : Math.max(28, ns * 13 + 8) })
    : frameXY(c, { lo, hi, zero: true, x: { kind: 'band', labels: d.labels, keys: d.cats, ordered: d.kind !== 'cat', time: d.kind === 'time' } });
  if (!single) c.legend = ser.map(s => ({ name: s.name, color: keyColor(c, ser.map(o => o.key), s.key, s.color) }));
  d.cats.forEach((k, i) => {
    let b = f.band(i), up = 0, dn = 0; const tip = [];
    if (horiz) { const t = b[1] * (1 - c.st.gap); b = [b[0] + (b[1] - t) / 2, t]; }
    else if (b[1] > 72) b = [b[0] + (b[1] - 72) / 2, 72];
    ser.forEach((s, j) => {
      const raw = s.vals[i]; if (raw == null) return;
      const v = pct ? raw / totals[i] : raw; let a = 0, z = v;
      if (stack) { if (v >= 0) { a = up; up += v; z = up; } else { a = dn; dn += v; z = dn; } }
      const sb = stack || single ? b[0] : b[0] + j * b[1] / ns, sw = stack || single ? b[1] : b[1] / ns - 1.5;
      const p0 = f.vpx(a), p1 = f.vpx(z), len = Math.max(Math.abs(p1 - p0) - (stack ? 1.5 : 0), v ? 1 : 0.5), start = Math.min(p0, p1) + (stack && (horiz ? v >= 0 : v < 0) ? 1.5 : 0);
      const dimmed = c.hl && !(isHl(c, k) || isHl(c, s.key)), col = dimmed ? c.th.dim : single ? (v < 0 && neg ? neg : pos) : s.color;
      const end = stack ? 'none' : horiz ? (v >= 0 ? 'right' : 'left') : (v >= 0 ? 'up' : 'down');
      const m = horiz ? rect(c, c.gMarks, start, sb, len, sw, col, { end, i: j, flat: stack }) : rect(c, c.gMarks, sb, start, sw, len, col, { end, i: j, flat: stack });
      tip.push([single ? (d.yName || s.name) : s.name, c.fy(v) + (pct ? ' (' + formatter(c.fmt.y, c.unit)(raw) + ')' : ''), col]);
      if (single) c.hit({ box: horiz ? [start, sb, len, sw] : [sb, start, sw, len], title: d.full(i), rows: tip, row: s.rows[i], el: m });
      if (showVal && single) {
        const t = c.fy(v, true), fill = dimmed ? c.th.muted : null;
        if (horiz) label(c, c.gTop, t, v >= 0 ? p1 + 6 : p1 - 6, sb + sw / 2 + 4, { anchor: v >= 0 ? 'start' : 'end', bold: true, fill });
        else label(c, c.gTop, t, sb + sw / 2, v >= 0 ? p1 - 6 : p1 + 15, { anchor: 'middle', bold: true, fill });
      }
    });
    if (!single) {
      const a = f.vpx(stack ? dn : Math.min(0, ...ser.map(s => s.vals[i] || 0))), z = f.vpx(stack ? up : Math.max(0, ...ser.map(s => s.vals[i] || 0)));
      c.hit({ box: horiz ? [Math.min(a, z), b[0], Math.abs(z - a), b[1]] : [b[0], Math.min(a, z), b[1], Math.abs(z - a)], title: d.full(i), rows: tip, row: ser[0].rows[i] });
      if (showVal && stack && !pct) { const t = c.fy(up + dn, true); if (horiz) label(c, c.gTop, t, f.vpx(up) + 6, b[0] + b[1] / 2 + 4, { bold: true }); else label(c, c.gTop, t, b[0] + b[1] / 2, f.vpx(up) - 6, { anchor: 'middle', bold: true }); }
    }
  });
  c.H = f.H;
  c.say = (single ? d.yName || ser[0].name : ser.map(s => s.name).join(', ')) + ' by ' + nameOf(c, sp.x) + ', ' + n + (n === 1 ? ' bar' : ' bars');
};

// ---------------------------------------------------------------- line, area, stacked area, step
function lineLike(c, area) {
  const sp = c.spec, st = c.st, d = tidy(c), n = d.cats.length, ser = d.series, ns = ser.length;
  const stack = area && !!sp.stack && ns > 1, pct = stack && sp.stack === 'percent', curve = c.type === 'step' ? 'step' : st.curve;
  if (pct) c.fy = formatter('pct');
  const tot = d.cats.map((_, i) => sum(ser.map(s => Math.abs(s.vals[i] || 0))) || 1), run = d.cats.map(() => 0);
  ser.forEach(s => { s.top = s.vals.map((v, i) => { if (!stack) return v; s.bot = s.bot || []; s.bot[i] = run[i]; run[i] += (v || 0) / (pct ? tot[i] : 1); return run[i]; }); });
  const all = [].concat.apply([], ser.map(s => s.top)).filter(v => v != null), ex = extent(all);
  const zero = sp.zero != null ? !!sp.zero : area || (ex[0] >= 0 && ex[0] < (ex[1] - ex[0]) * 2);
  const direct = sp.labels !== false && ns > 1 && ns <= 8 && c.W >= 420 && !c.compact;
  const lastVal = s => { for (let i = n - 1; i >= 0; i--) if (s.vals[i] != null) return i; return -1; };
  let right = 12;
  if (direct) right = Math.min(Math.max.apply(null, ser.map(s => textW(s.name, c.font))) + 22, c.W * 0.3);
  else if (ns === 1 && sp.labels !== false) right = textW(c.fy(ser[0].vals[lastVal(ser[0])], true), c.fontB) + 14;
  else if (ns > 1) c.legend = ser.map(s => ({ name: s.name, color: keyColor(c, ser.map(o => o.key), s.key, s.color), shape: area ? '' : 'l' }));
  const cat = d.kind === 'cat' || n === 1, X = cat ? { kind: 'point', labels: d.labels, keys: d.cats, time: d.kind === 'time' } : { kind: d.kind, min: d.cats[0], max: d.cats[n - 1] };
  const lg = !stack && !area ? logOk(c, str(sp.log || '').replace('x', ''), [], all) : '';
  const f = frameXY(c, { lo: ex[0], hi: ex[1], zero: zero && !lg, right, x: X, log: !!lg });
  const xp = i => cat ? f.cx(i) : f.xs(d.cats[i]);
  const order = ser.map((s, j) => j).sort((a, b) => isHl(c, ser[a].key) - isHl(c, ser[b].key));
  const showDots = st.dots !== 'none' && !stack && n <= 30;
  (stack ? order.slice().reverse() : order).forEach(j => {
    const s = ser[j], col = tone(c, s.key, s.color), dim = c.hl && !isHl(c, s.key);
    const segs = []; let cur = null;
    s.top.forEach((v, i) => { if (v == null) { cur = null; return; } if (!cur) segs.push(cur = []); cur.push([xp(i), f.y(v), i]); });
    segs.forEach(pts => {
      if (area) {
        const lower = stack ? pts.map(p => [p[0], f.y(s.bot[p[2]])]).reverse() : [[pts[pts.length - 1][0], f.base], [pts[0][0], f.base]];
        const dn = stack ? linePath(lower, curve === 'step' ? 'linear' : curve).replace(/^M/, 'L') : 'L' + r1(lower[0][0]) + ' ' + r1(lower[0][1]) + 'L' + r1(lower[1][0]) + ' ' + r1(lower[1][1]);
        S(c.gMarks, 'path', { d: linePath(pts, curve) + dn + 'Z', fill: paint(c, col, j), opacity: st.fillOpacity != null ? st.fillOpacity : stack ? 0.92 : 0.18, stroke: stack ? c.th.ground : null, 'stroke-width': stack ? 1.5 : null, class: 'viz-area' });
      }
      if (!stack) {
        if (pts.length > 1) S(c.gMarks, 'path', { d: linePath(pts, curve), fill: 'none', stroke: col, 'stroke-width': dim ? Math.min(1.5, st.lineWidth) : st.lineWidth, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', class: 'viz-line' });
        pts.forEach(p => { if (showDots || pts.length === 1) S(c.gMarks, 'circle', { cx: r1(p[0]), cy: r1(p[1]), r: dim ? 2.2 : 3.4, fill: st.dots === 'hollow' ? c.th.ground : col, stroke: st.dots === 'hollow' ? col : c.th.ground, 'stroke-width': st.dots === 'hollow' ? 2 : 1.5, class: 'viz-dot' }); });
      }
    });
  });
  // Direct labels at the line ends, pushed apart where they would touch.
  if (direct) {
    const ends = ser.map(s => { const i = lastVal(s); return i < 0 ? null : { s, x: xp(i), y: stack ? f.y((s.top[i] + s.bot[i]) / 2) : f.y(s.top[i]) }; }).filter(Boolean);
    const ys = spread(ends.map(e => e.y), 16, f.y0 + 4, f.y1 - 2);
    ends.forEach((e, k) => {
      const col = tone(c, e.s.key, e.s.color), hl = isHl(c, e.s.key);
      if (Math.abs(ys[k] - e.y) > 3 || e.x < f.x1 - 2) S(c.gTop, 'line', { x1: r1(e.x + 5), y1: r1(e.y), x2: f.x1 + 5, y2: r1(ys[k]), stroke: col, 'stroke-width': 1, opacity: 0.7 });
      S(c.gTop, 'circle', { cx: f.x1 + 10, cy: r1(ys[k]), r: 3.5, fill: col });
      label(c, c.gTop, ellipsis(e.s.name, right - 20, hl ? c.fontB : c.font), f.x1 + 18, ys[k] + 4, { bold: hl, fill: c.hl && !hl ? c.th.muted : null });
    });
  } else if (ns === 1 && sp.labels !== false) {
    const i = lastVal(ser[0]);
    if (i >= 0) label(c, c.gTop, c.fy(ser[0].vals[i], true), xp(i) + 8, f.y(ser[0].top[i]) + 4, { bold: true });
  }
  d.cats.forEach((k, i) => {
    const rows = [], pts = [];
    ser.forEach(s => { if (s.vals[i] == null) return; const col = tone(c, s.key, s.color); rows.push([ns === 1 ? (d.yName || s.name) : s.name, c.fy(pct ? s.vals[i] / tot[i] : s.vals[i]), col]); pts.push({ x: xp(i), y: f.y(s.top[i]), color: col }); });
    if (rows.length) c.hit({ guide: xp(i), cx: xp(i), cy: pts[0].y, pts, title: d.full(i), rows: stack ? rows.reverse() : rows, row: ser[0].rows[i], y0: f.y0, y1: f.y1 });
  });
  c.tipMode = 'x'; c.H = f.H;
  const s0 = ser[0], li = lastVal(s0);
  c.say = ser.map(s => s.name).join(', ') + ' by ' + nameOf(c, sp.x) + ', ' + n + ' points' + (ns === 1 && li >= 0 ? ', latest ' + c.fy(s0.vals[li]) + ' at ' + d.full(li) : '');
}
TYPES.line = c => lineLike(c, false);
TYPES.step = c => lineLike(c, false);
TYPES.area = c => lineLike(c, true);

// ---------------------------------------------------------------- scatter and bubble
TYPES.scatter = function (c) {
  const sp = c.spec, xf = field(c, 'x'), yf = field(c, 'y'), zf = field(c, 'size', true), sf = field(c, 'series', true), lf = field(c, 'label', true);
  if (Array.isArray(yf) || Array.isArray(xf)) fail(Array.isArray(yf) ? 'y' : 'x', 'must be one field for a scatter plot.');
  const kind = kindOf(c.rows.map(r => r[xf]), sp.xType) === 'time' ? 'time' : 'num';
  const names = sf ? uniq(c.rows.map(r => str(r[sf]))) : [];
  const pts = c.rows.map(r => ({ r, x: kind === 'time' ? +toDate(r[xf], true) : num(r[xf]), y: num(r[yf]), z: zf ? num(r[zf]) : null })).filter(p => isNum(p.x) && isNum(p.y));
  if (!pts.length) fail('x', 'and y must both be numbers for a scatter plot. No row has a number in ' + xf + ' and in ' + yf + '.');
  const lg = logOk(c, kind === 'time' ? str(sp.log || '').replace('x', '') : sp.log, pts.map(p => p.x), pts.map(p => p.y));
  const ex = extent(pts.map(p => p.x)), ey = extent(pts.map(p => p.y)), zmax = Math.max.apply(null, pts.map(p => Math.abs(p.z || 0))) || 1;
  if (kind === 'time') c.fx = v => fmtDate(new Date(v), grainOf(pts.map(p => new Date(p.x)).sort((a, b) => a - b)));
  const f = frameXY(c, { lo: ey[0], hi: ey[1], zero: !!sp.zero, right: 14, yLabel: nameOf(c, yf) + (c.unit ? ' (' + c.unit + ')' : ''), xLabel: nameOf(c, xf), x: { kind, min: ex[0] - (/x/.test(lg) ? 0 : (ex[1] - ex[0]) * 0.04), max: ex[1] + (/x/.test(lg) ? 0 : (ex[1] - ex[0]) * 0.04), gridX: true, log: /x/.test(lg) }, log: /y/.test(lg) });
  const rmax = c.W < 420 ? 15 : 24, r0 = pts.length > 300 ? 2.5 : pts.length > 80 ? 3.5 : 4.5;
  pts.forEach(p => { p.rad = zf ? Math.max(2.5, Math.sqrt(Math.abs(p.z || 0) / zmax) * rmax) : r0; p.px = f.xs(p.x); p.py = f.y(p.y); });
  if (sf) claim(c, names);
  if (sf) c.legend = names.map((n, i) => ({ name: n, color: keyColor(c, names, n, colorOf(c, n, i)), shape: 'o' }));
  const op = c.st.fillOpacity != null ? c.st.fillOpacity : zf || pts.length > 60 ? 0.62 : 0.9, zfmt = formatter(c.fmt.size);
  pts.slice().sort((a, b) => b.rad - a.rad).forEach(p => {
    const key = lf ? str(p.r[lf]) : '', sk = sf ? str(p.r[sf]) : '', dimmed = c.hl && !(isHl(c, key) || isHl(c, sk));
    const col = dimmed ? c.th.dim : sf ? colorOf(c, sk, names.indexOf(sk)) : (tokenColor(c.th, sp.color) || c.th.s[0]);
    p.col = col; p.hl = c.hl && !dimmed;
    S(c.gMarks, 'circle', { cx: r1(p.px), cy: r1(p.py), r: r1(p.rad), fill: c.st.dots === 'hollow' ? c.th.ground : paint(c, col, 0), 'fill-opacity': c.st.dots === 'hollow' ? 0.4 : op, stroke: c.st.dots === 'hollow' ? col : c.th.ground, 'stroke-width': c.st.dots === 'hollow' ? 1.75 : 1, class: 'viz-dot' });
    const rows = [[nameOf(c, xf), c.fx(p.x)], [nameOf(c, yf), c.fy(p.y)]];
    if (zf) rows.push([nameOf(c, zf), zfmt(p.z)]);
    c.hit({ cx: p.px, cy: p.py, r: p.rad, title: key || sk || '', rows, row: p.r });
  });
  if (sp.trend && pts.length > 2 && !lg) {
    const mx = sum(pts.map(p => p.x)) / pts.length, my = sum(pts.map(p => p.y)) / pts.length, sxx = sum(pts.map(p => (p.x - mx) * (p.x - mx)));
    if (sxx) { const b = sum(pts.map(p => (p.x - mx) * (p.y - my))) / sxx, yy = x => f.y(my + b * (x - mx)); S(c.gMarks, 'line', { x1: r1(f.xs(ex[0])), y1: r1(yy(ex[0])), x2: r1(f.xs(ex[1])), y2: r1(yy(ex[1])), class: 'viz-ref viz-trend' }); }
  }
  if (lf && sp.labels !== false) pts.slice().sort((a, b) => (b.hl - a.hl) || (b.rad - a.rad)).forEach(p => {
    if (!(p.hl || pts.length <= 40)) return;
    const t = str(p.r[lf]), w = textW(t, p.hl ? c.fontB : c.font), right = p.px + p.rad + 5 + w <= c.W - 2;
    label(c, c.gTop, t, right ? p.px + p.rad + 5 : p.px - p.rad - 5, p.py + 4, { anchor: right ? 'start' : 'end', avoid: !p.hl, halo: true, bold: p.hl, w });
  });
  c.H = f.H;
  c.say = nameOf(c, yf) + ' against ' + nameOf(c, xf) + ', ' + pts.length + ' points';
};
ALIAS.bubble = 'scatter';

// ---------------------------------------------------------------- histogram
TYPES.histogram = function (c) {
  const sp = c.spec; if (sp.x == null && sp.y != null) sp.x = sp.y;
  const xf = field(c, 'x'), vals = c.rows.map(r => num(r[xf])).filter(isNum);
  if (!vals.length) fail('x', 'is ' + JSON.stringify(xf) + ', which holds no numbers to bin.');
  const ex = extent(vals), want = num(sp.bins) || clamp(Math.ceil(Math.log2(vals.length)) + 1, 5, c.W < 420 ? 12 : 24), t = niceTicks(ex[0], ex[1], want);
  const edges = t.ticks, counts = edges.slice(0, -1).map(() => 0);
  vals.forEach(v => { counts[Math.min(counts.length - 1, Math.floor((v - t.lo) / t.step + 1e-9))]++; });
  c.fx = formatter(c.fmt.x, c.unit); const cnt = formatter('');
  c.fy = cnt; c.unit = '';
  const f = frameXY(c, { lo: 0, hi: Math.max.apply(null, counts), zero: true, yLabel: sp.yLabel || 'Count', xLabel: nameOf(c, xf), x: { kind: 'num', min: t.lo, max: t.hi } });
  const col = tokenColor(c.th, sp.color) || c.th.s[0];
  counts.forEach((n, i) => {
    const a = f.xs(edges[i]) + 1, b = f.xs(edges[i + 1]) - 1, y = f.y(n);
    const m = n ? rect(c, c.gMarks, a, y, b - a, f.base - y, col, { end: 'up' }) : null;
    c.hit({ box: [a, Math.min(y, f.base - 14), b - a, Math.max(f.base - y, 14)], title: c.fx(edges[i], true) + ' to ' + c.fx(edges[i + 1]), rows: [['Count', cnt(n), col], ['Share', formatter('pct.0')(n / vals.length)]], el: m });
  });
  c.table = { cols: ['From', 'To', 'Count'], rows: counts.map((n, i) => [edges[i], edges[i + 1], n]) };
  c.H = f.H;
  c.say = 'Distribution of ' + nameOf(c, xf) + ', ' + vals.length + ' values from ' + c.fx(ex[0]) + ' to ' + c.fx(ex[1]);
};

// ---------------------------------------------------------------- strip (beeswarm) and box: one row per group
function groups(c) {
  const sp = c.spec, gf = field(c, 'x', true), yf = field(c, 'y');
  if (Array.isArray(yf)) fail('y', 'must be one numeric field here.');
  const keys = gf ? uniq(c.rows.map(r => str(r[gf]))) : [''], by = new Map(keys.map(k => [k, []]));
  c.rows.forEach(r => { const v = num(r[yf]); if (v != null) by.get(gf ? str(r[gf]) : '').push({ v, r }); });
  const list = keys.map(k => ({ key: k, pts: by.get(k).sort((a, b) => a.v - b.v) })).filter(g => g.pts.length);
  if (!list.length) fail('y', 'is ' + JSON.stringify(yf) + ', which holds no numbers.');
  list.forEach(g => { const v = g.pts.map(p => p.v); g.n = v.length; g.q1 = quantile(v, 0.25); g.med = quantile(v, 0.5); g.q3 = quantile(v, 0.75); g.min = v[0]; g.max = v[v.length - 1]; });
  if (sp.sort === 'asc' || sp.sort === 'desc') list.sort((a, b) => sp.sort === 'asc' ? a.med - b.med : b.med - a.med);
  const all = [].concat.apply([], list.map(g => [g.min, g.max]));
  return { list, yf, gf, ex: extent(all) };
}
TYPES.strip = function (c) {
  const sp = c.spec, G = groups(c), lf = field(c, 'label', true), sf = field(c, 'series', true), most = Math.max.apply(null, G.list.map(g => g.n));
  const rad = most > 250 ? 2.4 : most > 80 ? 3.2 : 4.2, rowH = sp.rowHeight || (most > 60 ? 76 : most > 12 ? 58 : 40), swarm = !sp.jitter && most <= 600;
  const f = frameRows(c, { labels: G.list.map(g => g.key), lo: G.ex[0], hi: G.ex[1], zero: !!sp.zero, kind: 'num', axis: true, rowH, right: 14 });
  const names = sf ? uniq(c.rows.map(r => str(r[sf]))) : [];
  if (sf) claim(c, names);
  if (sf) c.legend = names.map((n, i) => ({ name: n, color: keyColor(c, names, n, colorOf(c, n, i)), shape: 'o' }));
  G.list.forEach((g, gi) => {
    const b = f.band(gi), mid = b[0] + b[1] / 2, lim = b[1] / 2 - rad - 1, placed = [], D = rad * 2 + 0.8;
    g.pts.forEach((p, i) => {
      const x = f.val(p.v); let off = 0;
      if (swarm) {
        const near = placed.filter(q => Math.abs(q.x - x) < D), cand = [0];
        near.forEach(q => { const h = Math.sqrt(D * D - (q.x - x) * (q.x - x)); cand.push(q.o + h, q.o - h); });
        cand.sort((a, b2) => Math.abs(a) - Math.abs(b2));
        off = cand.find(o => near.every(q => (q.o - o) * (q.o - o) + (q.x - x) * (q.x - x) >= D * D - 0.01));
        if (off == null || Math.abs(off) > lim) off = ((i * 7919) % 100 / 50 - 1) * lim;
      } else off = (((i * 7919 + gi * 131) % 1000) / 500 - 1) * lim * 0.8;
      placed.push({ x, o: off });
      const key = lf ? str(p.r[lf]) : '', sk = sf ? str(p.r[sf]) : '', dimmed = c.hl && !(isHl(c, key) || isHl(c, g.key) || isHl(c, sk));
      const col = dimmed ? c.th.dim : sf ? colorOf(c, sk, names.indexOf(sk)) : (tokenColor(c.th, sp.color) || c.th.s[0]);
      S(c.gMarks, 'circle', { cx: r1(x), cy: r1(mid + off), r: rad, fill: c.st.dots === 'hollow' ? c.th.ground : col, 'fill-opacity': swarm ? 0.92 : 0.55, stroke: c.st.dots === 'hollow' ? col : c.th.ground, 'stroke-width': c.st.dots === 'hollow' ? 1.5 : 0.75, class: 'viz-dot' });
      c.hit({ cx: x, cy: mid + off, r: rad, title: key || g.key || nameOf(c, G.yf), rows: [[nameOf(c, G.yf), c.fy(p.v), col]], row: p.r });
    });
    if (g.n >= 3 && sp.median !== false) {
      const x = f.val(g.med);
      S(c.gTop, 'line', { x1: r1(x), x2: r1(x), y1: r1(b[0] + 3), y2: r1(b[0] + b[1] - 3), stroke: c.th.ink, 'stroke-width': 2, class: 'viz-median' });
      if (sp.labels !== false) label(c, c.gTop, c.fy(g.med, true), x + 5, b[0] + 11, { bold: true, halo: true, plate: true, cls: 'viz-median-label' });
    }
  });
  c.H = f.H;
  c.say = 'Each dot is one value of ' + nameOf(c, G.yf) + (G.gf ? ' by ' + nameOf(c, G.gf) : '') + ', ' + sum(G.list.map(g => g.n)) + ' values, the rule marks the median';
};
ALIAS.beeswarm = 'strip';
TYPES.box = function (c) {
  const sp = c.spec, G = groups(c), f = frameRows(c, { labels: G.list.map(g => g.key), lo: G.ex[0], hi: G.ex[1], zero: !!sp.zero, kind: 'num', axis: true, rowH: 40, right: 14 });
  const base = tokenColor(c.th, sp.color) || c.th.s[0];
  G.list.forEach((g, gi) => {
    const b = f.band(gi), mid = b[0] + b[1] / 2, col = tone(c, g.key, base), X = f.val;
    const dot = (v, hollow) => S(c.gMarks, 'circle', { cx: r1(X(v)), cy: r1(mid), r: 3.4, fill: hollow ? c.th.ground : col, stroke: col, 'stroke-width': 1.5, class: 'viz-dot' });
    if (g.n < 5) g.pts.forEach(p => dot(p.v, false));   // too few values for quartiles to mean anything: show them all
    else {
      const iqr = g.q3 - g.q1, wl = g.pts.find(p => p.v >= g.q1 - 1.5 * iqr).v, wh = g.pts.slice().reverse().find(p => p.v <= g.q3 + 1.5 * iqr).v;
      S(c.gMarks, 'path', { d: 'M' + r1(X(wl)) + ' ' + r1(mid) + 'H' + r1(X(g.q1)) + 'M' + r1(X(g.q3)) + ' ' + r1(mid) + 'H' + r1(X(wh)) + 'M' + r1(X(wl)) + ' ' + (mid - 5) + 'v10M' + r1(X(wh)) + ' ' + (mid - 5) + 'v10', stroke: col, 'stroke-width': 1.5, fill: 'none' });
      rect(c, c.gMarks, X(g.q1), mid - 10, X(g.q3) - X(g.q1), 20, col, { end: 'all', fill: c.st.texture === 'solid' ? mix(col, c.th.ground, 0.62) : null, flat: true }).setAttribute('stroke', col);
      S(c.gMarks, 'line', { x1: r1(X(g.med)), x2: r1(X(g.med)), y1: mid - 12, y2: mid + 12, stroke: c.th.ink, 'stroke-width': 2.5, class: 'viz-median' });
      g.pts.forEach(p => { if (p.v < wl || p.v > wh) dot(p.v, true); });
    }
    c.hit({ box: [X(g.min) - 4, b[0] + 4, X(g.max) - X(g.min) + 8, b[1] - 8], title: g.key || nameOf(c, G.yf), rows: [['Values', str(g.n)], ['Highest', c.fy(g.max)], ['Upper quartile', c.fy(g.q3)], ['Median', c.fy(g.med)], ['Lower quartile', c.fy(g.q1)], ['Lowest', c.fy(g.min)]] });
  });
  c.table = { cols: [G.gf ? nameOf(c, G.gf) : 'Group', 'Values', 'Lowest', 'Lower quartile', 'Median', 'Upper quartile', 'Highest'], rows: G.list.map(g => [g.key || 'All', g.n, g.min, g.q1, g.med, g.q3, g.max]) };
  c.H = f.H;
  c.say = 'Spread of ' + nameOf(c, G.yf) + (G.gf ? ' by ' + nameOf(c, G.gf) : '') + ': box from lower to upper quartile, rule at the median';
};

// ---------------------------------------------------------------- dumbbell: two values per row and the gap between
TYPES.dumbbell = function (c) {
  const sp = c.spec, xf = field(c, 'x'), yf = arr(field(c, 'y'));
  if (yf.length !== 2) fail('y', 'must name exactly two fields for a dumbbell: [from, to].');
  let rows = c.rows.map(r => ({ r, k: str(r[xf]), a: num(r[yf[0]]), b: num(r[yf[1]]) })).filter(o => o.a != null || o.b != null);
  if (sp.sort) rows.sort((p, q) => sp.sort === 'gap' ? (q.b - q.a) - (p.b - p.a) : sp.sort === 'asc' ? p.b - q.b : q.b - p.b);
  const ex = extent([].concat.apply([], rows.map(o => [o.a, o.b]))), ca = tokenColor(c.th, arr(sp.colors)[0]) || c.th.muted, cb = tokenColor(c.th, arr(sp.colors)[1]) || c.th.s[0];
  const showVal = sp.labels !== false && c.W >= 420, vw = showVal ? textW(c.fy(ex[1], true), c.fontB) + 12 : 14;
  const f = frameRows(c, { labels: rows.map(o => o.k), lo: ex[0], hi: ex[1], zero: !!sp.zero, kind: 'num', axis: true, rowH: 30, right: vw });
  c.legend = [{ name: nameOf(c, yf[0]), color: ca, shape: 'o' }, { name: nameOf(c, yf[1]), color: cb }];
  rows.forEach((o, i) => {
    const b = f.band(i), y = b[0] + b[1] / 2, dimmed = c.hl && !isHl(c, o.k), A = dimmed ? c.th.dim : ca, B = dimmed ? c.th.dim : cb;
    const xa = o.a != null ? f.val(o.a) : null, xb = o.b != null ? f.val(o.b) : null;
    if (xa != null && xb != null) S(c.gMarks, 'line', { x1: r1(xa), x2: r1(xb), y1: y, y2: y, stroke: dimmed ? c.th.dim : mix(cb, c.th.ground, 0.55), 'stroke-width': 4, 'stroke-linecap': 'round', class: 'viz-link' });
    if (xa != null) S(c.gMarks, 'circle', { cx: r1(xa), cy: y, r: 5, fill: c.th.ground, stroke: A, 'stroke-width': 2, class: 'viz-dot' });
    if (xb != null) S(c.gMarks, 'circle', { cx: r1(xb), cy: y, r: 6, fill: B, stroke: c.th.ground, 'stroke-width': 1.5, class: 'viz-dot' });
    if (showVal && xb != null) { const rightward = xa == null || xb >= xa; label(c, c.gTop, c.fy(o.b, true), rightward ? xb + 11 : xb - 11, y + 4, { anchor: rightward ? 'start' : 'end', bold: true, fill: dimmed ? c.th.muted : null }); }
    const rowsT = [[nameOf(c, yf[0]), c.fy(o.a), A], [nameOf(c, yf[1]), c.fy(o.b), B]];
    if (o.a != null && o.b != null) rowsT.push(['Change', (o.b - o.a > 0 ? '+' : '') + c.fy(o.b - o.a)]);
    c.hit({ box: [Math.min(xa == null ? xb : xa, xb == null ? xa : xb) - 8, b[0] + 2, Math.abs((xb == null ? xa : xb) - (xa == null ? xb : xa)) + 16, b[1] - 4], title: o.k, rows: rowsT, row: o.r });
  });
  c.H = f.H;
  c.say = nameOf(c, yf[0]) + ' and ' + nameOf(c, yf[1]) + ' for each ' + nameOf(c, xf) + ', ' + rows.length + ' rows';
};

// ---------------------------------------------------------------- timeline (gantt): spans and milestones on a shared axis
TYPES.timeline = function (c) {
  const sp = c.spec, xf = field(c, 'x'), af = field(c, 'start'), bf = field(c, 'end', true), sf = field(c, 'series', true);
  const time = kindOf(c.rows.map(r => r[af]), sp.xType) !== 'num', get = v => time ? (toDate(v, true) ? +toDate(v, true) : null) : num(v);
  const items = c.rows.map(r => ({ r, k: str(r[xf]), a: get(r[af]), b: bf ? get(r[bf]) : null })).filter(o => o.a != null);
  if (!items.length) fail('start', 'is ' + JSON.stringify(af) + ', which holds no ' + (time ? 'dates (use YYYY-MM-DD)' : 'numbers') + '.');
  const keys = uniq(items.map(o => o.k)), names = sf ? uniq(items.map(o => str(o.r[sf]))) : [];
  let ex = extent([].concat.apply([], items.map(o => [o.a, o.b])));
  arr(sp.refs).forEach(r => arr(r && (r.x != null ? r.x : r.y)).forEach(v => { const q = get(v); if (q != null) ex = [Math.min(ex[0], q), Math.max(ex[1], q)]; }));
  const span = (ex[1] - ex[0]) || (time ? DAY : 1); ex = [ex[0] - span * 0.02, ex[1] + span * 0.02];
  const grain = time ? grainOf(items.map(o => new Date(o.a)).sort((a, b) => a - b)) : null, show = v => time ? fmtDate(new Date(v), grain === 'hour' ? 'hour' : 'day') : c.fy(v);
  const f = frameRows(c, { labels: keys, lo: ex[0], hi: ex[1], kind: time ? 'time' : 'num', axis: true, rowH: 30, right: 12 });
  if (sf) claim(c, names);
  if (sf) c.legend = names.map((n, i) => ({ name: n, color: keyColor(c, names, n, colorOf(c, n, i)) }));
  items.forEach(o => {
    const b = f.band(keys.indexOf(o.k)), sk = sf ? str(o.r[sf]) : '', dimmed = c.hl && !(isHl(c, o.k) || isHl(c, sk));
    const col = dimmed ? c.th.dim : sf ? colorOf(c, sk, names.indexOf(sk)) : (tokenColor(c.th, sp.color) || c.th.s[0]);
    const xa = f.val(o.a), y = b[0] + b[1] / 2, rows = [];
    if (o.b == null || o.b === o.a) {
      S(c.gMarks, 'path', { d: 'M' + r1(xa) + ' ' + (y - 8) + 'l8 8l-8 8l-8 -8Z', fill: col, stroke: c.th.ground, 'stroke-width': 1.5, class: 'viz-mark viz-milestone' });
      rows.push(['Date', show(o.a), col]); c.hit({ cx: xa, cy: y, r: 9, title: o.k, rows, row: o.r });
    } else {
      const xb = f.val(o.b), w = Math.max(3, xb - xa);
      rect(c, c.gMarks, xa, y - 8, w, 16, col, { end: 'all', i: names.indexOf(sk) });
      rows.push(['Start', show(o.a), col], ['End', show(o.b)]);
      if (time) { const dd = (o.b - o.a) / DAY; rows.push(['Length', dd >= 2 ? Math.round(dd) + ' days' : r1(dd * 24) + ' hours']); }
      c.hit({ box: [xa, y - 11, w, 22], title: o.k, rows, row: o.r });
    }
  });
  c.H = f.H;
  c.say = 'Timeline of ' + items.length + ' items from ' + show(Math.min.apply(null, items.map(o => o.a))) + ' to ' + show(Math.max.apply(null, items.map(o => o.b == null ? o.a : o.b)));
};
ALIAS.gantt = 'timeline';

// ---------------------------------------------------------------- colour ramps for heatmap, calendar, treemap
// Sequential: from the ground towards one colour, so it works on light and dark alike. Diverging: two colours
// either side of a neutral middle.
function ramp(c, vals, o) {
  const sp = c.spec, ex = extent(vals), div = sp.diverging != null ? !!sp.diverging : ex[0] < 0;
  const hi = tokenColor(c.th, arr(sp.colors)[0] || sp.color) || c.th.s[0], lo = tokenColor(c.th, arr(sp.colors)[1]) || c.th.s[1];
  const a = div ? 0 : (o && o.zero ? Math.min(0, ex[0]) : ex[0]), m = div ? Math.max(Math.abs(ex[0]), Math.abs(ex[1])) || 1 : (ex[1] - a) || 1;
  const fn = v => { const t = clamp(div ? Math.abs(v) / m : (v - a) / m, 0, 1); return mix(c.th.ground, div && v < 0 ? lo : hi, 0.12 + 0.88 * t); };
  fn.lo = div ? -m : a; fn.hi = div ? m : a + m;
  return fn;
}
// A small scale key: low value, five steps, high value.
function rampKey(c, g, x, y, r, fmt) {
  const a = fmt(r.lo, true), b = fmt(r.hi), wa = textW(a, c.font);
  S(g, 'text', { x, y: y + 10, class: 'viz-tick', text: a });
  for (let i = 0; i < 5; i++) S(g, 'rect', { x: r1(x + wa + 6 + i * 15), y, width: 14, height: 11, rx: Math.min(c.st.corner, 2), fill: r(r.lo + (r.hi - r.lo) * i / 4) });
  S(g, 'text', { x: r1(x + wa + 6 + 75 + 5), y: y + 10, class: 'viz-tick', text: b });
}

// ---------------------------------------------------------------- heatmap: two categories and a value
TYPES.heatmap = function (c) {
  const sp = c.spec, xf = field(c, 'x'), yf = field(c, 'y'), vf = field(c, 'value');
  const kind = kindOf(c.rows.map(r => r[xf]), sp.xType), kx = v => kind === 'time' ? +toDate(v, true) : kind === 'num' ? num(v) : str(v);
  let xs = uniq(c.rows.map(r => kx(r[xf]))); if (kind !== 'cat') xs.sort((a, b) => a - b);
  const ys = uniq(c.rows.map(r => str(r[yf]))), cell = new Map();
  c.rows.forEach(r => { const v = num(r[vf]); if (v == null) return; const k = kx(r[xf]) + '\u0001' + str(r[yf]), o = cell.get(k); if (o) o.v += v; else cell.set(k, { v, r }); });
  if (!cell.size) fail('value', 'is ' + JSON.stringify(vf) + ', which holds no numbers.');
  const fv = formatter(c.fmt.value || c.fmt.y, c.unit), r = ramp(c, Array.from(cell.values()).map(o => o.v));
  const dates = kind === 'time' ? xs.map(t => new Date(t)) : null, grain = dates ? grainOf(dates) : null;
  const xl = dates ? dateLabels(dates, grain) : xs.map(k => ({ label: str(k) })), full = i => dates ? fmtDate(dates[i], grain) : str(xs[i]);
  const left = Math.ceil(Math.min(Math.max.apply(null, ys.map(l => textW(l, c.font))), c.W * 0.32)) + 10, cw = (c.W - left) / xs.length;
  const ch = sp.rowHeight || (c.compact ? 22 : clamp(Math.round(cw * 0.8), 26, 40)), anySub = xl.some(l => l.sub), top = anySub ? 36 : 20;
  const maxX = Math.max.apply(null, xl.map(l => textW(l.label, c.font)));
  let every = 1, cut = 0;
  if (maxX + 6 > cw) { if (kind !== 'cat' || cw < 30) every = Math.ceil((maxX + 8) / cw); else cut = cw - 4; }
  xl.forEach((l, i) => {
    if (i % every) return;
    S(c.gGrid, 'text', { x: r1(left + cw * (i + 0.5)), y: anySub ? 28 : 12, 'text-anchor': 'middle', class: 'viz-tick', text: cut ? ellipsis(l.label, cut, c.font) : l.label });
    if (l.sub) S(c.gGrid, 'text', { x: r1(left + cw * (i + 0.5)), y: 12, 'text-anchor': 'middle', class: 'viz-tick', text: l.sub });
  });
  const showVal = sp.labels !== false && Math.max.apply(null, Array.from(cell.values()).map(o => textW(fv(o.v, true), c.font))) + 6 <= cw - 2;
  ys.forEach((yk, j) => {
    const y = top + j * ch;
    S(c.gGrid, 'text', { x: left - 10, y: r1(y + ch / 2), dy: '0.35em', 'text-anchor': 'end', class: isHl(c, yk) ? 'viz-val' : null, text: ellipsis(yk, left - 10, c.font) });
    xs.forEach((xk, i) => {
      const o = cell.get(xk + '\u0001' + yk), x = left + i * cw;
      if (!o) { S(c.gMarks, 'rect', { x: r1(x + 1.5), y: y + 1.5, width: r1(cw - 3), height: ch - 3, rx: Math.min(c.st.corner, 4), fill: 'none', class: 'viz-grid viz-missing', 'stroke-dasharray': '2 3' }); return; }
      const fill = r(o.v);
      rect(c, c.gMarks, x + 1, y + 1, cw - 2, ch - 2, fill, { r: Math.min(c.st.corner, 4), fill, flat: true });
      if (showVal) S(c.gMarks, 'text', { x: r1(x + cw / 2), y: r1(y + ch / 2), dy: '0.35em', 'text-anchor': 'middle', fill: onFill(c, fill), text: fv(o.v, true) });
      c.hit({ box: [x + 1, y + 1, cw - 2, ch - 2], title: yk + ', ' + full(i), rows: [[nameOf(c, vf), fv(o.v), fill]], row: o.r });
    });
  });
  const ky = top + ys.length * ch + 10;
  rampKey(c, c.gGrid, left, ky, r, fv);
  c.H = ky + 16;
  c.say = nameOf(c, vf) + ' for each ' + nameOf(c, yf) + ' and ' + nameOf(c, xf) + ', ' + ys.length + ' by ' + xs.length + ' cells, darker is higher';
};

// ---------------------------------------------------------------- calendar heatmap: one cell per day
TYPES.calendar = function (c) {
  const sp = c.spec, xf = field(c, 'x'), yf = field(c, 'y'), by = new Map();
  const key = d => d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate();
  c.rows.forEach(r => { const d = toDate(r[xf], true), v = num(r[yf]); if (!d || v == null) return; const k = key(d), o = by.get(k); if (o) o.v += v; else by.set(k, { v, r, d }); });
  if (!by.size) fail('x', 'is ' + JSON.stringify(xf) + ', which must hold dates (YYYY-MM-DD) with a number in ' + JSON.stringify(yf) + '.');
  const ds = Array.from(by.values()).map(o => +o.d), first = new Date(Math.min.apply(null, ds)), last = new Date(Math.max.apply(null, ds));
  const start = new Date(first.getFullYear(), first.getMonth(), first.getDate() - (first.getDay() + 6) % 7);   // Monday on or before
  const weeks = Math.ceil(((last - start) / DAY + 1.01) / 7), left = 34, vs = Array.from(by.values()).map(o => o.v), vx = extent(vs), r = ramp(c, vs, { zero: vx[0] >= 0 && vx[0] < (vx[1] - vx[0]) * 2 });   // from zero unless the values sit far above it
  let per = weeks, cs = Math.floor((c.W - left) / weeks);
  if (cs < 11) { per = Math.max(4, Math.floor((c.W - left) / 14)); per = Math.ceil(weeks / Math.ceil(weeks / per)); cs = Math.floor((c.W - left) / per); }   // too small to read: wrap into equal blocks
  cs = Math.min(cs, 20);
  const blocks = Math.ceil(weeks / per), bh = 18 + 7 * cs + 12, wd = ['Mon', '', 'Wed', '', 'Fri', '', ''];
  for (let b = 0; b < blocks; b++) {
    const top = b * bh + 18; let edge = -Infinity;
    wd.forEach((t, i) => { if (t) S(c.gGrid, 'text', { x: 0, y: r1(top + i * cs + cs / 2), dy: '0.35em', class: 'viz-tick', text: t }); });
    for (let w = b * per; w < Math.min(weeks, (b + 1) * per); w++) {
      const x = left + (w - b * per) * cs;
      for (let i = 0; i < 7; i++) {
        const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + w * 7 + i);
        if (d < first || d > last) continue;
        if (d.getDate() === 1 || (w === 0 && i === (first.getDay() + 6) % 7)) {
          const t = MON[d.getMonth()] + (d.getMonth() === 0 || w === 0 ? ' ' + d.getFullYear() : '');
          if (x > edge + 8 && (d.getDate() === 1 || new Date(d.getFullYear(), d.getMonth() + 1, 1) - d > 14 * DAY)) { S(c.gGrid, 'text', { x, y: top - 6, class: 'viz-tick', text: t }); edge = x + textW(t, c.font); }
        }
        const o = by.get(key(d)), y = top + i * cs, round = c.st.cell === 'round' ? cs : Math.min(c.st.corner, 3);
        const m = S(c.gMarks, 'rect', { x: x + 1, y: y + 1, width: cs - 2, height: cs - 2, rx: round, fill: o ? r(o.v) : 'none', class: o ? 'viz-mark' : 'viz-grid viz-missing' });
        if (o && isHl(c, sp.x && str(o.r[xf]))) m.setAttribute('stroke', c.th.ink);
        c.hit({ box: [x + 1, y + 1, cs - 2, cs - 2], title: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()] + ', ' + fmtDate(d, 'day'), rows: [[nameOf(c, yf), o ? c.fy(o.v) : 'no data', o ? r(o.v) : null]], row: o && o.r });
      }
    }
  }
  rampKey(c, c.gGrid, left, blocks * bh + 4, r, c.fy);
  c.H = blocks * bh + 20;
  c.say = nameOf(c, yf) + ' for each day from ' + fmtDate(first, 'day') + ' to ' + fmtDate(last, 'day') + ', darker is higher, outlined days have no data';
};

// ---------------------------------------------------------------- slope: the same things at two moments
TYPES.slope = function (c) {
  const sp = c.spec, xf = field(c, 'x'), yf = arr(field(c, 'y'));
  if (yf.length !== 2) fail('y', 'must name exactly two fields for a slope chart: [before, after].');
  const rows = c.rows.map(r => ({ r, k: str(r[xf]), a: num(r[yf[0]]), b: num(r[yf[1]]) })).filter(o => o.a != null && o.b != null);
  if (!rows.length) fail('y', 'fields ' + yf.join(' and ') + ' hold no rows with a number in both.');
  const narrow = c.W < 480, ex = extent([].concat.apply([], rows.map(o => [o.a, o.b])));
  const lt = o => (narrow ? '' : o.k + '  ') + c.fy(o.a, true), rt = o => c.fy(o.b, true) + '  ' + o.k;
  const ha = nameOf(c, yf[0]), hb = nameOf(c, yf[1]);
  const lm = Math.min(Math.max(textW(ha, c.fontB) - 6, Math.max.apply(null, rows.map(o => textW(lt(o), c.fontB)))) + 12, c.W * 0.36);
  const rm = Math.min(Math.max(textW(hb, c.fontB) - 6, Math.max.apply(null, rows.map(o => textW(rt(o), c.fontB)))) + 12, c.W * (narrow ? 0.48 : 0.36));
  const x0 = Math.ceil(lm), x1 = c.W - Math.ceil(rm), top = 30, PH = sp.height || clamp(rows.length * 24, c.compact ? 150 : 230, 440);
  const lo = sp.zero ? Math.min(0, ex[0]) : ex[0], hi = ex[1] === lo ? lo + 1 : ex[1], y = v => top + 8 + (hi - v) / (hi - lo) * (PH - 16);
  S(c.gGrid, 'line', { x1: x0, x2: x0, y1: top, y2: top + PH, class: 'viz-grid' }); S(c.gGrid, 'line', { x1, x2: x1, y1: top, y2: top + PH, class: 'viz-grid' });
  S(c.gGrid, 'text', { x: x0 + 6, y: 14, 'text-anchor': 'end', class: 'viz-tick viz-val', text: ha }); S(c.gGrid, 'text', { x: x1 - 6, y: 14, class: 'viz-tick viz-val', text: hb });
  const ya = spread(rows.map(o => y(o.a)), 15, top + 6, top + PH - 2), yb = spread(rows.map(o => y(o.b)), 15, top + 6, top + PH - 2);
  const up = tokenColor(c.th, arr(sp.colors)[0]), down = tokenColor(c.th, arr(sp.colors)[1]), base = tokenColor(c.th, sp.color) || c.th.s[0];
  rows.map((o, i) => i).sort((p, q) => isHl(c, rows[p].k) - isHl(c, rows[q].k)).forEach(i => {
    const o = rows[i], hl = isHl(c, o.k), dimmed = c.hl && !hl, col = dimmed ? c.th.dim : (o.b >= o.a ? up : down) || base, pa = y(o.a), pb = y(o.b);
    S(c.gMarks, 'line', { x1: x0, y1: r1(pa), x2: x1, y2: r1(pb), stroke: col, 'stroke-width': dimmed ? 1.5 : c.st.lineWidth, 'stroke-linecap': 'round', class: 'viz-line' });
    [[x0, pa], [x1, pb]].forEach(p => S(c.gMarks, 'circle', { cx: p[0], cy: r1(p[1]), r: dimmed ? 2.5 : 4, fill: c.st.dots === 'hollow' ? c.th.ground : col, stroke: c.st.dots === 'hollow' ? col : c.th.ground, 'stroke-width': 1.5, class: 'viz-dot' }));
    const fill = dimmed ? c.th.muted : null, font = hl ? c.fontB : c.font;
    S(c.gTop, 'text', { x: x0 - 10, y: r1(ya[i] + 4), 'text-anchor': 'end', class: hl ? 'viz-val' : null, fill, text: narrow ? lt(o) : ellipsis(lt(o), x0 - 12, font) });
    S(c.gTop, 'text', { x: x1 + 10, y: r1(yb[i] + 4), class: hl ? 'viz-val' : null, fill, text: ellipsis(rt(o), c.W - x1 - 12, font) });
    c.hit({ seg: [x0, pa, x1, pb], cx: (x0 + x1) / 2, cy: (pa + pb) / 2, pts: [{ x: x0, y: pa, color: col }, { x: x1, y: pb, color: col }], title: o.k, rows: [[ha, c.fy(o.a), col], [hb, c.fy(o.b), col], ['Change', (o.b > o.a ? '+' : '') + c.fy(o.b - o.a)]], row: o.r });
  });
  c.H = Math.max(top + PH, Math.max.apply(null, ya.concat(yb)) + 8) + 4;
  c.say = nameOf(c, xf) + ' from ' + ha + ' to ' + hb + ', ' + rows.length + ' lines';
};

// ---------------------------------------------------------------- bullet (progress): a value against a target and a scale
TYPES.bullet = function (c) {
  const sp = c.spec, xf = field(c, 'x', true), yf = field(c, 'y');
  const pick = (key, r) => { const v = sp[key]; return v == null ? null : typeof v === 'string' && c.cols.indexOf(v) >= 0 ? num(r[v]) : num(v); };
  const rows = c.rows.map(r => ({ r, k: xf ? str(r[xf]) : nameOf(c, yf), v: num(r[yf]), t: pick('target', r), m: pick('max', r) })).filter(o => o.v != null);
  if (!rows.length) fail('y', 'is ' + JSON.stringify(yf) + ', which holds no numbers.');
  const common = niceTicks(0, Math.max.apply(null, rows.map(o => Math.max(o.v, o.t || 0))), 4).hi, base = tokenColor(c.th, sp.color) || c.th.s[0];
  const track = mix(c.th.line, c.th.ground, 0.25), rowH = 48;
  rows.forEach((o, i) => {
    const y = i * rowH, max = o.m || common, X = v => clamp(v / max, 0, 1) * c.W, dimmed = c.hl && !isHl(c, o.k), col = dimmed ? c.th.dim : base;
    const tail = o.t != null ? 'of ' + c.fy(o.t) : o.m != null ? 'of ' + c.fy(o.m) : '', tw = tail ? textW(tail, c.font) + 5 : 0, vt = c.fy(o.v, !!tail), vw = textW(vt, c.fontB);
    S(c.gGrid, 'text', { x: 0, y: y + 13, class: isHl(c, o.k) ? 'viz-val' : null, text: ellipsis(o.k, c.W - tw - vw - 14, c.font) });
    if (tail) S(c.gGrid, 'text', { x: c.W, y: y + 13, 'text-anchor': 'end', class: 'viz-tick', text: tail });
    S(c.gGrid, 'text', { x: c.W - tw, y: y + 13, 'text-anchor': 'end', class: 'viz-val', text: vt });
    rect(c, c.gGrid, 0, y + 21, c.W, 12, track, { fill: track, flat: true, cls: 'viz-track' });
    arr(sp.ranges).map(num).filter(isNum).sort((a, b) => b - a).forEach((v, j) => rect(c, c.gGrid, 0, y + 21, X(v), 12, track, { fill: mix(c.th.line, c.th.ink, 0.12 + j * 0.14), flat: true, cls: 'viz-range' }));
    if (o.v > 0) rect(c, c.gMarks, 0, y + 21, Math.max(2, X(o.v)), 12, col, { end: 'all' });
    if (o.t != null) S(c.gTop, 'line', { x1: r1(clamp(X(o.t), 1.5, c.W - 1.5)), x2: r1(clamp(X(o.t), 1.5, c.W - 1.5)), y1: y + 17, y2: y + 37, stroke: c.th.ink, 'stroke-width': 3, class: 'viz-target' });
    const tip = [[nameOf(c, yf), c.fy(o.v), col]];
    if (o.t != null) tip.push(['Target', c.fy(o.t)], ['Of target', formatter('pct')(o.t ? o.v / o.t : 0)]); else if (o.m != null) tip.push(['Out of', c.fy(o.m)], ['Share', formatter('pct')(o.v / o.m)]);
    c.hit({ box: [0, y + 19, c.W, 16], title: o.k, rows: tip, row: o.r });
  });
  c.H = rows.length * rowH - 8;
  c.say = rows.length + (rows.length === 1 ? ' measure' : ' measures') + ' against ' + (sp.target != null ? 'a target' : 'a maximum') + ': ' + rows.slice(0, 4).map(o => o.k + ' ' + c.fy(o.v)).join(', ');
};
ALIAS.progress = 'bullet';

// ---------------------------------------------------------------- waffle: parts of a whole as 100 cells
TYPES.waffle = function (c) {
  const sp = c.spec, xf = field(c, 'x', true), yf = field(c, 'y'), agg = new Map();
  c.rows.forEach(r => { const v = num(r[yf]), k = xf ? str(r[xf]) : nameOf(c, yf); if (v != null && v > 0) agg.set(k, (agg.get(k) || 0) + v); });
  let parts = Array.from(agg, e => ({ k: e[0], v: e[1] })), total = sum(parts.map(p => p.v));
  if (!parts.length) fail('y', 'is ' + JSON.stringify(yf) + ', which holds no positive numbers to share out.');
  if (num(sp.total) != null && +sp.total > total) { parts.push({ k: sp.restLabel || 'Rest', v: sp.total - total, rest: true }); total = +sp.total; }
  // Largest remainder, so the cells always add up to exactly 100.
  parts.forEach(p => { p.exact = p.v / total * 100; p.n = Math.floor(p.exact); });
  parts.slice().sort((a, b) => (b.exact - b.n) - (a.exact - a.n)).slice(0, 100 - sum(parts.map(p => p.n))).forEach(p => { p.n++; });
  const side = c.W >= 480, g = Math.min(side ? 250 : 280, c.W), cs = g / 10, keyX = side ? g + 28 : 0, pct = formatter('pct.0');
  let n = 0;
  claim(c, parts.filter(p => !p.rest).map(p => p.k));
  // The parts that step back stay apart from each other: each a little darker than the one before.
  const quiet = c.hl ? parts.filter(p => !p.rest && !c.hl.has(str(p.k))) : [];
  parts.forEach((p, i) => {
    const dimmed = c.hl && !isHl(c, p.k); p.col = p.rest ? mix(c.th.line, c.th.ground, 0.2) : dimmed ? mix(c.th.dim, c.th.ink, quiet.length > 1 ? 0.3 * quiet.indexOf(p) / (quiet.length - 1) : 0) : colorOf(c, p.k, i); p.boxes = [];
    for (let j = 0; j < p.n; j++, n++) {
      const x = (n % 10) * cs, y = Math.floor(n / 10) * cs;
      if (c.st.cell === 'round') S(c.gMarks, 'circle', { cx: r1(x + cs / 2), cy: r1(y + cs / 2), r: r1(cs / 2 - 1.5), fill: paint(c, p.col, i), class: 'viz-mark' });
      else rect(c, c.gMarks, x + 1.5, y + 1.5, cs - 3, cs - 3, p.col, { r: Math.min(c.st.corner, 4), i, fill: p.rest ? p.col : null, flat: p.rest });
      p.boxes.push([x + 1.5, y + 1.5, cs - 3, cs - 3]);
    }
    const ky = side ? 14 + i * 24 : g + 22 + i * 22, share = pct(p.v / total), hl = isHl(c, p.k);
    S(c.gGrid, 'rect', { x: keyX, y: ky - 10, width: 11, height: 11, rx: 2, fill: p.col });
    S(c.gGrid, 'text', { x: keyX + 18, y: ky, class: hl ? 'viz-val' : null, text: ellipsis(p.k, c.W - keyX - 18 - 50, c.font) });
    S(c.gGrid, 'text', { x: c.W, y: ky, 'text-anchor': 'end', class: 'viz-val', text: share });
    if (p.boxes.length) c.hit({ boxes: p.boxes, cx: p.boxes[0][0], cy: p.boxes[0][1], title: p.k, rows: [[nameOf(c, yf), c.fy(p.v), p.col], ['Share', formatter('pct.1')(p.v / total)]] });
  });
  c.table = { cols: [xf ? nameOf(c, xf) : 'Part', nameOf(c, yf), 'Share'], rows: parts.map(p => [p.k, p.v, formatter('pct.1')(p.v / total)]) };
  c.H = side ? Math.max(g, parts.length * 24 + 4) : g + 12 + parts.length * 22;
  c.say = 'Shares of ' + nameOf(c, yf) + ', each square is one percent: ' + parts.slice(0, 6).map(p => p.k + ' ' + pct(p.v / total)).join(', ');
};

// ---------------------------------------------------------------- treemap: many parts of a whole, sized by area
function squarify(items, x, y, w, h) {
  const scale = w * h / (sum(items.map(i => i.v)) || 1); let rest = items.slice();
  while (rest.length) {
    const short = Math.min(w, h), row = []; let rs = 0, best = Infinity;
    for (let k = 0; k < rest.length; k++) {
      const a = rest[k].v * scale, s2 = rs + a, mx = (row.length ? row[0].v : rest[k].v) * scale;
      const worst = Math.max(short * short * mx / (s2 * s2), s2 * s2 / (short * short * a));
      if (worst > best) break;
      best = worst; row.push(rest[k]); rs = s2;
    }
    rest = rest.slice(row.length);
    const thick = rs / short; let off = 0;
    row.forEach(it => { const len = it.v * scale / thick; it.box = w >= h ? [x, y + off, thick, len] : [x + off, y, len, thick]; off += len; });
    if (w >= h) { x += thick; w -= thick; } else { y += thick; h -= thick; }
  }
}
TYPES.treemap = function (c) {
  const sp = c.spec, xf = field(c, 'x'), yf = field(c, 'y'), sf = field(c, 'series', true);
  const all = c.rows.map(r => ({ r, k: str(r[xf]), v: num(r[yf]), g: sf ? str(r[sf]) : '' }));
  const items = all.filter(o => o.v > 0).sort((a, b) => b.v - a.v), dropped = all.length - items.length;
  if (!items.length) fail('y', 'is ' + JSON.stringify(yf) + ', which holds no positive numbers. A treemap cannot show zero or negative sizes.');
  if (dropped) c.notes.push(dropped + (dropped === 1 ? ' row' : ' rows') + ' with a zero, negative or missing value ' + (dropped === 1 ? 'is' : 'are') + ' not drawn.');
  const PH = sp.height || clamp(Math.round(c.W * 0.6), 240, 440), total = sum(items.map(o => o.v)), names = uniq(items.map(o => o.g));
  if (sf) {
    const gs = names.map(g => ({ g, v: sum(items.filter(o => o.g === g).map(o => o.v)) })).sort((a, b) => b.v - a.v);
    squarify(gs, 0, 0, c.W, PH);
    gs.forEach(G => squarify(items.filter(o => o.g === G.g), G.box[0], G.box[1], G.box[2], G.box[3]));
    claim(c, names);
    c.legend = names.map((g, i) => ({ name: g, color: colorOf(c, g, i) }));
  } else squarify(items, 0, 0, c.W, PH);
  const base = tokenColor(c.th, sp.color) || c.th.s[0], rank = new Map();
  items.forEach(o => { const n = rank.get(o.g) || 0; rank.set(o.g, n + 1); o.rank = n; });
  items.forEach(o => {
    const b = o.box, dimmed = c.hl && !(isHl(c, o.k) || isHl(c, o.g)), hue = sf ? colorOf(c, o.g, names.indexOf(o.g)) : base;
    const fill = dimmed ? mix(c.th.dim, c.th.ground, 0.3) : mix(hue, c.th.ground, Math.min(0.6, o.rank / Math.max(4, rank.get(o.g)) * 0.7));
    rect(c, c.gMarks, b[0] + 1, b[1] + 1, b[2] - 2, b[3] - 2, fill, { r: Math.min(c.st.corner, 4), fill: c.st.texture === 'solid' ? fill : null, flat: true });
    const ink = c.st.texture === 'solid' ? onFill(c, fill) : c.th.ink, tw = b[2] - 14;
    if (tw >= 30 && b[3] >= 22 && sp.labels !== false) {
      const name = ellipsis(o.k, tw, c.fontB);
      const two = b[3] >= 40 && name, val = two ? ellipsis(c.fy(o.v, true), tw, c.font) : '';
      if (name && c.st.texture !== 'solid') S(c.gMarks, 'rect', { x: r1(b[0] + 4), y: r1(b[1] + 4), width: r1(Math.max(textW(name, c.fontB), textW(val, c.font)) + 7), height: two ? 34 : 18, rx: 2, fill: c.th.ground, opacity: 0.86, class: 'viz-plate' });
      if (name) S(c.gMarks, 'text', { x: r1(b[0] + 7), y: r1(b[1] + 17), class: 'viz-val', fill: ink, text: name });
      if (two) S(c.gMarks, 'text', { x: r1(b[0] + 7), y: r1(b[1] + 33), fill: ink, text: val });
    }
    c.hit({ box: [b[0] + 1, b[1] + 1, b[2] - 2, b[3] - 2], title: o.k, rows: [[nameOf(c, yf), c.fy(o.v), fill], ['Share', formatter('pct.1')(o.v / total)]].concat(sf ? [[nameOf(c, sf), o.g]] : []), row: o.r });
  });
  c.H = PH;
  c.say = nameOf(c, yf) + ' by ' + nameOf(c, xf) + ' as areas, ' + items.length + ' parts, largest ' + items[0].k + ' at ' + formatter('pct.0')(items[0].v / total);
};

// ---------------------------------------------------------------- sankey: how a total flows between stages
TYPES.sankey = function (c) {
  const sp = c.spec; if (sp.value == null && sp.y != null) sp.value = sp.y;
  const sf = field(c, 'source'), tf = field(c, 'target'), vf = field(c, 'value'), nodes = new Map(), lk = new Map();
  const node = k => { if (!nodes.has(k)) nodes.set(k, { k, layer: 0, ins: [], outs: [] }); return nodes.get(k); };
  c.rows.forEach(r => { const v = num(r[vf]), s = str(r[sf]), t = str(r[tf]); if (!(v > 0) || !s || !t || s === t) return; const id = s + '\u0001' + t, o = lk.get(id); if (o) o.v += v; else lk.set(id, { s: node(s), t: node(t), v, r }); });
  const links = Array.from(lk.values()), list = Array.from(nodes.values());
  if (!links.length) fail('value', 'needs rows with a source, a different target and a positive number in ' + JSON.stringify(vf) + '.');
  for (let pass = 0; pass <= list.length; pass++) { let moved = false; links.forEach(l => { if (l.t.layer < l.s.layer + 1) { l.t.layer = l.s.layer + 1; moved = true; } }); if (!moved) break; if (pass === list.length) fail('source', 'and target form a loop (a flow that returns to where it started), which a sankey cannot draw.'); }
  links.forEach(l => { l.s.outs.push(l); l.t.ins.push(l); });
  list.forEach(n => { n.v = Math.max(sum(n.ins.map(l => l.v)), sum(n.outs.map(l => l.v))); });
  const L = Math.max.apply(null, list.map(n => n.layer)) + 1, layers = []; for (let i = 0; i < L; i++) layers.push(list.filter(n => n.layer === i));
  const most = Math.max.apply(null, layers.map(l => l.length)), PH = sp.height || clamp(most * 48, c.compact ? 180 : 250, 480), pad = 14, nw = 12;
  const k = Math.min.apply(null, layers.map(l => (PH - (l.length - 1) * pad) / sum(l.map(n => n.v))));
  const lastW = Math.min(c.W * 0.3, Math.max.apply(null, layers[L - 1].map(n => textW(n.k, c.fontB))) + 8);
  const lx = i => L === 1 ? 0 : i * (c.W - nw - (c.W < 480 ? 0 : lastW)) / (L - 1);
  const place = l => { let y = (PH - sum(l.map(n => n.v * k)) - (l.length - 1) * pad) / 2; l.forEach(n => { n.y = y; n.h = Math.max(2, n.v * k); y += n.h + pad; }); };
  layers.forEach(place);
  for (let it = 0; it < 6; it++) {   // order each layer by where its neighbours sit, to cut crossings
    const fwd = it % 2 === 0;
    (fwd ? layers.slice(1) : layers.slice(0, -1).reverse()).forEach(l => {
      l.forEach(n => { const nb = fwd ? n.ins : n.outs, w = sum(nb.map(q => q.v)); n.bc = w ? sum(nb.map(q => { const o = fwd ? q.s : q.t; return (o.y + o.h / 2) * q.v; })) / w : n.y + n.h / 2; });
      l.sort((a, b) => a.bc - b.bc); place(l);
    });
  }
  claim(c, layers[0].map(n => n.k));
  layers[0].forEach((n, i) => { n.col = colorOf(c, n.k, i); });
  list.forEach(n => { n.x = lx(n.layer); if (!n.col) n.col = c.th.muted; let o = 0; n.outs.sort((a, b) => a.t.y - b.t.y).forEach(l => { l.sy = n.y + o; o += l.v * k; }); o = 0; n.ins.sort((a, b) => a.s.y - b.s.y).forEach(l => { l.ty = n.y + o; o += l.v * k; }); });
  const fv = formatter(c.fmt.value || c.fmt.y, c.unit);
  links.slice().sort((a, b) => b.v - a.v).forEach(l => {
    const w = Math.max(1, l.v * k), xa = l.s.x + nw, xb = l.t.x, mx = (xa + xb) / 2;
    const dimmed = c.hl && !(isHl(c, l.s.k) || isHl(c, l.t.k)), col = dimmed ? c.th.dim : l.s.col;
    S(c.gMarks, 'path', { d: 'M' + r1(xa) + ' ' + r1(l.sy) + 'C' + r1(mx) + ' ' + r1(l.sy) + ' ' + r1(mx) + ' ' + r1(l.ty) + ' ' + r1(xb) + ' ' + r1(l.ty) + 'V' + r1(l.ty + w) + 'C' + r1(mx) + ' ' + r1(l.ty + w) + ' ' + r1(mx) + ' ' + r1(l.sy + w) + ' ' + r1(xa) + ' ' + r1(l.sy + w) + 'Z', fill: col, opacity: dimmed ? 0.35 : c.st.fillOpacity != null ? c.st.fillOpacity : 0.45, class: 'viz-flow' });
    c.hit({ cx: mx, cy: (l.sy + l.ty + w) / 2, r: Math.max(6, w / 2), title: l.s.k + ' to ' + l.t.k, rows: [[nameOf(c, vf), fv(l.v), col], ['Of ' + l.s.k, formatter('pct.0')(l.v / l.s.v)]], row: l.r });
  });
  layers.forEach((l, li) => {
    const leftSide = li === L - 1 && L > 1 && c.W < 480, ys = spread(l.map(n => n.y + n.h / 2), 16, 8, PH - 4);
    l.forEach((n, i) => {
      const dimmed = c.hl && !isHl(c, n.k) && !n.ins.concat(n.outs).some(q => isHl(c, q.s.k) || isHl(c, q.t.k));
      rect(c, c.gMarks, n.x, n.y, nw, n.h, dimmed ? c.th.dim : n.col === c.th.muted ? c.th.ink : n.col, { r: Math.min(c.st.corner, 3), flat: true });
      const t = n.k + '  ' + fv(n.v, true), room = leftSide ? n.x - 8 : c.W - n.x - nw - 8;
      S(c.gTop, 'text', { x: leftSide ? n.x - 6 : n.x + nw + 6, y: r1(ys[i] + 4), 'text-anchor': leftSide ? 'end' : null, class: 'viz-halo' + (isHl(c, n.k) ? ' viz-val' : ''), fill: dimmed ? c.th.muted : null, text: ellipsis(t, Math.min(room, c.W * 0.5), c.font) });
      c.hit({ box: [n.x, n.y, nw, n.h], title: n.k, rows: [['Total', fv(n.v), n.col]] });
    });
  });
  c.H = PH + 4;
  c.say = 'Flow of ' + nameOf(c, vf) + ' through ' + L + ' stages, ' + links.length + ' links, largest ' + links.slice().sort((a, b) => b.v - a.v)[0].s.k + ' to ' + links.slice().sort((a, b) => b.v - a.v)[0].t.k;
};
ALIAS.flow = 'sankey';

// ---------------------------------------------------------------- sparkline and stat tile
function spark(c, vals, x, y, w, h, color, titles) {
  const sp = c.spec, ok = vals.filter(isNum), ex = extent(ok.concat(refValues(c, 'y')));
  if (ex[0] === ex[1]) { ex[0] -= 1; ex[1] += 1; }
  const n = vals.length, X = i => x + (n > 1 ? i / (n - 1) : 0.5) * w, Y = v => y + (ex[1] - v) / (ex[1] - ex[0]) * h;
  arr(sp.refs).forEach(r => { if (!r || r.y == null) return; const p = arr(r.y).map(num).filter(isNum).map(Y); if (p.length > 1) S(c.gGrid, 'rect', { x, y: r1(Math.min(p[0], p[1])), width: w, height: r1(Math.abs(p[1] - p[0])), class: 'viz-band' }); else if (p.length) S(c.gGrid, 'line', { x1: x, x2: x + w, y1: r1(p[0]), y2: r1(p[0]), class: 'viz-ref' }); });
  const segs = []; let cur = null;
  vals.forEach((v, i) => { if (!isNum(v)) { cur = null; return; } if (!cur) segs.push(cur = []); cur.push([X(i), Y(v), i]); });
  segs.forEach(pts => {
    if (sp.fill) S(c.gMarks, 'path', { d: linePath(pts, c.st.curve) + 'L' + r1(pts[pts.length - 1][0]) + ' ' + (y + h) + 'L' + r1(pts[0][0]) + ' ' + (y + h) + 'Z', fill: color, opacity: 0.16, class: 'viz-area' });
    if (pts.length > 1) S(c.gMarks, 'path', { d: linePath(pts, c.st.curve), fill: 'none', stroke: color, 'stroke-width': Math.min(c.st.lineWidth, 2.5), 'stroke-linejoin': 'round', 'stroke-linecap': 'round', class: 'viz-line' });
    else S(c.gMarks, 'circle', { cx: r1(pts[0][0]), cy: r1(pts[0][1]), r: 2.5, fill: color });
  });
  const dot = (i, fill) => S(c.gMarks, 'circle', { cx: r1(X(i)), cy: r1(Y(vals[i])), r: 3.5, fill, stroke: c.th.ground, 'stroke-width': 1.5, class: 'viz-dot' });
  if (sp.extremes && ok.length > 2) { dot(vals.indexOf(Math.min.apply(null, ok)), c.th.muted); dot(vals.indexOf(Math.max.apply(null, ok)), c.th.muted); }
  let last = -1; vals.forEach((v, i) => { if (isNum(v)) last = i; });
  if (last >= 0) dot(last, color);
  vals.forEach((v, i) => { if (isNum(v)) c.hit({ guide: X(i), cx: X(i), cy: Y(v), y0: y, y1: y + h, pts: [{ x: X(i), y: Y(v), color }], title: titles(i), rows: [[c.yName, c.fy(v), color]] }); });
  c.tipMode = 'x';
  return { last, lx: last >= 0 ? X(last) : x, ly: last >= 0 ? Y(vals[last]) : y, ex };
}
// Values and their labels for the two single-measure types.
function runOf(c) {
  const sp = c.spec, yf = field(c, 'y'), xf = field(c, 'x', true);
  if (Array.isArray(yf)) fail('y', 'must be one field here.');
  let rows = c.rows.slice();
  const kind = xf ? kindOf(rows.map(r => r[xf]), sp.xType) : 'cat';
  if (kind === 'time') rows.sort((a, b) => toDate(a[xf], true) - toDate(b[xf], true));
  const dates = kind === 'time' ? rows.map(r => toDate(r[xf], true)) : null, grain = dates ? grainOf(dates) : null;
  c.yName = nameOf(c, yf);
  return { vals: rows.map(r => num(r[yf])), titles: i => dates ? fmtDate(dates[i], grain) : xf ? str(rows[i][xf]) : 'Point ' + (i + 1), n: rows.length };
}
TYPES.sparkline = function (c) {
  const sp = c.spec, d = runOf(c), ok = d.vals.filter(isNum);
  if (!ok.length) fail('y', 'is ' + JSON.stringify(sp.y) + ', which holds no numbers.');
  const h = sp.height || 40, lastT = c.fy(ok[ok.length - 1], true), right = sp.labels === false ? 6 : textW(lastT, c.fontB) + 12;
  const s = spark(c, d.vals, 4, 6, c.W - right - 4, h - 12, tokenColor(c.th, sp.color) || c.th.s[0], d.titles);
  if (sp.labels !== false) S(c.gTop, 'text', { x: r1(s.lx + 8), y: r1(clamp(s.ly + 4, 12, h - 2)), class: 'viz-val', text: lastT });
  c.H = h; c.noTable = sp.table !== true && sp.table !== 'open';
  c.say = c.yName + ': ' + ok.length + ' values, from ' + c.fy(ok[0]) + ' to ' + c.fy(ok[ok.length - 1]) + ', low ' + c.fy(Math.min.apply(null, ok)) + ', high ' + c.fy(Math.max.apply(null, ok));
};
// One number that matters, what it is, how it moved, and the run behind it.
TYPES.stat = function (c) {
  const sp = c.spec, d = sp.y != null ? runOf(c) : { vals: [], n: 0 }, ok = d.vals.filter(isNum);
  const value = num(sp.value) != null ? num(sp.value) : ok.length ? ok[ok.length - 1] : null;
  if (value == null) fail(sp.y != null ? 'y' : 'value', sp.y != null ? 'is ' + JSON.stringify(sp.y) + ', which holds no numbers.' : 'is missing. Give value: a number, or y: a field whose last row is the value.');
  const prev = sp.compare === 'first' ? ok[0] : num(sp.compare) != null ? num(sp.compare) : ok.length > 1 ? ok[ok.length - 2] : null;
  const delta = num(sp.delta) != null ? num(sp.delta) : prev != null ? value - prev : null, label = sp.label || sp.title || c.yName || '';
  const box = H('div', { class: 'viz-stat' }, [label ? H('div', { class: 'viz-stat-label', text: label }) : null, H('div', { class: 'viz-stat-value', text: c.fy(value) })]);
  let moved = '';
  if (delta != null && sp.delta !== false) {
    const way = sp.goodWhen === 'down' ? -1 : sp.goodWhen === 'none' ? 0 : 1, sign = delta > 0 ? 1 : delta < 0 ? -1 : 0;
    const pctT = prev ? ' (' + formatter('pct.1')(Math.abs(delta / prev)) + ')' : '';
    moved = (sign > 0 ? 'up ' : sign < 0 ? 'down ' : 'no change ') + (sign ? c.fy(Math.abs(delta)) + pctT : '');
    const el = H('div', { class: 'viz-stat-delta', text: (sign > 0 ? '\u25B2 ' : sign < 0 ? '\u25BC ' : '\u2013 ') + c.fy(Math.abs(delta), true) + pctT + ' ' }, [H('span', { text: sp.compareLabel || (sp.compare === 'first' ? 'since the start' : 'on the one before') })]);
    el.style.color = !way || !sign ? c.th.muted : way * sign > 0 ? c.th.good : c.th.bad;
    box.appendChild(el);
  }
  c.pre = box; c.noHead = true; c.noTable = sp.table !== true && sp.table !== 'open';
  if (ok.length > 2 && sp.spark !== false) { spark(c, d.vals, 3, 5, c.W - 6, (sp.height || 44) - 10, tokenColor(c.th, sp.color) || c.th.s[0], d.titles); c.H = sp.height || 44; }
  else c.H = 0;
  c.say = (label ? label + ': ' : '') + c.fy(value) + (moved ? ', ' + moved + ' ' + (sp.compareLabel || (sp.compare === 'first' ? 'since the start' : 'on the one before')) : '');
};

// ---------------------------------------------------------------- tooltips: pointer, touch and keyboard
let openTip = null;
function wire(c) {
  const T = c.targets, plot = c.plot, sp = c.spec;
  if (!T.length || sp.tooltip === false) return;
  const tip = H('div', { class: 'viz-tip', hidden: true, role: 'status', 'aria-live': 'polite' }), gHi = S(c.svg, 'g', { 'aria-hidden': 'true' });
  plot.appendChild(tip);
  let cur = -1;
  const api = { plot, hide: () => { cur = -1; tip.hidden = true; gHi.textContent = ''; if (openTip === api) openTip = null; } };
  const show = i => {
    if (openTip && openTip !== api) openTip.hide();
    openTip = api; cur = i; gHi.textContent = '';
    const t = T[i], boxes = t.boxes || (t.box ? [t.box] : []);
    if (t.guide != null) S(gHi, 'line', { x1: r1(t.guide), x2: r1(t.guide), y1: t.y0, y2: t.y1, class: 'viz-guide' });
    boxes.forEach(b => S(gHi, 'rect', { x: r1(b[0] - 1.5), y: r1(b[1] - 1.5), width: r1(b[2] + 3), height: r1(b[3] + 3), rx: Math.min(c.st.corner + 1, 6), class: 'viz-hi' }));
    (t.pts || []).forEach(p => S(gHi, 'circle', { cx: r1(p.x), cy: r1(p.y), r: 5, fill: p.color, stroke: c.th.ground, 'stroke-width': 2 }));
    if (!boxes.length && !t.pts) S(gHi, 'circle', { cx: r1(t.cx), cy: r1(t.cy), r: r1((t.r || 4) + 2.5), class: 'viz-hi' });
    tip.textContent = '';
    if (t.title) tip.appendChild(H('b', { text: t.title }));
    (t.rows || []).forEach(r => { const sw = r[2] ? H('i') : null; if (sw) sw.style.background = r[2]; tip.appendChild(H('div', {}, [sw, H('span', { text: r[0] }), H('span', { text: r[1] })])); });
    tip.hidden = false;
    const w = tip.offsetWidth, h = tip.offsetHeight, b0 = boxes[0];
    let ax = b0 ? b0[0] + b0[2] / 2 : t.cx, top = b0 ? b0[1] : t.cy - (t.r || 6), bottom = b0 ? b0[1] + b0[3] : t.cy + (t.r || 6), left, y;
    if (t.guide != null) { left = ax + 14 + w <= c.W ? ax + 14 : ax - 14 - w; y = clamp(Math.min.apply(null, t.pts.map(p => p.y)) - h / 2, 0, Math.max(0, c.H - h)); }
    else { left = ax - w / 2; y = top - h - 10; if (y < -10) y = bottom + 10; }
    tip.style.transform = 'translate(' + Math.round(clamp(left, 0, Math.max(0, c.W - w))) + 'px,' + Math.round(y) + 'px)';
  };
  const find = (px, py) => {
    let best = -1, bd = Infinity;
    T.forEach((t, i) => {
      let d;
      if (c.tipMode === 'x') d = Math.abs(t.cx - px) / 4;
      else if (t.boxes || t.box) d = Math.min.apply(null, (t.boxes || [t.box]).map(b => Math.hypot(Math.max(b[0] - px, 0, px - b[0] - b[2]), Math.max(b[1] - py, 0, py - b[1] - b[3]))));
      else if (t.seg) { const s = t.seg, dx = s[2] - s[0], dy = s[3] - s[1], u = clamp(((px - s[0]) * dx + (py - s[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1); d = Math.hypot(px - s[0] - u * dx, py - s[1] - u * dy); }
      else d = Math.max(0, Math.hypot(px - t.cx, py - t.cy) - (t.r || 0));
      if (d <= bd) { bd = d; best = i; }
    });
    return bd <= 16 ? best : -1;
  };
  const at = e => { const r = c.svg.getBoundingClientRect(), k = r.width ? c.W / r.width : 1, i = find((e.clientX - r.left) * k, (e.clientY - r.top) * k); if (i < 0) api.hide(); else if (i !== cur) show(i); };
  plot.addEventListener('pointermove', at);
  plot.addEventListener('pointerdown', at);
  plot.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') api.hide(); });
  plot.addEventListener('blur', api.hide);
  plot.addEventListener('focus', () => { let kb = true; try { kb = plot.matches(':focus-visible'); } catch (e) { /* older engines: treat as keyboard */ } if (kb && cur < 0) show(0); });
  plot.addEventListener('keydown', e => {
    const n = T.length, k = e.key;
    if (k === 'ArrowRight' || k === 'ArrowDown') show(cur < 0 ? 0 : (cur + 1) % n);
    else if (k === 'ArrowLeft' || k === 'ArrowUp') show(cur < 0 ? n - 1 : (cur + n - 1) % n);
    else if (k === 'Home') show(0); else if (k === 'End') show(n - 1);
    else if (k === 'Escape') api.hide();
    else if ((k === 'Enter' || k === ' ') && cur >= 0 && typeof sp.onSelect === 'function') sp.onSelect(T[cur].row || null);
    else return;
    e.preventDefault();
  });
  if (typeof sp.onSelect === 'function') { plot.style.cursor = 'pointer'; plot.addEventListener('click', () => { if (cur >= 0) sp.onSelect(T[cur].row || null); }); }
}

// ---------------------------------------------------------------- one figure
function cell(v) {
  if (v == null || v === '') return ['', false];
  if (isNum(v)) return [Math.abs(v) >= 1e4 ? sep(str(Math.round(v * 100) / 100)) : str(+v.toPrecision(6)), true];
  if (v instanceof Date) return [fmtDate(v, 'day'), false];
  return [str(v), false];
}
function tableOf(c) {
  let t = c.table, more = 0;
  if (!t) { const cols = c.fields.size ? Array.from(c.fields) : c.cols; more = Math.max(0, c.rows.length - 200); t = { cols: cols.map(f => nameOf(c, f)), rows: c.rows.slice(0, 200).map(r => cols.map(f => r[f])) }; }
  const numeric = t.cols.map((_, i) => t.rows.some(r => isNum(r[i])) && t.rows.every(r => r[i] == null || isNum(r[i])));
  const yearish = t.cols.map((_, i) => numeric[i] && t.rows.every(r => r[i] == null || (Number.isInteger(r[i]) && r[i] > 1000 && r[i] < 2200)));
  const head = H('tr', {}, t.cols.map((n, i) => H('th', { scope: 'col', class: numeric[i] ? 'n' : null, text: n })));
  const body = t.rows.map(r => H('tr', {}, r.map((v, i) => { const x = yearish[i] ? [str(v), true] : cell(v); return H('td', { class: x[1] ? 'n' : null, text: x[0] }); })));
  const tbl = H('table', {}, [c.spec.title ? H('caption', { text: c.spec.title, style: 'position:absolute;clip:rect(0 0 0 0);width:1px;height:1px;overflow:hidden' }) : null, H('thead', {}, [head]), H('tbody', {}, body)]);
  return H('details', { class: 'viz-table', open: c.spec.table === 'open' }, [H('summary', { text: c.spec.tableLabel || 'Data table' }), H('div', { tabindex: 0, role: 'region', 'aria-label': 'Data table' }, [tbl]), more ? H('p', { class: 'viz-note', text: 'First 200 of ' + c.rows.length + ' rows.' }) : null]);
}
// A legend shows what is on the chart: when a series is highlighted, the others are drawn quiet, so their keys are too.
function keyColor(c, keys, key, color) { return c.hl && keys.some(k => isHl(c, k)) && !isHl(c, key) ? c.th.dim : color; }
function legendOf(items) {
  return H('ul', { class: 'viz-legend' }, items.map(it => { const sw = H('i', { class: it.shape || null }); sw.style[it.shape === 'o' ? 'borderColor' : 'background'] = it.color; if (it.shape === 'o') sw.style.background = it.color; return H('li', {}, [sw, H('span', { text: it.name })]); }));
}
function applyTheme(fig, th, family) {
  const s = fig.style;
  [['ink', th.ink], ['muted', th.muted], ['line', th.line], ['ground', th.ground], ['card', th.card], ['accent', th.accent], ['bad', th.bad]].forEach(p => s.setProperty('--viz-' + p[0], p[1]));
  s.setProperty('--viz-font', family);
}
function message(fig, text, error, field) {
  const box = H('div', { class: 'viz-msg' + (error ? ' viz-error' : ''), role: error ? 'alert' : 'status' });
  if (error) { box.appendChild(H('b', { text: 'Chart not drawn. ' })); if (field) { box.appendChild(H('code', { text: field })); box.appendChild(doc.createTextNode(' ')); } }
  box.appendChild(doc.createTextNode(text));
  fig.appendChild(box);
}
function draw(fig, spec, rows, W, opt) {
  opt = opt || {};
  fig.textContent = '';
  const t0 = str(spec.type || '').toLowerCase(), type = ALIAS[t0] || t0, th = readTheme(fig);
  const st = merge(merge(merge(STYLE, th.css), DEFAULTS.style || {}), spec.style || {});
  st.corner = st.corner == null ? (th.radius == null ? 2 : Math.min(th.radius, 6)) : Math.max(0, +st.corner || 0);
  st.gap = clamp(+st.gap || 0, 0, 0.8); st.lineWidth = clamp(+st.lineWidth || 2.5, 1, 8); st.stroke = Math.max(0, +st.stroke || 0); st.offset = +st.offset || 0;
  const family = st.font === 'body' ? th.body : st.font === 'head' ? th.head : st.font === 'mono' ? th.mono : st.font;
  applyTheme(fig, th, family);
  fig.className = 'viz viz-type-' + (TYPES[type] ? type : 'unknown') + (opt.first && spec.animate !== false ? ' viz-in' : '') + (spec.class ? ' ' + spec.class : '');
  if (!TYPES[type]) fail('type', 'is ' + JSON.stringify(spec.type) + '. Use one of: ' + Object.keys(TYPES).concat(Object.keys(ALIAS)).sort().join(', ') + '.');
  const fmt = typeof spec.format === 'object' && spec.format ? spec.format : { y: spec.format }, unit = str(spec.unit);
  const cols = []; rows.slice(0, 200).forEach(r => Object.keys(r).forEach(k => { if (cols.indexOf(k) < 0) cols.push(k); }));
  const c = {
    fig, spec: Object.assign({}, spec), rows, W, th, st, type, fmt, unit, cols, compact: !!opt.child, share: opt.share,
    font: '12px ' + family, fontB: '600 12px ' + family, fy: formatter(fmt.y, unit), fx: formatter(fmt.x),
    fields: new Set(), targets: [], boxes: [], after: [], notes: [], legend: [], pats: {}, H: 0, say: '',
    hl: spec.highlight != null && arr(spec.highlight).length ? new Set(arr(spec.highlight).map(str)) : null,
  };
  c.hit = t => { if (t.box) { t.cx = t.box[0] + t.box[2] / 2; t.cy = t.box[1] + t.box[3] / 2; } c.targets.push(t); };
  const head = () => { if (!c.noHead && (spec.title || spec.subtitle)) fig.appendChild(H('figcaption', { class: 'viz-head' }, [spec.title ? H('div', { class: 'viz-title', text: spec.title }) : null, spec.subtitle ? H('div', { class: 'viz-sub', text: spec.subtitle }) : null])); };
  if (!rows.length) { head(); message(fig, spec.empty || 'No data yet.'); return c; }
  if (spec.facet && !opt.child) { head(); facets(c); return c; }
  c.plot = H('div', { class: 'viz-plot' });
  c.svg = S(c.plot, 'svg', { 'aria-hidden': 'true', focusable: 'false' });
  c.defs = S(c.svg, 'defs'); c.gGrid = S(c.svg, 'g', { class: 'viz-frame' }); c.gMarks = S(c.svg, 'g', { class: 'viz-marks' }); c.gTop = S(c.svg, 'g', { class: 'viz-labels' });
  TYPES[type](c);
  c.after.forEach(fn => fn());
  if (c.hl && !c.hlHit && !opt.child && root.console) root.console.warn('viz: highlight ' + JSON.stringify(spec.highlight) + ' matches nothing in the chart' + (spec.title ? ' "' + spec.title + '"' : '') + ', so nothing stands out. Use a value that is in the data.');
  if (st.blend && st.blend !== 'normal') c.gMarks.style.mixBlendMode = st.blend;
  head();
  if (opt.share) opt.share.legend = c.legend;
  else if (c.legend.length && spec.legend !== false) fig.appendChild(legendOf(c.legend));
  if (c.pre) fig.appendChild(c.pre);
  if (c.H > 0) {
    const hh = Math.ceil(c.H);
    setAttrs(c.svg, { width: W, height: hh, viewBox: '0 0 ' + W + ' ' + hh });
    setAttrs(c.plot, { tabindex: spec.tooltip === false ? null : 0, role: 'img', 'aria-label': spec.name || [spec.title, c.say].filter(Boolean).join('. ') });
    (c.pre || fig).appendChild(c.plot);
    wire(c);
  } else if (c.pre) setAttrs(c.pre, { role: 'img', 'aria-label': spec.name || c.say });
  const notes = c.notes.concat(spec.note ? [spec.note] : []);
  if (notes.length && !opt.child) fig.appendChild(H('p', { class: 'viz-note', text: notes.join(' ') }));
  if (!opt.child && !c.noTable && spec.table !== false) fig.appendChild(tableOf(c));
  return c;
}

// Small multiples: the same chart once per value of spec.facet, on shared scales so panels compare honestly.
function facets(c) {
  const sp = c.spec, fig = c.fig, ff = field(c, 'facet'), keys = uniq(c.rows.map(r => str(r[ff]))), max = num(sp.maxFacets) || 12, shown = keys.slice(0, max);
  const minW = num(sp.facetMinWidth) || 190, gapX = 20, fit = Math.min(shown.length, clamp(Math.floor((c.W + gapX) / (minW + gapX)), 1, num(sp.columns) || 4));
  // Even rows: six panels are three and three, not four and two.
  const n = Math.ceil(shown.length / Math.ceil(shown.length / fit)), cw = Math.floor((c.W - (n - 1) * gapX) / n), grid = H('div', { class: 'viz-facets' }), share = { pass: 1, free: sp.facetScales === 'free' };
  grid.style.gridTemplateColumns = 'repeat(' + n + ', minmax(0, 1fr))'; grid.style.columnGap = gapX + 'px';
  fig.appendChild(grid);
  const cells = shown.map(k => { const el = H('figure', { class: 'viz' }); grid.appendChild(el); return el; });
  const each = () => shown.map((k, i) => draw(cells[i], Object.assign({}, sp, { facet: null, title: k, subtitle: null, note: null, name: null, annotations: arr(sp.annotations).filter(a => a && (a.facet == null || str(a.facet) === k)) }), c.rows.filter(r => str(r[ff]) === k), cw, { child: true, share }));
  each(); share.pass = 2; const kids = each();
  kids.forEach(k => k.fields.forEach(f => c.fields.add(f)));
  if (share.legend && share.legend.length && sp.legend !== false) fig.insertBefore(legendOf(share.legend), grid);
  if (keys.length > shown.length) c.notes.push('Showing ' + shown.length + ' of ' + keys.length + ' panels.');
  const notes = c.notes.concat(sp.note ? [sp.note] : []);
  if (notes.length) fig.appendChild(H('p', { class: 'viz-note', text: notes.join(' ') }));
  if (sp.table !== false) fig.appendChild(tableOf(c));
}

// ---------------------------------------------------------------- life of a chart
let watching = false, queued = false;
function refresh() { if (queued) return; queued = true; (root.requestAnimationFrame || root.setTimeout)(() => { queued = false; LIVE.forEach(i => i.render()); }); }
function watch() {
  if (watching) return; watching = true;
  try {
    const mo = new MutationObserver(refresh), o = { attributes: true };   // a theme switch is a class, style or data attribute on <html> or <body>
    mo.observe(doc.documentElement, o); if (doc.body) mo.observe(doc.body, o);
    ['(prefers-color-scheme: dark)', '(prefers-contrast: more)'].forEach(q => { const m = root.matchMedia(q); if (m.addEventListener) m.addEventListener('change', refresh); else if (m.addListener) m.addListener(refresh); });
    if (doc.fonts && doc.fonts.addEventListener) doc.fonts.addEventListener('loadingdone', refresh);   // labels are measured, so re-measure in the real font
    doc.addEventListener('pointerdown', e => { if (openTip && !openTip.plot.contains(e.target)) openTip.hide(); });
  } catch (e) { /* a missing observer only costs live re-theming */ }
}
function chart(el, spec) {
  if (typeof el === 'string') { try { el = doc.querySelector(el); } catch (e) { el = null; } }
  const handle = { el: el || null, spec: null, update() { return handle; }, destroy() {} };
  if (!el || el.nodeType !== 1) return handle;
  if (el.__viz) el.__viz.destroy();
  ensureCss(); watch();
  const fig = H('figure', { class: 'viz' }), inst = { W: 0, first: true, off: null, value: undefined, waiting: false, late: false, timer: 0 };
  let sp = merge(DEFAULTS, spec && typeof spec === 'object' ? spec : {}), ro = null;
  el.appendChild(fig);
  const stop = () => { if (inst.off) { try { inst.off(); } catch (e) { /* already closed */ } inst.off = null; } root.clearTimeout(inst.timer); };
  const bind = () => {
    stop();
    if (typeof sp.data !== 'string') { inst.value = sp.data; inst.waiting = false; return; }
    inst.value = undefined; inst.waiting = true; inst.late = false;
    const hub = root.hub;
    if (!hub || !hub.data || typeof hub.data.on !== 'function') return;
    try { inst.off = hub.data.on(sp.data, v => { inst.waiting = false; inst.value = v; inst.render(); }); } catch (e) { inst.off = null; }
    inst.timer = root.setTimeout(() => { if (inst.waiting) { inst.late = true; inst.render(); } }, 6000);
  };
  inst.render = () => {
    const W = Math.floor(fig.clientWidth || el.clientWidth);
    if (!W) return;   // hidden for now: the resize observer calls back when it has a size
    inst.W = W;
    try {
      if (typeof sp.data === 'string' && inst.value === undefined) {
        fig.textContent = ''; applyTheme(fig, readTheme(fig), 'inherit');
        if (!root.hub || !root.hub.data) fail('data', 'names the dataset ' + JSON.stringify(sp.data) + ', but this page has no window.hub to read it from. Pass the rows as an array, or open the page through the hub.');
        message(fig, inst.waiting && !inst.late ? 'Waiting for data\u2026' : sp.empty || 'No data yet in the dataset \u201C' + sp.data + '\u201D.');
        return;
      }
      draw(fig, sp, rowsOf(inst.value, sp), Math.max(W, 220), { first: inst.first });
      inst.first = false;
    } catch (e) {
      fig.textContent = ''; fig.className = 'viz';
      try { applyTheme(fig, readTheme(fig), 'inherit'); } catch (e2) { /* keep going: the message matters more */ }
      if (e instanceof VizError) message(fig, e.message, true, e.field);
      else message(fig, 'The ' + str(sp.type) + ' chart hit a problem with this data: ' + str(e && e.message), true);
    }
  };
  handle.spec = sp;
  // update(rows) swaps the data, update('name') follows another dataset, update({ ... }) patches the spec.
  handle.update = a => {
    if (Array.isArray(a) || typeof a === 'string') { sp.data = a; bind(); }
    else if (a && typeof a === 'object') { sp = merge(sp, a); handle.spec = sp; if ('data' in a) bind(); }
    inst.render(); return handle;
  };
  handle.destroy = () => { stop(); if (ro) ro.disconnect(); LIVE.delete(inst); if (openTip && fig.contains(openTip.plot)) openTip.hide(); if (fig.parentNode) fig.parentNode.removeChild(fig); if (el.__viz === handle) el.__viz = null; };
  el.__viz = handle; LIVE.add(inst);
  bind(); inst.render();
  if (root.ResizeObserver) { ro = new ResizeObserver(() => { const w = Math.floor(fig.clientWidth || el.clientWidth); if (w && Math.abs(w - inst.W) >= 1) refresh(); }); ro.observe(el); }
  else root.addEventListener('resize', refresh);
  return handle;
}

root.viz = {
  chart,
  // Page-wide defaults, merged under every spec: viz.defaults({ style: { texture: 'hatch', corner: 0 } }).
  defaults(o) { if (o && typeof o === 'object') { DEFAULTS = merge(DEFAULTS, o); refresh(); } return DEFAULTS; },
  refresh,                                                       // redraw every chart, e.g. after swapping a stylesheet
  types: () => Object.keys(TYPES).concat(Object.keys(ALIAS)).sort(),
  format: (v, f, unit) => formatter(f, unit)(num(v)),            // the same number formatting the charts use
  theme: el => readTheme(el || doc.body),                         // the resolved tokens, for custom drawing
  mix, contrast,
  version: '1.0.0',
};
})(typeof window !== 'undefined' ? window : this);
