# viz.js spec reference

One global, `viz`. One call, one plain object.

```js
var chart = viz.chart(el, spec);   // el: an element or a CSS selector. Returns a handle.
chart.update(rows);                // new data, same spec
chart.update('other_dataset');     // follow another dataset by name
chart.update({ highlight: 'Mira', title: 'Mira did the most' });   // patch the spec
chart.destroy();                   // remove it and stop listening
```

Other entry points:

| Call | What it does |
|---|---|
| `viz.defaults({ style: { texture: 'hatch' } })` | Options merged under every spec on the page |
| `viz.refresh()` | Redraw every chart (after swapping a stylesheet; theme attribute changes are seen without it) |
| `viz.types()` | The list of type names |
| `viz.format(1234.5, '$.2')` | The same number formatting the charts use: `"$1,234.50"` |
| `viz.theme(el)` | The resolved tokens as hex colours and font stacks, for hand-made drawing |
| `viz.mix(a, b, t)`, `viz.contrast(a, b)` | Colour helpers (OKLab mix, WCAG contrast ratio) |

A wrong spec never throws and never logs. The chart area shows "Chart not drawn." with the field name and
what is wrong with it.

## Data

- `data: [ {..}, {..} ]`: an array of row objects.
- `data: 'name'`: the dataset `data/name.json`. The chart follows it with `hub.data.on` and redraws on
  every change. Until it arrives the chart shows "Waiting for data".
- `data: [3, 5, 4]`: bare numbers become rows `{ index, value }`.
- An object holding the rows is accepted: `{ rows: [..] }`, `{ columns: [..], rows: [[..]] }`, or any
  object with one array of rows; `pick: 'key'` chooses which.
- Numbers may be text (`"1,200"`, `"$3.50"`, `"45%"`). Anything else non-numeric is treated as missing.
- Dates are ISO strings (`2025-03-09`, `2025-03`, `2025-Q1`, `2025-03-09T14:00`) or `Date` objects.

## Fields common to every type

| Field | Meaning |
|---|---|
| `type` | Required. One of the types below |
| `x` | The dimension: a category or date field |
| `y` | The measure: a numeric field, or a list of fields (wide data) |
| `series` | A field that splits rows into series (long data). Not with a list in `y` |
| `title` | The finding, as a sentence |
| `subtitle` | What is measured: measure, unit, period |
| `note` | Source, date, what is left out. Shown under the chart |
| `unit` | Appended to values in tooltips and shown at the axis: `'kWh'`, `'%'`, `'min'` |
| `format` | Number format for `y`, or `{ x, y, size, value }`. See Formats |
| `highlight` | A value or list of values (category, series name or label) to emphasise; all else is muted |
| `colors` | `{ Name: 's3' }` or a list. Values are token names (`s1`..`s6`, `accent`, `good`, `bad`, `muted`, `ink`) or any CSS colour |
| `color` | One colour for a single-series chart |
| `names` | `{ field: 'Label' }` display names for fields |
| `refs` | Reference lines and bands. See Refs and annotations |
| `annotations` | Notes pinned to data. See Refs and annotations |
| `labels` | `false` hides direct value labels; `true` forces them |
| `legend` | `false` hides the legend |
| `sort` | `'desc'` or `'asc'` for categories by value |
| `facet` | A field: draws one small panel per value, on shared scales. See Small multiples |
| `height` | Plot height in px. Leave unset unless the layout demands it |
| `zero` | `true` forces the y axis to include zero, `false` lets a line start near its data |
| `yDomain`, `xDomain` | `[lo, hi]` to fix an axis. Do not use to cut bars off above zero |
| `log` | `'y'`, `'x'` or `'xy'` on line and scatter. Needs positive values |
| `xLabel`, `yLabel` | Axis captions (scatter fills them in from the field names) |
| `xType` | `'time'`, `'num'` or `'cat'` to override detection |
| `table` | `false` removes the data table; `'open'` shows it expanded |
| `tooltip` | `false` turns tooltips and keyboard focus off |
| `onSelect` | `function (row) {}` called on click, tap or Enter on a mark |
| `name` | Replaces the generated accessible name |
| `empty` | Text shown when there are no rows |
| `style` | Per-chart look. See Style |
| `class` | Extra class on the figure |
| `animate` | `false` skips the short fade-in (it is already off under reduced motion) |

