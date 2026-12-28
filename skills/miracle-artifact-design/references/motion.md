# Motion, interaction and browser support

Read this when adding the motion the direction names, when styling controls, and before using any CSS feature newer than 2023. The viewers are Firefox on a desk and Safari on an iPhone.

## Rules

- One motion idea per page. The direction names it. Everything else is still.
- An entrance runs once on load, 200 to 500ms, ease-out. Nothing loops unless it shows something live (a cursor, a turning reel while playing).
- Feedback (hover, press, focus, toggle) is under 150ms.
- Animate `transform` and `opacity`. Not `width`, `height`, `top`, `left`, `box-shadow` or `filter`.
- Name the properties in a transition. Never `transition: all`.
- The page is complete with motion off. Content must not start at `opacity: 0` waiting for a script: use a CSS animation with `both` fill, so if it never runs the content is visible.
- `assets/base.css` ends with the reduced-motion block. Keep it last in `style.css`. In scripts, check `matchMedia('(prefers-reduced-motion: reduce)').matches` and jump to the end state.
- No scroll-triggered reveals. They hide content from the hub's screenshot check and from anyone who scrolls fast.

## The eight motions

```css
/* settle: one entrance, staggered, once */
@keyframes settle { from { opacity: 0; transform: translateY(12px); } }
.settle { animation: settle .42s cubic-bezier(.2, .7, .2, 1) both; }
.settle:nth-child(2) { animation-delay: .06s; }
.settle:nth-child(3) { animation-delay: .12s; }
.settle:nth-child(4) { animation-delay: .18s; }

/* draw: an SVG line draws itself. Add pathLength="1" to the path element. */
@keyframes draw { from { stroke-dashoffset: 1; } }
.draw { stroke-dasharray: 1; animation: draw .9s ease-out both; }

/* flap: a split-flap digit. Wrap each digit in a span. */
@keyframes flap { from { transform: rotateX(90deg); } }
.flap { display: inline-block; transform-origin: 50% 0; animation: flap .18s ease-out both; animation-delay: calc(var(--i, 0) * 40ms); }

/* tick: stepped motion for cursors and needles */
@keyframes blink { 50% { opacity: 0; } }
.cursor { animation: blink 1.1s steps(1) infinite; }
.needle { transition: transform .6s steps(8); transform-origin: 50% 100%; }

/* bounce: springy feedback for toys and tiles */
.bouncy { transition: transform .22s cubic-bezier(.34, 1.56, .64, 1); }
.bouncy:active { transform: scale(.96); }
@media (hover: hover) { .bouncy:hover { transform: scale(1.04) rotate(-1deg); } }
```

- **still:** no rule needed beyond hover, focus and press states.
- **slide:** the `strip` layout in `layout.md` (scroll-snap). No script.
- **count:** a short script. It needs the final value in the HTML first, so the page reads correctly with no script and in the hub's check:

```js
function countUp(el, ms) {
  var end = parseFloat(el.dataset.value), dp = +(el.dataset.dp || 0), pre = el.dataset.pre || '';
  var show = function (v) { el.textContent = pre + v.toLocaleString('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp }); };
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { show(end); return; }
  var t0 = performance.now();
  (function step(now) {
    var k = Math.min(1, (now - t0) / ms); k = 1 - Math.pow(1 - k, 3);
    show(end * k);
    if (k < 1) requestAnimationFrame(step);
  })(t0);
}
// <b class="num" data-value="246.93" data-dp="0" data-pre="£">£247</b>
document.querySelectorAll('[data-value]').forEach(function (el) { countUp(el, 700); });
```

## Controls that belong to the page

Native controls styled only by `accent-color` look like a form from another site. Give them the world's shapes.

A range slider that looks the same in Firefox and Safari (both need their own pseudo-elements, written as separate rules):

```css
input[type=range] { -webkit-appearance: none; appearance: none; background: transparent; height: 44px; margin: 0; width: 100%; }
input[type=range]::-webkit-slider-runnable-track { height: 3px; background: var(--ink); }
input[type=range]::-moz-range-track { height: 3px; background: var(--ink); }
input[type=range]::-webkit-slider-thumb { -webkit-appearance: none; width: 20px; height: 30px; margin-top: -14px;
  background: var(--card); border: 3px solid var(--ink); border-radius: var(--radius); }
input[type=range]::-moz-range-thumb { width: 14px; height: 24px;
  background: var(--card); border: 3px solid var(--ink); border-radius: var(--radius); }
```

The WebKit thumb needs `margin-top` of minus half its height plus half the track; the Firefox thumb centres itself. Do not join the `-webkit-` and `-moz-` selectors with a comma: one unknown selector voids the whole rule.

A button:

```css
.btn { min-height: 44px; padding: 0 20px; border: 2px solid var(--ink); border-radius: var(--radius);
  background: var(--accent); color: var(--on-accent); font-family: var(--head); font-weight: 700; letter-spacing: .04em;
  transition: transform .1s, background-color .1s; }
.btn:active { transform: translateY(2px); }
@media (hover: hover) { .btn:hover { background: var(--ink); color: var(--paper); } }
```

