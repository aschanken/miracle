# Layout

Read this when building the layout the direction names. Each of the fifteen has a phone form and a desk form. The CSS here was rendered at 390 and 1280 wide with no sideways scroll.

## Rules for every layout

- Write the phone layout first, as plain stacked blocks. Add the desk layout inside `@media (min-width: 760px)` (or 900px for layouts with three columns).
- Page padding: 16 to 20px on a phone, 40 to 64px on a desk. Content width at most 1120 to 1240px, centred, or pinned left with the right side left empty on purpose.
- Spacing steps: 8, 16, 24, 40, 64, 96px. Between sections use 64 or 96. Inside a group use 8 or 16. Never the same gap everywhere: equal gaps make everything look equally related.
- Grid children that hold long words, tables or SVG need `min-width: 0` (and `min-height: 0` in a fixed-height grid), or they push the page wide.
- Use `minmax(0, 1fr)` rather than `1fr` for columns that hold text.
- Grids of unequal columns stretch their children to equal height. Add `align-items: start` unless you want that.
- Nothing decorative may overlap text. Place a stamp or postmark over empty paper and check both widths.
- Do not hide content on the phone that the desk shows. Reorder it.

## margin: text with a notes column

For reports and explainers. Notes sit level with the paragraph they belong to.

```html
<article class="l-margin">
  <p>Main text paragraph.</p>
  <aside>A short note about that paragraph.</aside>
  <p>Next paragraph.</p>
</article>
```
```css
.l-margin > * { max-width: 64ch; }
.l-margin > p { margin: 0 0 0.8em; }
.l-margin > aside { font-size: var(--t-small); color: var(--muted); border-left: 1px solid var(--line); padding-left: 12px; margin: 8px 0 16px 16px; }
@media (min-width: 900px) {
  .l-margin { display: grid; grid-template-columns: minmax(0, 64ch) minmax(0, 22ch); column-gap: 48px; align-items: start; }
  .l-margin > * { grid-column: 1; }
  .l-margin > aside { grid-column: 2; border-left: 0; padding: 0; margin: 0; border-top: 1px solid var(--line); padding-top: 6px; }
}
```

Put each aside directly after its paragraph in the HTML. The grid then places it in the second column of the same row, level with the top of that paragraph, with no further work.

## ledger: the page is one ruled table

```html
<table class="l-ledger">
  <tbody>
    <tr class="head"><th colspan="3">Section</th></tr>
    <tr><td>Item</td><td class="num">120.00</td><td class="num">1,240.00</td></tr>
    <tr class="total"><td>Total</td><td class="num">120.00</td><td class="num">1,240.00</td></tr>
  </tbody>
</table>
```
```css
.l-ledger td, .l-ledger th { padding: 8px 12px 8px 0; border-bottom: 1px solid var(--line); line-height: 1.5; vertical-align: baseline; }
.l-ledger td.num { padding-right: 0; padding-left: 12px; white-space: nowrap; }
.l-ledger .head th { padding-top: 40px; border-bottom: 2px solid var(--ink); font-family: var(--head); }
.l-ledger .total td { border-top: 1px solid var(--ink); border-bottom: 3px double var(--ink); font-weight: 700; }
```

No zebra stripes, no cell fills. On a phone keep at most three columns; move the rest into a second line under the item name.

## columns: newspaper

```html
<div class="l-columns"><p class="lead">Lead paragraph.</p><p>Text.</p><p>Text.</p></div>
```
```css
@media (min-width: 760px) {
  .l-columns { columns: 3 16rem; column-gap: 32px; column-rule: 1px solid var(--line); }
  .l-columns > .lead { column-span: all; font-size: var(--t-lead); max-width: none; margin-bottom: 24px; }
  .l-columns > * { break-inside: avoid; }
  .l-columns p { max-width: none; margin: 0 0 0.8em; }
}
```

`column-span: all` works in Firefox and Safari. Keep columns under a full-width headline. Do not put a tall interactive block in a column flow.

## rail: fixed side, scrolling main

```html
<div class="l-rail"><header>Title, key figure, nav</header><main>Sections</main></div>
```
```css
@media (min-width: 900px) {
  .l-rail { display: grid; grid-template-columns: minmax(240px, 30%) minmax(0, 1fr); column-gap: 64px; align-items: start; }
  .l-rail > header { position: sticky; top: 0; height: 100vh; height: 100dvh; padding: 40px 0; display: flex; flex-direction: column; justify-content: space-between; }
}
```

On a phone the header is a short block at the top, not sticky. Put the key figure in the rail so it stays visible while the right side scrolls.

## poster: one thing fills the first screen

