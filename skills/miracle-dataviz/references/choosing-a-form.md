# Choosing a form

A form is right when the thing the reader must compare is the thing the eye compares most easily. People
judge position along a shared axis best, then length, then angle and area, and colour shade worst. So put
the comparison that matters on position or length, and use area and colour only for what may be read roughly.

Work through the three questions, then check the rejected alternatives for your case.

## 1. What is the reader comparing?

| The reader wants to know | That is a question of | Start from |
|---|---|---|
| Is it going up or down? When did it turn? | Change over time | section A |
| Which is biggest? How much bigger? | Size across things | section B |
| How much of the whole is each? | Share | section C |
| What is typical? How wide is the range? Any strays? | Spread | section D |
| Do these two things move together? | Relationship | section E |
| Where does it go? What happens when? | Flow and schedule | section F |
| What is the number right now? | One value | section G |

If the honest answer is "they will look up their own row", it is a table. If it is "one number and whether
that is good", it is a stat tile or a sentence.

## 2. How many things, and how many points?

Count before you choose. The limits below are where a form stops being readable, not style preferences.

| Form | Works for | Breaks at |
|---|---|---|
| Lines on one chart | 1 to 4 series (to 8 with one highlighted) | 9 or more: a tangle |
| Bars | 2 to about 30 bars | 40 or more: a wall |
| Grouped bars | up to 4 series by up to 6 groups | more: use small multiples or a heatmap |
| Stacked bars or areas | up to 5 parts | more: only the bottom part can be read |
| Waffle | 2 to 6 parts | 7 or more, or parts under 1% |
| Treemap | 8 to 60 parts | under 8: use bars |
| Strip | up to about 400 dots per group | more: box or histogram |
| Box | 5 or more values per group | fewer: the dots themselves |
| Scatter | 10 to 2,000 points | fewer: a table; more: bin first |
| Heatmap | up to about 30 by 30 cells | cells under 20px on a phone |
| Colours telling series apart | 6 | 7 or more: fold into Other, facet, or highlight one |

## 3. What is awkward about this data?

| The profile report says | Do this |
|---|---|
| Skewed measure (largest many times the median) | `log: 'y'` on a line or scatter; for bars, top few plus Other; for a histogram, bin the typical range and note what was left out |
| Negative and positive values | Bars with `diverging: true`; never a waffle, treemap or stack |
| Gaps in the dates | A line (it breaks at gaps) or a calendar (it shows them); not an area, not bars squeezed together |
| Many rows per date | Aggregate first with `--resample`; raw events on a time axis are noise |
| Groups with fewer than 5 rows | Strip; a box draws those groups as dots; never a bar of averages without the counts |
| Two measures in different units | Two charts, one above the other, sharing the x axis. Never two y scales |
| More than six categories | `--top N` folds the tail into Other; or `facet`; or `highlight` one and mute the rest |
| Values that are rates, averages, temperatures | Never stack, never sum, never a part-of-whole form |

## A. Change over time

- **One series** → `line`. With 14 periods or fewer and values worth reading exactly → `bar`.
- **Amount matters, not just direction** (savings, stock, distance) → `area`.
- **A level that holds and then jumps** (price, battery, headcount) → `step`.
- **A few series** → `line` with `series`; set `highlight` to the one the title is about.
- **Many series** → `facet` (one small panel each, shared scale) when each shape matters; `heatmap` (series
  by period) when the pattern across all of them matters.
- **Daily values over months** → `calendar` shows weekday rhythm and missing days.
- **Only two moments** → `slope`.

Rejected:

- *Stacked area for independent series.* The upper bands ride on the lower ones, so their own shape cannot
  be read. Stack only parts of one total, and only when the total is the point.
- *Bars for a long daily series.* Two hundred thin bars read as a texture. Use a line, or resample to weeks.
- *A second y axis to fit another measure in.* The crossing point is an accident of the two scales and
  readers take it as meaning. Two charts.
- *Smoothing to make a line pretty.* `curve: 'smooth'` is fine for regular, dense series; on sparse data it
  invents values between the points. Keep `linear` when points are few or uneven.

## B. Size across things

- **Named things, one number each** → `bar`, sorted by value (`sort: 'desc'`), unless the order itself
  means something (months, age bands, grades), then keep that order.