A text or number field:

```css
.field input { width: 100%; min-height: 44px; padding: 8px 10px; font-size: max(1rem, 16px);
  background: var(--card); color: var(--ink); border: 0; border-bottom: 2px solid var(--ink); border-radius: 0; }
```

A segmented choice from radio buttons, no script:

```css
.seg { display: inline-flex; border: 2px solid var(--ink); border-radius: var(--radius); }
.seg label { min-height: 44px; display: grid; place-items: center; padding: 0 16px; cursor: pointer; }
.seg input { position: absolute; opacity: 0; }
.seg label:has(input:checked) { background: var(--ink); color: var(--paper); }
.seg label:has(input:focus-visible) { outline: 2px solid var(--accent-2); outline-offset: 2px; }
```

An open and close panel: use `<details><summary>`. It works with no script in both browsers. Style the marker with `summary { list-style: none }` and `summary::-webkit-details-marker { display: none }`, then draw your own.

## Interaction rules

- Every control has a visible label. A placeholder is not a label.
- State is visible without hover: the selected tab, the current step, the pressed toggle.
- Touch: targets 44px or more, 8px apart. No hover-only information. Wrap hover effects in `@media (hover: hover)` so they do not stick after a tap.
- Keyboard: everything clickable is a `<button>`, `<a>`, `<input>` or `<summary>`. Keep `:focus-visible` outlines.
- Live results (a calculator) update on `input`, not on a submit button. Mark the result region `aria-live="polite"`.
- Memory: `localStorage` throws in the sandbox. A page that must remember uses `hub.store`; see `miracle-artifacts`.
- On a phone, pin the result of a tool in a bar at the bottom: `position: fixed; bottom: 0; padding-bottom: calc(12px + env(safe-area-inset-bottom))`, and add the same height as bottom padding to the page.

## What works in Firefox and iPhone Safari

Safe to use with no fallback:

| Feature | Note |
|---|---|
| Grid, subgrid, flex `gap`, `aspect-ratio` | |
| `clamp()`, `min()`, `max()`, `color-mix()`, `oklch()` | |
| `:has()`, `:is()`, `:where()`, CSS nesting | |
| Container size queries (`@container (min-width: ...)`) | Style queries are not safe |
| `dvh`, `svh`, `lvh` | Write a `vh` line before it |
| `scroll-snap`, `position: sticky`, `inset` | |
| `clip-path` polygon, `mix-blend-mode`, `filter`, `drop-shadow()` | |
| `conic-gradient`, `repeating-*-gradient` | |
| `text-wrap: balance` | `pretty` is ignored by Firefox, harmless |
| `-webkit-text-stroke`, `-webkit-line-clamp` | Both browsers accept the prefixed names |
| `accent-color`, `color-scheme`, `:focus-visible` | |
| `@property`, `@layer`, `@starting-style`, `linear()` easing | |
| SVG filters (`feTurbulence`), `textPath`, `pathLength` | |
| `<details>`, `<dialog>`, `popover` attribute | |

Needs a twin line or a guard:

| Feature | What to write |
|---|---|
| `mask`, `mask-image` | The same value as `-webkit-mask` or `-webkit-mask-image` on the line before |
| `backdrop-filter` | `-webkit-backdrop-filter` too, and a background solid enough to read without it |
| `user-select` | `-webkit-user-select` too |
| `100vh` | Follow with the same property in `100dvh` |
| Range, checkbox and scrollbar styling | Separate `-webkit-` and `-moz-` rules, never comma-joined |
| `text-wrap: pretty`, `hanging-punctuation` | Extras only |
| View transitions | An extra: the page must work without |
| Scroll-driven animation | Inside `@supports (animation-timeline: view())`, and never for content |

Do not use (Chromium only, or broken on iPhone):

| Feature | Use instead |
|---|---|
| `field-sizing` | `rows`, `min-height`, or a short script |
| `interpolate-size`, `calc-size()` | Animate `grid-template-rows` from `0fr` to `1fr` |
| Anchor positioning | A `position: relative` parent and `top` / `left` |
| `initial-letter` | The float drop cap in `typography.md` |
| `text-box-trim` | `line-height: 1` and padding by hand |
| `corner-shape` | `clip-path: polygon()` |
| `sibling-index()`, `sibling-count()` | `style="--i: 3"` on each item |
| `::scroll-button`, `::scroll-marker` | Real buttons calling `scrollBy()` |
| `reading-flow`, CSS masonry | Order the HTML; CSS columns or fixed spans |
| Customisable `<select>` (`appearance: base-select`) | Style the closed select, or a radio group |
| Container style queries | A class or data attribute |
| `background-attachment: fixed` | A `position: fixed` pseudo-element (not for textures; see `texture.md`) |
| `overflow: overlay` | `overflow: auto` |
| Form fields under 16px | 16px or more, or iPhone Safari zooms the page on focus |

`direction.py lint` finds most of these in the source. When unsure about a feature that is not listed, do not use it, or guard it with `@supports` and make sure the page is whole without it.
