# Custom SVG and canvas

For forms viz.js does not draw: maps and floor plans, networks and trees, radial or circular time (a year
as a ring, a clock of hours), pictograms, a diagram of a machine with live numbers on it, anything unusual
that fits the content better than a standard chart. First ask whether a standard form with a strong title
would do the job; a custom drawing costs more to make and is easier to get wrong. When it is worth it, follow
the rules below so it sits beside the library's charts as one family.

## Rules viz.js follows, and custom drawing must too

1. **Lay out in real pixels for the real width.** Measure the container, draw at that size, redraw on
   resize. Do not draw at a fixed size and scale the whole SVG down with `viewBox`: on a phone the labels
   shrink to 6px.
2. **No text under 12px.** If labels do not fit, show fewer labels, shorten them, or move them, never shrink.
3. **Colours and fonts come from the page's tokens**, read at draw time, and are read again when the theme
   changes.
4. **Data goes in as text nodes.** `textContent`, `setAttribute`, `createElementNS`. Never build markup
   from data with string concatenation and never assign it to `innerHTML`.
5. **The drawing has a name and a fallback.** `role="img"` and an `aria-label` that states what it shows;
   the numbers are also available as text or a table.
6. **Nothing is fetched, nothing is stored.** No remote tiles, fonts or scripts; no browser storage.
7. **Motion is optional.** Honour `prefers-reduced-motion`; never loop forever; never animate just to decorate.
8. **A failure draws a message**, it does not throw. The hub's check fails a page on any console error.

## A skeleton that does all of it

```html
<figure id="ring" class="custom-viz"></figure>
<script>
(function () {
  var host = document.getElementById('ring'), NS = 'http://www.w3.org/2000/svg', rows = [];
  function el(tag, attrs, parent) {                       // SVG builder: attributes only, text as a text node
    var n = document.createElementNS(NS, tag);
    for (var k in attrs) { if (k === 'text') n.textContent = String(attrs[k]); else n.setAttribute(k, attrs[k]); }
    if (parent) parent.appendChild(n);
    return n;
  }
  function draw() {
    var W = Math.floor(host.clientWidth);
    if (!W) return;                                       // hidden: wait for a size
    var t = viz.theme(host);                              // resolved tokens: t.ink, t.muted, t.line, t.s[0..5], t.body ...
    host.textContent = '';
    if (!rows.length) { host.textContent = 'No data yet.'; return; }
    var size = Math.min(W, 420), svg = el('svg', { width: size, height: size, role: 'img',
      'aria-label': 'Hours of daylight for each month, longest in June at ' + viz.format(Math.max.apply(null, rows.map(function (r) { return r.hours; })), '.1') + ' hours' }, host);
    var cx = size / 2, cy = size / 2, r0 = size * 0.22, r1 = size * 0.44, max = 24;
    rows.forEach(function (r, i) {
      var a0 = (i / rows.length) * 2 * Math.PI - Math.PI / 2, a1 = ((i + 1) / rows.length) * 2 * Math.PI - Math.PI / 2 - 0.03;
      var rr = r0 + (r1 - r0) * r.hours / max;
      var p = function (a, rad) { return (cx + Math.cos(a) * rad).toFixed(1) + ' ' + (cy + Math.sin(a) * rad).toFixed(1); };
      el('path', { d: 'M' + p(a0, r0) + 'L' + p(a0, rr) + 'A' + rr + ' ' + rr + ' 0 0 1 ' + p(a1, rr) + 'L' + p(a1, r0) + 'A' + r0 + ' ' + r0 + ' 0 0 0 ' + p(a0, r0) + 'Z',
        fill: r.hours === Math.max.apply(null, rows.map(function (x) { return x.hours; })) ? t.accent : t.s[0] }, svg);
      var am = (a0 + a1) / 2;
      el('text', { x: cx + Math.cos(am) * (r1 + 14), y: cy + Math.sin(am) * (r1 + 14), 'text-anchor': 'middle', 'dominant-baseline': 'middle',
        fill: t.muted, 'font-size': 12, 'font-family': t.body, text: r.month }, svg);
    });
    el('text', { x: cx, y: cy, 'text-anchor': 'middle', 'dominant-baseline': 'middle', fill: t.ink, 'font-size': 14, 'font-family': t.head, text: 'Daylight' }, svg);
  }
  try {
    hub.data.on('daylight', function (value) { rows = Array.isArray(value) ? value : []; draw(); });
    new ResizeObserver(draw).observe(host);
    new MutationObserver(draw).observe(document.documentElement, { attributes: true });   // theme switches
  } catch (e) { host.textContent = 'This drawing could not start.'; }
})();
</script>
```