## Formats

A format is a short string, an object or a function.

| Format | Input | Shown as | Notes |
|---|---|---|---|
| (none) | 1234.5 | `1,235` | Decimals are kept only where they matter: 3.14159 is `3.14`, 0.00123 is `0.0012` |
| (none) | 12345 | `12.3k` | From 10,000 up: `k`, `M`, `B`, `T`; past that `5.97×10²⁴` |
| `'$'` `'€'` `'£'` | 4200000 | `$4.2M` | |
| `'%'` | 42.5 | `42.5%` | The value is already a percentage |
| `'pct'` | 0.42 | `42%` | The value is a fraction |
| `'.1'` `'.2'` | 1234.5 | `1,234.5` `1,234.50` | Fixed decimals |
| `'full'` | 123456 | `123,456` | Never abbreviate |
| `'compact'` | 1234.5 | `1.23k` | Abbreviate from 1,000 |
| `'year'` | 2024 | `2024` | No thousands separator |

Combine them: `'$.2'`, `'pct.1'`, `'$ compact'`. Object form: `{ prefix, suffix, decimals, compact, scale }`.
Function form: `function (v) { return v + ' laps'; }`.

## Refs and annotations

```js
refs: [
  { y: 600, label: 'Solar covers up to here' },      // a line on the measure axis
  { y: [78, 80], label: 'Goal range' },              // a band
  { x: '2025-08-03', label: 'Moved house' },         // a line on the dimension axis
  { x: ['2025-06', '2025-08'], label: 'Summer' }     // a band on the dimension axis
],
annotations: [
  { x: '2025-09', y: 78, text: 'Passes Moss' },      // a ring on the point, text placed clear of other labels
  { x: '2025-08-03', text: 'Scale broken for a week' }   // only x: a rule across the plot
]
```

Each takes `color`. An annotation also takes `dx`, `dy` to nudge the text and, in small multiples, `facet`
to pin it to one panel. Refs widen the axis so they are always in view. On horizontal charts `y` still means
the measure.

## Style

Set per chart in `style`, for the page with `viz.defaults({ style })`, or in CSS as `--viz-<name>` on
`:root` (camelCase becomes kebab-case: `--viz-line-width`). Order of precedence: built-in, CSS, defaults, spec.

| Option | Values | Default |
|---|---|---|
| `corner` | px radius on bar ends and cells | follows `--radius`, at most 6 |
| `stroke` | px outline on filled marks | 0 |
| `strokeColor` | token name or colour | `ink` |
| `lineWidth` | px | 2.5 |
| `curve` | `linear`, `smooth`, `step` | `linear` |
| `dots` | `auto`, `none`, `filled`, `hollow` (markers show at 30 points or fewer) | `auto` |
| `texture` | `solid`, `hatch`, `dots`, `cross` | `solid` |
| `fillOpacity` | 0 to 1, areas and bubbles | per type |
| `grid` | `lines`, `dashed`, `dots`, `none` | `lines` |
| `axis` | `line`, `none` | `line` |
| `gap` | share of a band left empty between bars, 0 to 0.8 | 0.28 |
| `offset` | px hard shadow under bars and cells | 0 |
| `blend` | a `mix-blend-mode` for marks, e.g. `multiply` | `normal` |
| `font` | `body`, `head`, `mono` or a font-family | `body` |
| `cell` | `square`, `round` for waffle and calendar | `square` |

Class hooks for page CSS: `.viz`, `.viz-type-<type>`, `.viz-title`, `.viz-sub`, `.viz-note`, `.viz-legend`,
`.viz-tip`, `.viz-table`, `.viz-msg`, `.viz-stat-value`, `.viz-stat-label`, `.viz-stat-delta`, and inside the
SVG `.viz-mark`, `.viz-line`, `.viz-area`, `.viz-dot`, `.viz-tick`, `.viz-val`, `.viz-grid`, `.viz-axis`,
`.viz-ref`, `.viz-band`, `.viz-median`, `.viz-target`, `.viz-flow`. The library's stylesheet is inserted
first in `<head>`, so page rules of equal specificity win.