```html
<section class="l-poster"><p class="label">What this number is</p><h1>61%</h1><p>The one sentence.</p></section>
```
```css
.l-poster { min-height: 82vh; min-height: 82svh; display: grid; align-content: end; gap: 16px; padding: 24px 0 40px; overflow: hidden; }
.l-poster h1 { font-size: clamp(5.5rem, 30vw, 20rem); line-height: .8; margin-left: -0.05em; }
```

Bottom-left or top-left, not centred. Bands below it are full width, separated by a rule and 64px.

## plate: a figure with numbered callouts

```html
<figure class="l-plate"><div class="fig">SVG here</div>
  <ol><li>First part</li><li>Second part</li></ol><figcaption>Fig. 1. What it shows.</figcaption></figure>
```
```css
.l-plate { display: grid; gap: 16px; }
.l-plate .fig { border: 1px solid var(--ink); padding: 16px; min-width: 0; }
.l-plate ol { columns: 2 12rem; column-gap: 24px; font-size: var(--t-small); padding-left: 1.4em; }
.l-plate figcaption { font-style: italic; font-size: var(--t-small); color: var(--muted); }
@media (min-width: 900px) {
  .l-plate { grid-template-columns: minmax(0, 3fr) minmax(0, 1fr); column-gap: 32px; align-items: start; }
  .l-plate ol { columns: 1; }
  .l-plate figcaption { grid-column: 1; }
}
```

Number the parts inside the SVG with small circles holding the same numbers as the list.

## board: a dense table as the hero

```html
<div class="l-board" role="table">
  <div role="row" class="now"><span class="num">09:10</span><span>Belem</span><span>15E</span><span>On time</span></div>
  <div role="row"><span class="num">10:00</span><span>Monastery</span><span>Gate 2</span><span>Booked</span></div>
</div>
```
```css
.l-board [role=row] { display: grid; grid-template-columns: 4.5rem minmax(0, 1fr) auto; column-gap: 12px; padding: 10px 12px; border-bottom: 1px solid var(--line); align-items: baseline; }
.l-board [role=row] > :nth-child(3) { display: none; }
.l-board .now { background: var(--ink); color: var(--paper); }
@media (min-width: 760px) {
  .l-board [role=row] { grid-template-columns: 6rem minmax(0, 1fr) 8rem 10rem; column-gap: 24px; padding: 12px 16px; }
  .l-board [role=row] > :nth-child(3) { display: block; }
}
```

Fixed slots, one row height. The exception to "do not hide on the phone": a column that repeats elsewhere may drop.

## stub: a panel with a tear-off

```html
<article class="l-stub"><div class="main">Content</div><div class="stub">Two or three facts</div></article>
```
```css
.l-stub { background: var(--card); border-radius: var(--radius); }
.l-stub > * { padding: 24px 20px; }
.l-stub .stub { border-top: 2px dashed var(--line); }
@media (min-width: 760px) {
  .l-stub { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 1fr); }
  .l-stub > * { padding: 32px; }
  .l-stub .stub { border-top: 0; border-left: 2px dashed var(--line); }
}
```

Add the notches from `texture.md` (tear line). One ticket per screen.

## tape: one narrow strip

```html
<div class="l-tape-ground"><article class="l-tape">Lines</article></div>
```
```css
.l-tape { width: 100%; max-width: 25.5rem; margin: 0 auto; background: var(--card); padding: 28px 22px 40px; }
@media (min-width: 860px) {
  .l-tape-ground { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 4fr); column-gap: 72px; align-items: start; }
  .l-tape { grid-column: 2; grid-row: 1 / span 2; margin: 0; transform: rotate(1.2deg); }
}
```

The tape holds the result. Controls and explanation sit beside it on the ground (left column on a desk, above on a phone). On a phone, pin the answer in a bar at the bottom while the controls are in view.

## steps: numbered stages

```html
<section class="l-step"><div class="n" aria-hidden="true">1</div><div><p class="label">Friday</p><h2>Arrive</h2></div><div class="body">Content</div></section>
```
```css
.l-step { display: grid; grid-template-columns: 56px minmax(0, 1fr); column-gap: 12px; margin-top: 56px; }
.l-step > .n { font-family: var(--head); font-size: 4.6rem; line-height: .8; color: var(--accent); }
.l-step > .body { grid-column: 1 / -1; margin-top: 24px; }
@media (min-width: 900px) { .l-steps { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); column-gap: 40px; align-items: start; } }
```

Stages run down the page; with three or four short stages they may sit side by side on a desk (wrap them in `.l-steps`). Give the heading row a fixed height (`grid-template-rows: 5.5rem auto`) so the bodies start level.

