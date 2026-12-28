# Dashboards and multi-view stories

Several charts on one page are one piece of design, not several. This file covers how to compose them,
how to keep them consistent, how to wire controls and live data, and how to make them hold together on a
phone. Page-level layout, type and colour belong to `miracle-artifact-design`; this file is about the charts.

## Two kinds of page

| | Story | Monitor |
|---|---|---|
| Reader | Reads once, top to bottom | Returns often, glances |
| Order | An argument: finding, evidence, detail | Importance: what needs action first |
| Text | Headings are sentences; a line or two between charts | Almost none; labels only |
| Titles | State findings | Name the measure (the finding changes daily), with the current value beside it |
| Data | Fixed at publish time | Dataset names, updated through `hub.data.on` |

Decide which one you are making before placing anything. Mixed pages fail at both.

## Composition: weight follows importance

Do not start from a grid of equal cards. Start from a ranking.

1. Write the findings in order of importance. The first is the page's headline.
2. The first finding gets the lead position: full width (or two thirds), the tallest chart, the largest title.
3. The next two or three get supporting charts at half or a third of the width.
4. Everything else is detail: small multiples, a table, or a "Data table" the reader opens.
5. Headline numbers go above the lead chart as `stat` tiles: at most four, most important first.

Rules that keep it from turning into a wall:

- **At most one lead.** If two charts are equal in size and position, the reader does not know where to look.
- **Five to seven views on one screen.** More than that, split into sections with sentence headings, or cut.
- **No chart without a reason.** For each one, finish the sentence "the reader needs this to see that ...".
- **Vary the form with the question.** Six bar charts in a row usually means one chart with `facet`, or one
  table.
- **Group by question, not by data source.** "How are we doing?", "Why?", "What next?".
- **White space separates groups; borders are not needed around every chart.** A card around every chart
  makes them all look equally important.

A layout that works for most pages (the CSS grid itself comes from the design skill):

```html
<header>  title, one-sentence summary, date of the data  </header>
<section class="stats">  3 or 4 stat tiles  </section>
<section class="lead">   the main chart, wide  </section>
<section class="pair">   two supporting charts side by side  </section>
<section class="detail"> small multiples or a table  </section>
<footer>  sources, method, what is left out  </footer>
```

## Consistency across charts

- **One entity, one colour, everywhere.** viz.js remembers: a name keeps the colour that the first chart gave it. To
  choose the colours yourself, or when one thing goes by two names, give every chart the same map:
  ```js
  var COLORS = { Mira: 's1', Jonah: 's2', Tess: 's3', Ash: 's4' };
  viz.chart('#a', { type: 'line', ..., series: 'person', colors: COLORS });
  viz.chart('#b', { type: 'bar', ..., x: 'chore', series: 'person', colors: COLORS });
  ```
  Colour follows the entity, never its rank: a filter must not repaint the survivors.
- **One measure, one format.** Put shared options in `viz.defaults({ format: '$', unit: '' })` or a shared
  object spread into each spec.
- **Same dimension, same order.** If people are sorted by total in one chart, keep that order in the others
  unless a chart's own point is its sorting.
- **Same time range** across charts that sit together, set with `xDomain`, so lines line up vertically.
- **Shared scales when charts are compared, free scales when they are not.** Small multiples share scales by
  default. Two unrelated measures should not be forced onto one.
- **One highlight per page where possible.** If the page is about Tess, Tess is highlighted in every chart.
- **Status colours mean status only.** `good`, `warn`, `bad` are for meeting or missing something, always
  with a word or symbol beside them, never as "series 4".

## Small multiples

Use `facet` when the same chart is wanted for many groups.

- Order the panels deliberately: by size, by the measure's latest value, or in the natural order of the
  groups. Data arrives in the order you sort it; panels appear in the order of first appearance.
- Shared scales are the default and the honest choice. Use `facetScales: 'free'` only when the shapes
  matter and the sizes do not, and say "each panel has its own scale" in the subtitle.
- Keep each panel simple: one series, no legend, the panel title is the group name. Line, area, bar and
  sparkline-like forms work best.
- Twelve panels is the default limit. Past that, a heatmap shows the same thing in less space.