## The types

Every example below runs as written. `el` is an element or selector.

### bar

Sizes across categories or periods. Bars start at zero. Long category names switch it to horizontal by
itself; `horizontal: true` or `false` forces it. One series shows its values on the bars.

```js
viz.chart(el, {
  type: 'bar', x: 'aisle', y: 'spend', format: '$', sort: 'desc', highlight: 'Produce',
  title: 'Produce is the biggest line on the grocery bill',
  data: [{ aisle: 'Produce', spend: 412 }, { aisle: 'Dairy', spend: 268 }, { aisle: 'Bakery', spend: 97 }]
});
```

Grouped (several bars per category): a list in `y`, or `series`.

```js
viz.chart(el, {
  type: 'bar', x: 'person', y: 'times', series: 'chore', title: 'Everyone has one chore they own',
  data: [{ person: 'Mira', chore: 'Dishes', times: 10 }, { person: 'Mira', chore: 'Bins', times: 4 },
         { person: 'Jonah', chore: 'Dishes', times: 8 }, { person: 'Jonah', chore: 'Bins', times: 15 }]
});
```

Stacked: `stack: true`. Shares of each bar: `stack: 'percent'`.

```js
viz.chart(el, {
  type: 'bar', x: 'month', y: ['power', 'gas'], stack: true, title: 'Gas drives the winter peak',
  data: [{ month: '2025-01', power: 871, gas: 480 }, { month: '2025-02', power: 880, gas: 470 }, { month: '2025-03', power: 817, gas: 390 }]
});
```

Diverging (values either side of zero, coloured by sign): `diverging: true`, `colors: [positive, negative]`.

```js
viz.chart(el, {
  type: 'bar', x: 'item', y: 'amount', format: '$', diverging: true, colors: ['good', 'bad'], horizontal: true,
  title: 'Rent takes a third of the salary',
  data: [{ item: 'Salary', amount: 5200 }, { item: 'Rent', amount: -1850 }, { item: 'Groceries', amount: -690 }]
});
```

### line, step

Change over time or over an ordered number. Missing values break the line. Up to eight series are labelled
at the line ends on wide layouts; on a phone a legend is used. `type: 'step'` holds each value until the next.

```js
viz.chart(el, {
  type: 'line', x: 'month', y: 'plays', series: 'band', highlight: 'Kiln',
  title: 'Kiln went from last place to first',
  annotations: [{ x: '2025-03', y: 75, text: 'Passes Moss' }],
  data: [{ month: '2025-01', band: 'Kiln', plays: 20 }, { month: '2025-02', band: 'Kiln', plays: 48 }, { month: '2025-03', band: 'Kiln', plays: 75 },
         { month: '2025-01', band: 'Moss', plays: 80 }, { month: '2025-02', band: 'Moss', plays: 76 }, { month: '2025-03', band: 'Moss', plays: 71 }]
});
```

```js
viz.chart(el, {
  type: 'step', x: 'hour', y: 'level', unit: '%', zero: true, title: 'One charge lasted nine hours',
  data: [{ hour: '2025-11-01T08:00', level: 100 }, { hour: '2025-11-01T11:00', level: 71 }, { hour: '2025-11-01T14:00', level: 40 }, { hour: '2025-11-01T17:00', level: 12 }]
});
```

### area

A line with its quantity filled to zero: use when the amount, not just the direction, matters.
`stack: true` stacks series (`'percent'` for shares). Stack only things that add up.

```js
viz.chart(el, {
  type: 'area', x: 'month', y: 'saved', format: '$', title: 'Savings passed $4k in March',
  refs: [{ y: 4000, label: 'Holiday fund' }],
  data: [{ month: '2025-01', saved: 2400 }, { month: '2025-02', saved: 3100 }, { month: '2025-03', saved: 4150 }]
});
```

### sparkline