## faceoff: two options mirrored

```html
<div class="l-faceoff"><section><h2>Option A</h2><dl><dt>Price</dt><dd>£900</dd></dl></section>
  <section><h2>Option B</h2><dl><dt>Price</dt><dd>£1,150</dd></dl></section></div>
```
```css
.l-faceoff { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
.l-faceoff > section { padding: 16px 12px; }
.l-faceoff > section + section { border-left: 2px solid var(--ink); }
.l-faceoff dt { font-size: 0.75rem; letter-spacing: .12em; text-transform: uppercase; color: var(--muted); margin-top: 16px; }
.l-faceoff dd { margin: 0; font-family: var(--head); font-size: var(--t-h3); }
@media (min-width: 760px) { .l-faceoff > section { padding: 32px 40px; } .l-faceoff > section:first-child { text-align: right; } }
```

Two columns even on a phone: a comparison that stacks stops being one. Keep values short so they fit 170px.

## console: one screen of instruments

```html
<main class="l-console"><header class="top">Title</header><section class="main">Big instrument</section>
  <section class="a">Small</section><section class="b">Small</section><section class="c">Small</section><section class="d">Small</section>
  <section class="day">Strip</section></main>
```
```css
.l-console { display: grid; gap: 12px; padding: 16px; }
.l-console > * { min-width: 0; }
@media (min-width: 900px) {
  .l-console {
    grid-template-columns: 2fr 1fr 1fr;
    grid-template-rows: auto minmax(0, 1fr) minmax(0, 1fr) auto;
    grid-template-areas: "top top top" "main a b" "main c d" "day day day";
    height: 100vh; height: 100dvh; min-height: 700px; max-height: 860px; padding: 20px 24px;
  }
  .l-console .top { grid-area: top; } .l-console .main { grid-area: main; } .l-console .day { grid-area: day; }
  .l-console .a { grid-area: a; } .l-console .b { grid-area: b; } .l-console .c { grid-area: c; } .l-console .d { grid-area: d; }
  .l-console > * { min-height: 0; }
  .l-console .main svg { width: 100%; height: 100%; min-height: 0; }
}
```

Name every area: auto-placement in a fixed-height grid leaves holes. An SVG in a fixed-height cell needs `height: 100%` and `min-height: 0` or it spills over its neighbours.

## mosaic: tiles of unequal weight

```html
<div class="l-mosaic"><article class="big">Hero tile</article><article class="wide">Wide</article><article>One</article><article>Two</article><article>Three</article></div>
```
```css
.l-mosaic { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.l-mosaic > .big, .l-mosaic > .wide { grid-column: span 2; }
@media (min-width: 900px) {
  .l-mosaic { grid-template-columns: repeat(4, minmax(0, 1fr)); grid-auto-rows: minmax(150px, auto); gap: 16px; }
  .l-mosaic > .big { grid-column: span 2; grid-row: span 2; }
}
```

Count the tiles so the rows fill: on a desk the big tile takes 4 cells, a wide one 2, and each row has 4. A tile is big because its content matters more. If all tiles are equal in weight, use a list.

## stage: one object, centred

```html
<div class="l-stage"><div class="left">Controls</div><div class="object">The thing</div><div class="right">Facts</div></div>
```
```css
.l-stage { display: grid; gap: 24px; }
.l-stage .object { order: -1; justify-self: center; }
@media (min-width: 900px) {
  .l-stage { grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); column-gap: 48px; align-items: center; min-height: 80vh; }
  .l-stage .object { order: 0; }
}
```

The one layout where the centre is right. The side groups are small and left-aligned.

## strip: panels in sequence

```html
<div class="l-strip" tabindex="0"><section>Day 1</section><section>Day 2</section><section>Day 3</section></div>
```
```css
.l-strip { display: grid; grid-auto-flow: column; grid-auto-columns: 86%; gap: 12px; overflow-x: auto; scroll-snap-type: x mandatory; -webkit-overflow-scrolling: touch; padding-bottom: 12px; scrollbar-width: thin; }
.l-strip > * { scroll-snap-align: start; min-width: 0; }
@media (min-width: 900px) { .l-strip { grid-auto-columns: minmax(0, 1fr); overflow: visible; } }
```

On a phone the next panel peeks in by 14 percent, which tells the reader to swipe. The strip scrolls inside itself, so the page does not get wider. `tabindex="0"` lets a keyboard scroll it.

## Before moving on

Look at the 390 shot. The hero is on the first screen, nothing is cut off, and no line of text is narrower than 20 characters. Then look at the 1280 shot: the left edges fall on at most four vertical lines, and there is one clear largest thing.