## Stat tiles

```js
viz.chart('#saved', { type: 'stat', data: 'savings', x: 'month', y: 'saved', format: '$', label: 'Saved so far', compare: 'first' });
```

- The label says what the number is in plain words, including the period.
- The change needs a reference: "on last month", "since January" (`compareLabel`).
- Set `goodWhen: 'down'` for costs, errors, waiting times; `'none'` when a direction is neither good nor bad.
- Three or four tiles. Seven tiles is a table pretending not to be one.
- Do not repeat a tile's number as the title of the chart below it; let the chart add something.

## Controls and linked views

Add a control only for a question the reader will actually ask. Each control changes what is shown by
calling `update` on the handles.

```html
<div class="controls" role="group" aria-label="Period">
  <button data-months="3" aria-pressed="false">3 months</button>
  <button data-months="12" aria-pressed="true">12 months</button>
</div>
<div id="trend"></div><div id="by-aisle"></div>
<script>
var rows = [];                                   // filled from the dataset below
var trend = viz.chart('#trend', { type: 'line', data: [], x: 'month', y: 'spend', format: '$' });
var aisles = viz.chart('#by-aisle', { type: 'bar', data: [], x: 'aisle', y: 'spend', format: '$', sort: 'desc' });
function show(months) {
  var keep = rows.slice(-months);
  trend.update(keep);
  aisles.update(totalsByAisle(keep));            // your own small function
}
document.querySelector('.controls').addEventListener('click', function (e) {
  var b = e.target.closest('button'); if (!b) return;
  document.querySelectorAll('.controls button').forEach(function (x) { x.setAttribute('aria-pressed', x === b); });
  show(+b.dataset.months);
});
hub.data.on('spend', function (value) { rows = value || []; show(12); });
</script>
```

- Controls sit in one row above the charts they change, and say what they are set to.
- Use real `<button>`, `<select>` and `<input>` elements so keyboard and screen readers work.
- Linking two charts: `onSelect` on one, `update({ highlight })` on the others.
  ```js
  var bars = viz.chart('#bars', { ..., onSelect: function (row) { lines.update({ highlight: row ? row.person : null }); } });
  ```
- Keep the answer on the page when a filter empties a chart: viz.js shows "No data yet"; set `empty` to
  something more helpful ("No spending in this period").
- Remember a reader's choice with `hub.store` (see `miracle-artifacts`), never with browser storage.

## Live data

A spec with `data: 'name'` follows the dataset and redraws on each change. That is enough for most pages.

- When several charts are computed from one dataset, subscribe once and `update` each, as in the example
  above, instead of giving each chart its own derived dataset.
- A chart that redraws must not jump. Fix what should stay still: `yDomain` for a known range (0 to 100%),
  `xDomain` for a fixed window. Leave it automatic when the range is not known.
- Show when the data was last updated, in words, near the title. A live page with no timestamp cannot be
  trusted.
- Titles on a monitor name the measure and let a `stat` tile or the end label carry the current value. A
  title that states a finding will be wrong tomorrow.
- Empty and waiting states are part of the design. Look at the page with no data at all before publishing.

## On a phone

At 390px wide every chart is full width, one under another.

- Order matters more: the lead finding and its chart come first, the detail last.
- Stat tiles go two to a row, or one.
- viz.js adapts each chart (labels above bars, legends instead of end labels, wrapped calendars, single
  column small multiples). Do not fight it with fixed heights.
- Prefer forms that are tall and narrow: horizontal bars, dumbbells, strips, timelines. Wide forms with
  many columns (a 24-column heatmap, a 30-bar vertical chart) should be re-cut: fewer columns, or the
  transpose.
- Tooltips work by touch, but the main point must be readable without touching anything: direct labels,
  values on bars, a title that says it.

## Before publishing

- [ ] Squint at the page: the lead chart is the first thing seen.
- [ ] Every chart has a finding (story) or a named measure with its current value (monitor).
- [ ] The same person, category or measure has the same colour and format in every chart.
- [ ] No two charts say the same thing.
- [ ] Sources, date of the data and method are on the page.
- [ ] Checked at 1280 and 390 wide, with data, with no data, and in the page's dark theme if it has one.