A word-sized line with no axes: the shape and the latest value. `fill: true` shades under it,
`extremes: true` marks the low and high, `refs` draws a normal band.

```js
viz.chart(el, { type: 'sparkline', y: 'kg', unit: 'kg', refs: [{ y: [78, 80] }],
  data: [{ kg: 84.2 }, { kg: 83.9 }, { kg: 83.1 }, { kg: 82.4 }, { kg: 81.0 }, { kg: 80.2 }] });
```

### stat

One number that matters, what it is, how it moved, and the run behind it. With `y` it takes the last row
as the value; `compare: 'first'` measures the change from the first row, a number compares with that number,
otherwise with the row before. `goodWhen: 'down'` flips which direction is green; `'none'` keeps it neutral.
Without data, pass `value` (and `delta` if you have one).

```js
viz.chart(el, { type: 'stat', x: 'month', y: 'saved', format: '$', label: 'Saved so far', compare: 'first',
  data: [{ month: '2025-01', saved: 2400 }, { month: '2025-02', saved: 3100 }, { month: '2025-03', saved: 4150 }] });
```

```js
viz.chart(el, { type: 'stat', value: 0.973, format: 'pct.1', label: 'Uptime this month', delta: -0.004, compareLabel: 'on October' });
```

### scatter, bubble

Two measures per row. `size` adds a third as area (`type: 'bubble'` is the same chart). `label` names
points: highlighted points are always labelled, the rest where there is room. `trend: true` draws a
straight-line fit. `log: 'xy'` for values spanning several powers of ten.

```js
viz.chart(el, {
  type: 'scatter', x: 'size', y: 'price', series: 'area', format: { y: '$' }, trend: true,
  xLabel: 'Floor area, m²', yLabel: 'Asking price', title: 'Old town costs more at every size',
  data: [{ size: 60, price: 210000, area: 'North' }, { size: 95, price: 300000, area: 'North' }, { size: 140, price: 395000, area: 'North' },
         { size: 62, price: 320000, area: 'Old town' }, { size: 100, price: 470000, area: 'Old town' }, { size: 150, price: 690000, area: 'Old town' }]
});
```

```js
viz.chart(el, {
  type: 'bubble', x: 'distance', y: 'year', size: 'diameter', label: 'planet', highlight: 'Earth', log: 'xy',
  xLabel: 'Distance from the Sun, AU', yLabel: 'Length of year, Earth years', title: 'Far planets have very long years',
  data: [{ planet: 'Mercury', distance: 0.39, year: 0.24, diameter: 4879 }, { planet: 'Earth', distance: 1, year: 1, diameter: 12756 },
         { planet: 'Jupiter', distance: 5.2, year: 11.86, diameter: 142984 }, { planet: 'Neptune', distance: 30.05, year: 164.8, diameter: 49528 }]
});
```

### histogram

How one measure is spread. `x` is the field to bin; `bins` suggests how many.

```js
viz.chart(el, {
  type: 'histogram', x: 'minutes', unit: 'min', bins: 8, title: 'Most commutes take 20 to 30 minutes',
  refs: [{ x: 45, label: 'Late for standup' }],
  data: [18, 21, 22, 23, 24, 24, 25, 26, 26, 27, 28, 29, 31, 33, 38, 47, 52].map(function (m) { return { minutes: m }; })
});
```

### strip (beeswarm)

One dot per row, a row per group, a rule at each median. Shows clusters, gaps and stragglers that an average
hides. `x` (the group) is optional. `label` names dots in tooltips; `jitter: true` scatters instead of packing.

```js
viz.chart(el, {
  type: 'strip', x: 'day', y: 'hours', unit: 'h', highlight: 'Sat', title: 'Saturday sleep runs an hour longer',
  data: [{ day: 'Fri', hours: 6.2 }, { day: 'Fri', hours: 6.9 }, { day: 'Fri', hours: 7.1 }, { day: 'Fri', hours: 7.4 },
         { day: 'Sat', hours: 7.6 }, { day: 'Sat', hours: 8.1 }, { day: 'Sat', hours: 8.3 }, { day: 'Sat', hours: 9.0 }]
});
```

