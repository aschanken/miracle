---
name: miracle-dataviz
description: Profile data, choose a chart form, draw it with viz.js
version: 1.0.0
author: Miracle
license: MIT
metadata:
  hermes:
    tags: [charts, data, visualization, artifacts, miracle]
    related_skills: [miracle-artifacts, miracle-artifact-design]
---

# Miracle dataviz

Turn data into a picture that answers one question, inside a Miracle artifact. Two tools do the heavy work:
`scripts/profile.py` reads the data and tells you what is in it, and `assets/viz.js` draws 19 chart types, and small
multiples of any of them, from one plain spec. Your job is the part no tool can do: deciding what the reader needs to see.

## When to Use

- An artifact has to show numbers: a trend, a comparison, a spread, a share, a flow, a schedule.
- You were handed a CSV, TSV, JSON, JSONL or SQLite file and need to know what is in it.
- A page needs several charts that read as one story, or one headline number.

Not for: page layout, type and colour (load `miracle-artifact-design`), or bundling, checking and publishing
(load `miracle-artifacts`). This skill fills the chart-shaped holes in a page those two skills build.

## The order of work

Do the steps in this order. Most bad charts come from starting at step 3.

### 1. Write the question

One sentence, from the reader's side: "Is the power bill going down?", "Which chore does nobody do?".
If you cannot write it, you are not ready to draw. Each chart answers exactly one question.

### 2. Profile the data

Run with `terminal`:

```
python3 ${HERMES_SKILL_DIR}/scripts/profile.py DATAFILE
python3 ${HERMES_SKILL_DIR}/scripts/profile.py home.db --table readings
```

Read all five parts of the report: COLUMNS (type, range, missing), PROBLEMS (duplicates, outliers, gaps,
text mixed into numbers), FACTS WORTH SAYING (computed sentences you can use as titles), FORMS (two or three
chart forms, each with a reason and a ready spec), NEXT. Never chart a file you have not profiled: the
problems list is where wrong charts are prevented.

### 3. Decide if it is a chart at all

| The content is | Use |
|---|---|
| One number | A sentence, or a `stat` tile |
| Two or three numbers | A sentence that compares them |
| Exact values the reader will look up | A table (plain HTML) |
| A shape: trend, gap, cluster, outlier, rank | A chart |

### 4. Choose the form by the question

| The question is about | First choice | Also consider |
|---|---|---|
| Change over time, one or a few series | `line` | `bar` for 14 periods or fewer, `step` for levels that jump |
| Change over time, many series | `line` with `highlight`, or `facet` | `heatmap` |
| Size across named things | `bar` (sorted, horizontal when names are long) | `treemap` over 12 parts |
| Two values per thing | `dumbbell` | `slope` for before and after |
| Share of one whole | `waffle` (6 parts or fewer) | `bar` with `stack: 'percent'` |
| How values spread | `histogram` | `strip` under 400 rows, `box` per group |
| Link between two measures | `scatter` | `bubble` for a third |
| Rhythm by day | `calendar` | `heatmap` (weekday by hour) |
| Where a total goes | `sankey` | sorted `bar` of the links |
| Tasks and spans | `timeline` | |
| Progress to a target | `bullet` | `stat` |
| The latest number | `stat` with its sparkline | |

There is no pie, donut, gauge, radar, 3D or dual-axis chart, on purpose. Read
`references/choosing-a-form.md` when two forms seem equally good, or the data has more than six series, a
skewed measure or both positive and negative values.

### 5. Shape the data

If a FORMS entry has a `shape:` line, run it. It groups, sums, bins, pivots, resamples dates or folds a
long tail into "Other", and writes `data/<name>.json` in the working folder. A chart of 20,000 raw rows is
almost always a chart that needed `--resample` or `--group` first.

```
python3 ${HERMES_SKILL_DIR}/scripts/profile.py bank.csv --resample month --agg sum:Amount --out WORK --name spend_by_month
```

### 6. Draw it

Copy the library into the working folder once (`terminal`):

```
python3 -c "import shutil; shutil.copy(r'${HERMES_SKILL_DIR}/assets/viz.js', 'viz.js')"
```

In `index.html`, after the page's stylesheet:

```html
<div id="spend"></div>
<script src="viz.js"></script>
<script>
viz.chart('#spend', {
  type: 'line', data: 'spend_by_month', x: 'Date', y: 'Amount', format: '$',
  title: 'Spending fell every month since August',
  subtitle: 'Total spend per month, joint and personal accounts',
  note: 'Source: bank export, 1 Dec 2025. Rent is included.'
});
</script>
```

`data` is either an array of row objects or the name of a dataset (`data/<name>.json`); a name is followed
through `hub.data.on`, so the chart redraws when the hub pushes new rows. `x` is the dimension (category or
date), `y` the measure (one field or a list), `series` splits rows by a field. The chart takes its colours,
fonts and corner radius from the page's CSS tokens and redraws when the theme or the width changes. Read
`references/spec.md` for every option and a copyable example of each type.

### 7. Annotate

A chart without these is a puzzle. Check each one:

1. **The title states the finding**, not the topic. "Gas drives the winter peak", not "Utility usage".
   Use a line from FACTS WORTH SAYING if it is the point. Confirm the sentence is true of the data shown.
2. **The subtitle says what is measured**: the measure, the unit, the period.
3. **One thing is emphasised.** Set `highlight` to the bar, line or point the title is about; the rest step
   back to a quiet tone. If everything is coloured, nothing is.
4. **Labels sit on the marks.** Lines are labelled at their ends and single-series bars carry their values
   without you asking. A legend appears only when direct labels cannot fit.
5. **Context is drawn, not described.** A target, a limit or a normal range goes in `refs`; an event that
   explains a turn goes in `annotations`. Two annotations at most.
6. **The note names the source and the date**, and anything left out.

### 8. Interaction

Every chart already has pointer, touch and keyboard tooltips, an accessible name and a "Data table" a reader
can open. Add a control only for a real follow-up question; it calls `chart.update({ ... })` on the handle
`viz.chart` returns. Do not animate data for effect.

### 9. Honesty checks

Run this list on every chart before it ships. Each is a yes or no.

- [ ] Bars and areas start at zero. (viz.js enforces this; do not fight it with `yDomain`.) A line may start
      above zero, and then the axis labels must be visible.
- [ ] No two y scales on one chart. Two measures with different units get two charts, one above the other.
- [ ] Missing data shows as missing: a broken line, an empty cell. Never as zero, never bridged.
- [ ] Any group with fewer than 5 rows shows its points, not an average, and the count is stated.
- [ ] Every number has its unit (`unit`, `format`) and its period.
- [ ] Sums are of things that add up. Do not stack or total temperatures, rates, percentages or averages.
- [ ] Outliers from the profile report are kept and explained, or removed with a `note` that says so.
- [ ] If the values are estimates, say so in the subtitle; if there is a range, draw it with `refs`.
- [ ] Categories past six are folded into "Other" (`--top N`) or split into small multiples; colour is not
      asked to tell nine things apart.
- [ ] The title is still true after the last data change.

### 10. Look at it

Build and open the page as `miracle-artifacts` describes, screenshot it at desktop and phone width, and read
it with `vision_analyze`. Can the finding be read in five seconds? Do labels collide or get cut off? A box
saying "Chart not drawn" names the spec field to fix.

## Several charts on one page

A dashboard is not a grid of equal cards. Decide the order of importance first, then give space by it:

- One lead chart, wide and tall, that carries the main finding. Two or three supporting charts, smaller.
- Headline numbers (`stat`) sit at the top, three or four at most, each with what it is and how it moved.
- Charts that share a dimension share its scale, its order and its colours. A person is the same colour in
  every chart on the page: viz.js keeps this for equal names, and `colors: { Mira: 's2' }` sets it.
- The same measure across many groups is one chart with `facet`, not many separate charts.
- Section headings are sentences that carry the story from one chart to the next.

Read `references/dashboards.md` before laying out a page with three or more charts or any page that
updates live.

## Making it look like the page

viz.js reads `--paper --card --ink --muted --line --accent --s1` to `--s6`, `--good --warn --bad`,
`--body --head --mono --radius`. Charts on two different pages should not look like the same chart
recoloured, so set the page's chart character once, in CSS on `:root` or with `viz.defaults`:

```css
:root { --viz-texture: hatch; --viz-stroke: 1.5; --viz-offset: 3; --viz-grid: none; --viz-dots: hollow; }
```

Hooks: `corner`, `stroke`, `strokeColor`, `lineWidth`, `curve` (linear, smooth, step), `dots`, `texture`
(solid, hatch, dots, cross), `fillOpacity`, `grid` (lines, dashed, dots, none), `axis`, `gap`, `offset`,
`blend`, `font` (body, head, mono), `cell` (square, round). The page's direction and its tokens come from
`miracle-artifact-design`; match the chart character to it (a blueprint page gets mono labels and a dashed
grid, a soft editorial page gets smooth curves and round cells).

## When the library does not draw it

Maps, networks, radial layouts, custom diagrams and anything animated frame by frame are drawn by hand in
SVG or canvas. Read `references/custom-drawing.md` first: it gives the rules viz.js follows (real-pixel
layout, 12px minimum text, tokens through `viz.theme()`, text nodes instead of markup) so a hand-made chart
sits beside the others without looking foreign.

## Pitfalls

- Always run `scripts/profile.py` before choosing a form; `--help` lists the shaping options.

- A spec field naming a column that does not exist draws a message naming the field. Fix the spec; do not
  wrap the call in try/catch.
- `data: 'name'` needs `data/name.json` in the working folder. An empty or late dataset shows "Waiting for
  data" and then "No data yet", which is correct behaviour, not a bug.
- Numbers stored as text ("$1,200", "45%") are parsed by both tools. Text that is not a number ("n/a",
  "TBD") is treated as missing and reported.
- Dates must be ISO (`2025-03-09`, `2025-03`, `2025-03-09T14:00`) by the time they reach viz.js.
  `profile.py --out` rewrites other formats to ISO.
- Never write data into the page with string-built HTML. Pass rows to `viz.chart`; it escapes everything.