What to keep from it: the builder that never touches markup, `viz.theme(host)` for colours, the width
check, the empty state, the accessible name that states the finding, and the three listeners (data, size,
theme).

## Helpers the library gives you

| Call | Use |
|---|---|
| `viz.theme(el)` | `{ ground, ink, muted, line, accent, accent2, good, warn, bad, s: [6 colours], dim, body, head, mono, radius, dark }`, all colours as hex |
| `viz.format(v, fmt, unit)` | The same number text as the charts: `viz.format(0.42, 'pct')` gives `42%` |
| `viz.mix(a, b, t)` | A colour between two others, for ramps: `viz.mix(t.ground, t.s[0], 0.6)` |
| `viz.contrast(a, b)` | Contrast ratio, to pick `t.ink` or `t.ground` for text on a fill |

For a caption, table and tooltip that match the library, the simplest route is often to draw the unusual
part by hand and put a standard `viz.chart` (a `stat`, a small `bar`) beside it.

## Scales and ticks by hand

```js
function scale(d0, d1, r0, r1) { return function (v) { return r0 + (v - d0) / (d1 - d0) * (r1 - r0); }; }
function ticks(lo, hi, n) {                     // round numbers: steps of 1, 2, 2.5, 5 times a power of ten
  var raw = (hi - lo) / n, p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p;
  var step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p, out = [];
  for (var v = Math.ceil(lo / step) * step; v <= hi + step / 1e6; v += step) out.push(+v.toPrecision(12));
  return out;
}
```

- Length and area encodings start at zero. For circles, map the value to area: radius goes with the
  square root of the value.
- Measure text before placing it: `ctx.measureText` on a scratch canvas with the same font, or
  `node.getComputedTextLength()` after adding an SVG text. Drop or move a label that would overlap.
- Text over marks needs a halo: `paint-order: stroke; stroke: <ground>; stroke-width: 3px`.

## SVG or canvas

| | SVG | Canvas |
|---|---|---|
| Marks | Up to a few thousand | Tens of thousands, or redrawn every frame |
| Text | Sharp, selectable, styled by CSS | Drawn by you; scale for `devicePixelRatio` or it blurs |
| Interaction | Events on each element; focusable | You do the hit testing |
| Accessibility | Each element can carry a title | One element: needs `role="img"`, a label and a text fallback |

Default to SVG. Use canvas for dense scatters, particle or flow fields, and anything animated with many
marks. On canvas:

```js
var dpr = window.devicePixelRatio || 1;
canvas.width = W * dpr; canvas.height = H * dpr; canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
var ctx = canvas.getContext('2d'); ctx.scale(dpr, dpr);
```

## Forms worth making by hand

- **A map of a small place** (a house, a garden, a town with a dozen points): inline SVG paths you draw or
  simplify yourself, with data as colour or dots on top. There are no map tiles in a sandboxed page.
- **A network or tree** with up to about 40 nodes: fix the positions by hand or by a simple layered layout;
  a force simulation that never settles is a distraction.
- **Cyclical time** (hours of a day, months of a year) as a ring, when the wrap-around is the point.
- **Pictograms**: one symbol per unit, in rows of ten, when the count is small and the unit is concrete.
- **An annotated diagram**: a drawing of the real thing (a floor plan, a bike, a circuit) with live numbers
  placed where they belong.

For each, the honesty checks in SKILL.md still apply: zero baselines for lengths, missing shown as missing,
units and sources on the page.

## Animation

- Animate only a change the reader should notice (new data arriving, a filter applied), for 200 to 400 ms.
- Wrap it: `if (!matchMedia('(prefers-reduced-motion: reduce)').matches) { ... }`.
- Use `requestAnimationFrame`, stop when the tab is hidden (`document.hidden`), and end in a still state.
- The hub's check takes its picture shortly after load: the page must be readable before any animation ends.