### box

The spread of each group as a box (lower quartile to upper quartile), a rule at the median, whiskers and
outlier dots. A group with fewer than 5 values is drawn as its dots, because quartiles of three numbers
mean nothing.

```js
viz.chart(el, {
  type: 'box', x: 'route', y: 'minutes', unit: 'min', title: '10 km times vary twice as much as 5 km',
  data: [26, 27, 27, 28, 29, 30, 33].map(function (m) { return { route: '5 km', minutes: m }; })
    .concat([52, 55, 57, 58, 60, 63, 70].map(function (m) { return { route: '10 km', minutes: m }; }))
});
```

### heatmap

A value for every pair of two categories, as colour. Missing pairs are drawn as empty dashed cells. Values
are printed in the cells when they fit. Negative values switch to a two-colour scale around zero.

```js
viz.chart(el, {
  type: 'heatmap', x: 'hour', y: 'day', value: 'minutes', unit: 'min', title: 'Screens peak at 9 pm',
  data: [{ day: 'Fri', hour: '18:00', minutes: 32 }, { day: 'Fri', hour: '21:00', minutes: 71 },
         { day: 'Sat', hour: '18:00', minutes: 38 }, { day: 'Sat', hour: '21:00', minutes: 86 }]
});
```

### calendar

One cell per day, weeks as columns. Days with no row are outlined, not filled. Wraps into equal blocks on a
narrow screen.

```js
viz.chart(el, {
  type: 'calendar', x: 'date', y: 'steps', title: 'Weekends are the long walks',
  data: Array.from({ length: 70 }, function (_, i) { var d = new Date(2025, 8, 1 + i);
    return { date: d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'), steps: 5000 + (d.getDay() % 6 === 0 ? 5000 : 0) + (i * 37) % 2000 }; })
});
```

### slope

The same things at two moments: who rose, who fell, who crossed. `y` names exactly two fields.
`colors: [rising, falling]` colours by direction.

```js
viz.chart(el, {
  type: 'slope', x: 'reader', y: ['y2024', 'y2025'], names: { y2024: '2024', y2025: '2025' }, highlight: 'Tess',
  title: 'Tess tripled her reading in a year',
  data: [{ reader: 'Jonah', y2024: 31, y2025: 58 }, { reader: 'Tess', y2024: 12, y2025: 37 }, { reader: 'Ash', y2024: 26, y2025: 22 }]
});
```

### dumbbell

Two values per row and the gap between them. `y` names exactly two fields: from (hollow dot) and to (solid
dot). `sort: 'gap'` orders by the change.

```js
viz.chart(el, {
  type: 'dumbbell', x: 'item', y: ['last', 'now'], names: { last: 'A year ago', now: 'Now' }, format: '$.2', sort: 'gap',
  title: 'Coffee rose most',
  data: [{ item: 'Coffee beans', last: 9.5, now: 13.2 }, { item: 'Butter', last: 4.2, now: 5.1 }, { item: 'Oat milk', last: 2.9, now: 2.7 }]
});
```

### bullet (progress)

A value against a target or a maximum. `target` and `max` are each a number or a field. `ranges: [a, b]`
shades bands behind the bar (poor, fair). With only `max` it is a progress bar.

```js
viz.chart(el, {
  type: 'bullet', x: 'goal', y: 'saved', target: 'target', max: 'target', format: '$',
  title: 'The bike is paid for; the roof is a long way off',
  data: [{ goal: 'Holiday', saved: 2100, target: 3000 }, { goal: 'New bike', saved: 950, target: 900 }, { goal: 'Roof repair', saved: 1200, target: 8000 }]
});
```

### waffle

Parts of one whole as 100 squares, each one percent. For 2 to 6 parts. With one part and `total`, the rest
is drawn empty (`restLabel` names it).

```js
viz.chart(el, {
  type: 'waffle', x: 'group', y: 'share', title: 'A third of the plate is vegetables',
  data: [{ group: 'Vegetables', share: 34 }, { group: 'Grains', share: 26 }, { group: 'Protein', share: 21 }, { group: 'Fruit', share: 11 }, { group: 'Treats', share: 8 }]
});
```

