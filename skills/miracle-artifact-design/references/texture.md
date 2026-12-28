# Texture and drawing in CSS and SVG

Read this when adding the texture named in the direction, or drawing anything. Every recipe here was rendered and looked at. They use only the tokens, work in Firefox and Safari, and fetch nothing.

## Rules

- One texture per page, on one layer. Strength low: if you see the texture before the content, halve it.
- A full-page texture goes on `body::before` with `position: absolute; inset: 0; pointer-events: none` and `body { position: relative }`. Do not use `position: fixed` for it: the hub's check screenshots the whole page and a fixed layer covers only the first screen.
- Texture never sits behind body text at more than 10 percent strength.
- `mask` always gets a `-webkit-mask` twin with the same value.
- Draw in the page's own line weight. Pick one stroke width (1.5 or 2px) for every SVG on the page.

## Surfaces

```css
/* ruled: lines the text sits on. Set line-height to the same step. */
.tx-ruled {
  line-height: 1.75rem;
  background-image: linear-gradient(to bottom, transparent calc(1.75rem - 1px), var(--line) calc(1.75rem - 1px));
  background-size: 100% 1.75rem;
}

/* graph: 8px minor and 40px major squares */
.tx-graph {
  --g: color-mix(in srgb, var(--line) 35%, transparent);
  --G: color-mix(in srgb, var(--line) 70%, transparent);
  background-image:
    linear-gradient(var(--G) 1px, transparent 1px), linear-gradient(90deg, var(--G) 1px, transparent 1px),
    linear-gradient(var(--g) 1px, transparent 1px), linear-gradient(90deg, var(--g) 1px, transparent 1px);
  background-size: 40px 40px, 40px 40px, 8px 8px, 8px 8px;
}

/* dots: dot grid or pegboard */
.tx-dots {
  background-image: radial-gradient(circle, color-mix(in srgb, var(--line) 60%, transparent) 1.2px, transparent 1.6px);
  background-size: 16px 16px;
}

/* scanlines: over a dark panel. Put it on ::after of the panel. */
.tx-scanlines::after {
  content: ""; position: absolute; inset: 0; pointer-events: none;
  background: repeating-linear-gradient(0deg, rgba(0, 0, 0, .14) 0 1px, transparent 1px 3px);
}

/* stripes: an airmail or hazard border. The inner box covers the middle. */
.tx-stripes {
  padding: 10px;
  background: repeating-linear-gradient(-45deg,
    var(--accent) 0 14px, var(--paper) 14px 28px, var(--accent-2) 28px 42px, var(--paper) 42px 56px);
}
.tx-stripes > * { background: var(--paper); }

/* hazard band: one strip, 12px high */
.tx-hazard { height: 12px; background: repeating-linear-gradient(-45deg, var(--ink) 0 10px, var(--accent) 10px 20px); }

/* halftone: dots that fade out across one block */
.tx-halftone {
  background-color: var(--accent);
  background-image: radial-gradient(circle, var(--on-accent) 1.6px, transparent 2px);
  background-size: 7px 7px;
  -webkit-mask-image: linear-gradient(100deg, #000 30%, transparent 85%);
  mask-image: linear-gradient(100deg, #000 30%, transparent 85%);
}

/* sunburst: a fan behind a title. Two tones of the ground. */
.tx-sunburst {
  background: repeating-conic-gradient(from -90deg at 50% 100%,
    color-mix(in srgb, var(--ink) 7%, var(--paper)) 0 6deg, var(--paper) 6deg 12deg);
}
```

## Paper grain

One SVG noise tile as a data URI. `multiply` on light grounds, `soft-light` with opacity .18 on dark.

```css
body { position: relative; }
body::before {
  content: ""; position: absolute; inset: 0; pointer-events: none; z-index: 9;
  opacity: .09; mix-blend-mode: multiply;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='220' height='220'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.85' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1.1 -.2'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E");
}
```

Inside a data URI in CSS, write `%3C` for `<`, `%3E` for `>`, `%23` for `#`, `%25` for `%`, and single quotes for attributes.

## Edges