- **Long names** → horizontal bars. viz.js switches by itself when names would not fit.
- **Two numbers per thing on one scale** (last year and this year) → `dumbbell`, sorted by the gap.
- **Two numbers per thing, a before and an after, where crossing matters** → `slope`.
- **Value against a target** → `bullet`.
- **Things in two groupings at once** (person by chore) → grouped `bar` when small; `heatmap` when not.

Rejected:

- *Bars not starting at zero.* The length is the value. A bar from 80 to 100 looks five times a bar from 80
  to 84. If differences are small and matter, use a dumbbell or dots, which encode position, not length.
- *Alphabetical order.* It makes the reader sort in their head. Sort by value.
- *A colour per bar.* Colour then says nothing. One colour, and `highlight` for the bar that matters.
- *Radar.* Area and shape change with the order of the axes. Use bars or a heatmap.

## C. Share of a whole

First check that there is a whole: the parts must add to something real and none may be negative.

- **2 to 6 parts** → `waffle`. Each square is one percent, so shares can be counted.
- **One share against the rest** → a sentence ("34% of the plate"), a `stat`, or a `waffle` with `total`.
- **Shares compared across several wholes** → `bar` with `stack: 'percent'`, horizontal.
- **Many parts** → `treemap` (add `series` to group them), or sorted bars if exact size matters.
- **Shares changing over time** → `area` with `stack: 'percent'` for up to 5 parts.

Rejected:

- *Pie and donut.* Angles are judged poorly, labels fight for room, and past four slices nobody can rank
  them. viz.js has no pie on purpose. A waffle or sorted bars say the same thing more exactly.
- *Treemap for a handful of parts.* Areas are compared roughly. With few parts, bars are exact.
- *Part-of-whole for things that do not add up.* Average scores, temperatures, rates.

## D. Spread

- **One measure, many rows** → `histogram`. Say where most values fall in the title.
- **Few enough rows to see each** (about 400 per group) → `strip`. Every row is a dot; nothing hides.
- **Comparing the spread of several groups** → `box`, or `strip` with a row per group.
- **Spread over time** → `strip` or `box` with the period as the group.

Rejected:

- *A bar of averages.* It hides whether the groups overlap entirely and how many rows stand behind each
  bar. If you must, state the counts and prefer the median.
- *A box plot for a tiny group.* Quartiles of three numbers are noise. viz.js draws those groups as dots.
- *A histogram with very few bins or very many.* Let the library choose unless the data has natural steps.

## E. Relationship

- **Two measures per row** → `scatter`. Add `trend: true` only when the link is roughly a straight line.
- **A third measure** → `bubble` (`size`). Size is read roughly: use it for "big or small", not exact values.
- **Groups within the cloud** → `series`, up to about four colours.
- **A few named points matter** → `label` and `highlight` them.
- **Both axes span powers of ten** → `log: 'xy'`.

Rejected:

- *Two lines over time to argue that A drives B.* Two rising lines always look related. A scatter of A
  against B shows whether they are.
- *A trend line on a shapeless cloud.* It asserts a link the data does not show. Leave it off and say
  "no clear link".

## F. Flow and schedule

- **A total splitting into parts, perhaps over several stages** → `sankey`.
- **Only the largest links matter** → sorted `bar` of the links: easier to read exactly.
- **Tasks with a start and an end** → `timeline`. Milestones have no end. Mark today with `refs`.
- **Steps in a process with counts falling at each step** → horizontal `bar` in step order, labelled with
  the share that remains.

Rejected:

- *Sankey with many small links.* Ribbons under a few pixels cannot be followed. Fold small targets into
  Other first.
- *A flow chart of boxes and arrows for numbers.* It shows structure, not amounts.

## G. One value

- **The number and its movement** → `stat` (value, label, change, sparkline).
- **A number against a goal** → `bullet` or a sentence.
- **A handful of headline numbers** → three or four `stat` tiles in a row, most important first.

Rejected:

- *Gauge or dial.* A semicircle spends a large area on one number and makes the reader judge an angle.
  A stat tile with a bullet says more in less space.
- *A chart with one bar.* That is a number. Write it.

## When two forms both seem right

Draw the one that makes the title's claim visible without reading the title. Cover the title and ask what
the picture alone says. If the answer is not the title, try the other form, or change what is highlighted.