### treemap

Many parts of one total, sized by area. `series` groups and colours them. Zero and negative rows are left
out and the note says how many.

```js
viz.chart(el, {
  type: 'treemap', x: 'folder', y: 'gb', series: 'kind', unit: 'GB', title: 'Video takes a third of the disk',
  data: [{ folder: 'Videos', kind: 'Media', gb: 655 }, { folder: 'Photos', kind: 'Media', gb: 412 }, { folder: 'Games', kind: 'Apps', gb: 301 },
         { folder: 'Backups', kind: 'Work', gb: 210 }, { folder: 'Projects', kind: 'Work', gb: 143 }, { folder: 'System', kind: 'System', gb: 118 }]
});
```

### sankey (flow)

Where a total goes. Rows are links: `source`, `target`, `value`. Stages are worked out from the links.
A link that loops back cannot be drawn and says so.

```js
viz.chart(el, {
  type: 'sankey', source: 'from', target: 'to', value: 'kwh', unit: 'kWh', title: 'Over half the power comes from the grid',
  data: [{ from: 'Solar', to: 'Home', kwh: 38 }, { from: 'Grid', to: 'Home', kwh: 52 },
         { from: 'Home', to: 'Heating', kwh: 41 }, { from: 'Home', to: 'Car', kwh: 22 }, { from: 'Home', to: 'Other', kwh: 27 }]
});
```

### timeline (gantt)

Spans and milestones on one time axis. `x` labels the row, `start` and `end` are date (or number) fields.
A row with no `end` is a milestone, drawn as a diamond. Rows that share a label share a lane.

```js
viz.chart(el, {
  type: 'timeline', x: 'task', start: 'start', end: 'end', series: 'phase', title: 'Kitchen back in use by late June',
  refs: [{ x: '2026-04-10', label: 'Today' }],
  data: [{ task: 'Design', start: '2026-01-05', end: '2026-02-06', phase: 'Plan' }, { task: 'Build', start: '2026-03-16', end: '2026-06-05', phase: 'Build' },
         { task: 'Inspection', start: '2026-05-04', end: null, phase: 'Plan' }, { task: 'Paint', start: '2026-06-08', end: '2026-06-19', phase: 'Finish' }]
});
```

## Small multiples

Add `facet: 'field'` to any spec. One panel per value, laid out to the container width, on shared scales so
panels compare honestly (`facetScales: 'free'` lets each panel scale itself: say so in the subtitle).
`columns` caps the columns, `facetMinWidth` sets the narrowest panel (default 190), `maxFacets` the most
panels (default 12; the note says when some are left out).

```js
viz.chart(el, {
  type: 'area', x: 'month', y: 'mm', facet: 'city', unit: 'mm', title: 'Bergen is wet all year; Cairo never is',
  data: [{ city: 'Bergen', month: '2025-01', mm: 240 }, { city: 'Bergen', month: '2025-04', mm: 120 }, { city: 'Bergen', month: '2025-07', mm: 150 },
         { city: 'Cairo', month: '2025-01', mm: 5 }, { city: 'Cairo', month: '2025-04', mm: 1 }, { city: 'Cairo', month: '2025-07', mm: 0 }]
});
```

## What the library does for you

- Lays out for the real width of its container and again when that changes. Text is never under 12px.
- On narrow screens: long category names move above their bars, end labels become a legend, a calendar
  wraps, small multiples drop to one column.
- Thins date and number tick labels so they never overlap; category labels are shortened with an ellipsis
  and shown in full in the tooltip.
- Keeps direct labels, reference labels and annotations clear of each other.
- Tooltips by pointer and touch; by keyboard, Tab to the chart, arrow keys to step through marks, Home and
  End, Escape to close. `role="img"` with a generated name; tooltips are announced.
- Colours past the sixth series are grey. Fold a long tail into "Other" instead (`profile.py --top`).
- Respects `prefers-reduced-motion`. Uses no storage and no network. Every string from the data is a text
  node, never markup.