```css
/* perforation: half-circle bites along the top and bottom edge */
.tx-perforation {
  --r: 6px;
  -webkit-mask: radial-gradient(circle at 50% 0, transparent var(--r), #000 calc(var(--r) + .5px)) 0 0 / 22px 51% repeat-x,
                radial-gradient(circle at 50% 100%, transparent var(--r), #000 calc(var(--r) + .5px)) 0 100% / 22px 51% repeat-x;
  mask: radial-gradient(circle at 50% 0, transparent var(--r), #000 calc(var(--r) + .5px)) 0 0 / 22px 51% repeat-x,
        radial-gradient(circle at 50% 100%, transparent var(--r), #000 calc(var(--r) + .5px)) 0 100% / 22px 51% repeat-x;
}

/* tear line with two notches: for a ticket stub. Put it on the stub's left edge. */
.tx-tear { position: relative; border-left: 2px dashed var(--line); }
.tx-tear::before, .tx-tear::after {
  content: ""; position: absolute; left: -11px; width: 20px; height: 20px; border-radius: 50%; background: var(--paper);
}
.tx-tear::before { top: -10px; }
.tx-tear::after { bottom: -10px; }

/* zigzag: a torn receipt edge at the bottom. 20 teeth. */
.tx-zigzag {
  --z: 9px;
  clip-path: polygon(0 0, 100% 0, 100% calc(100% - var(--z)),
    97.5% 100%, 95% calc(100% - var(--z)), 92.5% 100%, 90% calc(100% - var(--z)), 87.5% 100%, 85% calc(100% - var(--z)),
    82.5% 100%, 80% calc(100% - var(--z)), 77.5% 100%, 75% calc(100% - var(--z)), 72.5% 100%, 70% calc(100% - var(--z)),
    67.5% 100%, 65% calc(100% - var(--z)), 62.5% 100%, 60% calc(100% - var(--z)), 57.5% 100%, 55% calc(100% - var(--z)),
    52.5% 100%, 50% calc(100% - var(--z)), 47.5% 100%, 45% calc(100% - var(--z)), 42.5% 100%, 40% calc(100% - var(--z)),
    37.5% 100%, 35% calc(100% - var(--z)), 32.5% 100%, 30% calc(100% - var(--z)), 27.5% 100%, 25% calc(100% - var(--z)),
    22.5% 100%, 20% calc(100% - var(--z)), 17.5% 100%, 15% calc(100% - var(--z)), 12.5% 100%, 10% calc(100% - var(--z)),
    7.5% 100%, 5% calc(100% - var(--z)), 2.5% 100%, 0 calc(100% - var(--z)));
}

/* cut paper: an uneven panel with a hard shadow */
.tx-cutpaper {
  clip-path: polygon(0 3%, 12% 0, 31% 2%, 55% 0, 78% 2.5%, 100% 0, 99% 48%, 100% 97%, 71% 100%, 42% 98%, 18% 100%, 0 98%, 1.5% 50%);
  transform: rotate(-1.5deg);
}
```

A clipped or masked element loses its `box-shadow`. Wrap it and put the shadow on the wrapper as a filter:

```css
.shadow-wrap { filter: drop-shadow(6px 8px 0 color-mix(in srgb, var(--ink) 16%, transparent)); }
```

## Marks

```css
/* stamp: one verdict, used once */
.tx-stamp {
  display: inline-block; padding: 8px 12px;
  font-family: var(--head); font-weight: 800; letter-spacing: .14em; text-transform: uppercase;
  color: var(--bad); border: 3px solid currentColor; outline: 1px solid currentColor; outline-offset: 3px;
  transform: rotate(-7deg); opacity: .88;
}

/* misregister: a second ink 3px off. Display type only. */
.tx-misregister { color: var(--accent); text-shadow: 3px 3px 0 color-mix(in srgb, var(--accent-2) 60%, transparent); }

/* hard offset shadow: for toys, stickers, riso panels */
.tx-offset { border: 3px solid var(--ink); box-shadow: 5px 5px 0 var(--ink); }

/* double rule: ledger totals, playbill headlines */
.tx-double { border-top: 1px solid var(--ink); border-bottom: 3px double var(--ink); }

/* dot leaders between a name and a value: <li><span>Name</span><i></i><span>1.00</span></li> */
.tx-leaders { display: flex; align-items: baseline; gap: 6px; }
.tx-leaders i { flex: 1; min-width: 12px; border-bottom: 2px dotted color-mix(in srgb, var(--ink) 40%, transparent); transform: translateY(-4px); }

/* barcode: uneven bars */
.tx-barcode {
  height: 44px;
  background: repeating-linear-gradient(90deg, var(--ink) 0 2px, transparent 2px 5px, var(--ink) 5px 6px, transparent 6px 10px,
    var(--ink) 10px 14px, transparent 14px 16px, var(--ink) 16px 17px, transparent 17px 22px);
}

/* panel screws: four corner dots on an instrument cell */
.tx-screws {
  background-image:
    radial-gradient(circle at 10px 10px, var(--line) 0 2.5px, transparent 3px),
    radial-gradient(circle at calc(100% - 10px) 10px, var(--line) 0 2.5px, transparent 3px),
    radial-gradient(circle at 10px calc(100% - 10px), var(--line) 0 2.5px, transparent 3px),
    radial-gradient(circle at calc(100% - 10px) calc(100% - 10px), var(--line) 0 2.5px, transparent 3px);
}
```

## SVG drawings

Draw with few shapes, flat fills from the tokens, one stroke width. Give decorative SVG `aria-hidden="true"` and meaningful SVG `role="img"` with an `aria-label`. In SVG, `fill="var(--accent)"` works in both browsers.

A postmark (text on a curve, wavy cancel lines):

```html
<svg viewBox="0 0 170 110" width="160" aria-hidden="true" style="transform:rotate(11deg);color:var(--ink);opacity:.8">
  <defs><path id="pm-a" d="M18 55a37 37 0 0 1 74 0"/><path id="pm-b" d="M22 55a33 33 0 0 0 66 0"/></defs>
  <g fill="none" stroke="currentColor" stroke-width="1.6">
    <circle cx="55" cy="55" r="46"/><circle cx="55" cy="55" r="29"/>
    <path d="M104 34q8-6 16 0t16 0 16 0 16 0M104 48q8-6 16 0t16 0 16 0 16 0M104 62q8-6 16 0t16 0 16 0 16 0M104 76q8-6 16 0t16 0 16 0 16 0"/>
  </g>
  <g fill="currentColor" font-size="9.5" letter-spacing="2" style="font-family:var(--mono)">
    <text><textPath href="#pm-a" startOffset="50%" text-anchor="middle">LISBOA</textPath></text>
    <text><textPath href="#pm-b" startOffset="50%" text-anchor="middle" dominant-baseline="hanging">PORTUGAL</textPath></text>
    <text x="55" y="59" text-anchor="middle" font-size="11" letter-spacing="0">9 MAY</text>
  </g>
</svg>
```

A rough circle around a result (lab notebook, zine). The path does not quite close, which is what makes it look drawn. It goes round the number alone: put it inside a `<span>` that holds only that number (`position: relative; display: inline-block; padding: .3em .5em`), never round a number and its caption together, where it cuts through both. `check` fails a page whose ring runs through words:

```html
<svg viewBox="0 0 200 80" preserveAspectRatio="none" aria-hidden="true" style="position:absolute;inset:0;width:100%;height:100%;overflow:visible">
  <path d="M28 44C22 20 70 8 112 10c40 2 72 12 70 34-2 20-44 28-88 26C52 68 20 62 26 38" fill="none"
        stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round"/>
</svg>
```

A hand-drawn arrow from a margin note to a figure:

```html
<svg viewBox="0 0 90 50" width="90" aria-hidden="true">
  <path d="M4 40C24 8 54 6 82 18M82 18l-12-8M82 18l-13 7" fill="none" stroke="var(--ink)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
```

A gauge arc: compute the points in your script, not by eye. For a value `v` on a scale 0 to `max` with a 240 degree sweep, the angle is `210 - 240 * v / max` degrees, and the point is `(cx + r cos a, cy - r sin a)`. Draw the track as one `<path d="M.. A r r 0 1 1 ..">`, coloured zones as shorter arcs on top, ticks as short lines, the needle as one line from the centre. Put the number beside the gauge, never on top of the needle.

Contour lines (atlas, topographic), behind a header only. The header needs `position: relative; overflow: hidden`, or the drawing covers the whole page:

```html
<svg viewBox="0 0 600 200" preserveAspectRatio="none" aria-hidden="true" style="position:absolute;inset:0;width:100%;height:100%">
  <g fill="none" stroke="var(--line)" stroke-width="1">
    <path d="M-10 150C80 110 160 170 260 130S440 60 610 110"/><path d="M-10 120C90 80 170 140 270 100S450 30 610 80"/>
    <path d="M-10 90C100 50 180 110 280 70S460 0 610 50"/><path d="M150 200C200 150 300 160 340 200"/>
    <path d="M180 200C220 172 290 176 316 200"/><path d="M-10 180C70 140 150 196 250 160S430 90 610 140"/>
  </g>
</svg>
```

Stars: write 40 to 60 `<circle>` elements from a seeded loop in your build script, radius 0.6, 1 or 1.6, fill `var(--ink)` at opacity .5 to .9. Never one hundred, and never animate them all.

## What not to draw

- Photographs faked with gradients. Use a flat block of colour with a caption instead.
- Glass, glow, bevels and reflections.
- Blobs and abstract "organic shapes" with no meaning in the page's world.
- Detailed illustrations. Three or four shapes per picture is the limit of what stays good.
