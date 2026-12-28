# Colour

Read this when changing any colour, making tints, choosing a palette by hand, or fixing a failure from `direction.py check`.

## The tokens

`direction.py tokens` writes these on `:root`. The chart library in `miracle-dataviz` reads the same names, so charts match the page without extra work.

| Token | What it is | Rule it meets |
|---|---|---|
| `--paper` | Page ground | Carries a tint, never pure white or black |
| `--card` | Panels, raised or sunken areas | Close to paper, visibly different |
| `--ink` | Text | 7:1 or more on both grounds |
| `--muted` | Secondary text | 4.5:1 on both grounds |
| `--line` | Hairlines, dividers | Decorative strength. Not for control borders |
| `--accent` | The one loud colour | 3:1 on the grounds, or it is marked as a fill |
| `--on-accent` | Text on the accent | 4.5:1 on `--accent` |
| `--accent-2` | Second colour, sparing | 3:1 on the grounds |
| `--good --warn --bad` | State | 3:1 on the grounds |
| `--s1` to `--s6` | Chart series, in order | 3:1 on both grounds; neighbours separable with red-green colour blindness |

## Using them

- **By area:** about 60 percent `--paper`, 30 percent `--card` and ink (text and rules), 10 percent accent or less, `--accent-2` under 5 percent. Measure roughly on the screenshot. If accent covers a third of the page it is a ground, not an accent, and you want a colour-field palette instead.
- **One job for the accent.** Decide what it marks (the hero, or the action, or the current item) and use it for nothing else. If headings, links, borders and icons are all accent, nothing is.
- **State colours mean state.** Never decorate with `--good` or `--bad`. Always add a word, sign or shape: "OVER", a minus sign, a filled against a hollow dot.
- **Tints come from the tokens:**

```css
.tint      { background: color-mix(in srgb, var(--accent) 14%, var(--paper)); }   /* soft fill, ink reads on it */
.rule-soft { border-color: color-mix(in srgb, var(--ink) 25%, transparent); }
.dim       { color: color-mix(in srgb, var(--muted) 55%, var(--card)); }          /* unlit, disabled: not for text that must be read */
```

`color-mix()` works in Firefox and Safari. Text placed on a tint above 20 percent needs checking: put the tint's computed value in a scratch file as `--card` and run `check`.

- **No new hexes in the page rules.** The lint counts them. Black and white for a mask are fine.
- **Dark grounds:** lift panels by lightness (`--card` is lighter than `--paper`), not by shadow. Text is `--ink`, never pure white.
- **Fill accents:** when `tokens` prints that `--accent` is a fill (a bright yellow on a light ground), put `--ink` on it and use `--accent-2` for coloured text and thin lines.

## The strategies

A world's palette uses one of these. Knowing which tells you how to apply it.

| Strategy | Ground | How to use it |
|---|---|---|
| paper | Light, faintly tinted | Ink does most of the work; accent for one thing |
| stock | Light but clearly coloured (pink, green, salmon, kraft) | The paper colour is the identity. Keep accent use small; let the stock show |
| spot | Near-white with black and one loud ink | Heavy black shapes and one spot colour, as large flat areas |
| duotone | Light, with two strong inks | Both inks used large and flat; the ink colour is the dark of one of them |
| pastel | Soft coloured ground, bright accents | Several flat colours at once, with thick ink outlines to hold them |
| night | Dark, slightly tinted | Light ink, luminous accents, panels one step lighter |
| field | A deep colour as the ground (teal, oxblood, forest) | Cream ink, one warm accent. The colour is the page |
| phosphor | Dark with coloured text | The text itself is the colour. Use state colours sparingly |

Light or dark is chosen for the content and the setting, then alternated: bright rooms, long reading and print worlds are light; monitors, night use and instrument worlds are dark. If the last page was dark, make this one light.

## Checking

```
python scripts/direction.py check <work>/style.css
```

It reads the token values (hex, `rgb()`, `hsl()`, `oklch()`), and prints one line per finding:

```
FAIL  --muted #8a8f98 on --paper #f6f3ea is 2.93:1, needs 4.5:1 (secondary text). Use #666b73 oklch(0.52 0.012 262) (same hue, darker).
FAIL  --s2 #c0392b and --s3 #3f8f4a are 0.041 apart under deutan vision, need 0.075 (neighbouring chart series).
FAIL  Fix by reordering, no colour needs to change: --s1: ..., --s2: ...
NOTE  --accent is a saturated indigo or violet (hue 281) on a neutral ground: the most common machine default. ...
```

Fix every FAIL by pasting the colour it gives. A NOTE is advice. Exit code 1 means failures remain.

What it measures:

- **Contrast** is the WCAG ratio: 4.5:1 for text, 3:1 for marks and large type.
- **Separation** is the distance between two colours in OKLab after simulating protan and deutan vision (the common red-green deficiencies). Neighbours in `--s1..--s6` must be 0.075 apart; tritan is reported as a note.

## Editing colours by hand, in OKLCH

OKLCH has three numbers: L lightness (0 to 1), C chroma (0 to about 0.3), h hue (degrees). Equal L looks equally light across hues, which HSL does not manage. You can write `oklch(0.52 0.14 250)` straight into the token block; both browsers support it and `check` reads it.

| Hue | h | Hue | h |
|---|---|---|---|
| red | 27 | teal | 185 |
| orange | 50 | cyan | 210 |
| amber | 75 | blue | 250 |
| yellow | 100 | indigo | 275 |
| lime | 125 | violet | 300 |
| green | 148 | magenta | 340 |

Working values:

| Role | Light ground | Dark ground |
|---|---|---|
| paper | L .95 to .97, C .01 to .02 (stock: L .88 to .92, C .04 to .06) | L .17 to .21, C .02 to .03 (field: L .30 to .36, C .07 to .09) |
| ink | L .16 to .25, C .01 to .03, hue of the paper | L .92 to .95, C .02 |
| muted | L .44 to .48 | L .74 to .78 |
| accent | L .50 to .58, C .14 to .19 | L .78 to .84, C .12 to .16 |
| series | L .37 to .64, alternating | L .66 to .93, alternating |

- To make a colour pass contrast, change L only. Hue and chroma stay, so the palette keeps its character.
- To make two series colours separable, make one at least 0.12 lighter, or move one across the blue to yellow axis (blue against orange survives red-green deficiency; red against green does not).
- To quiet a palette, lower C by a third on everything. To make it louder, raise C on the accent only.
- A dark yellow is brown. If the world needs yellow on a light ground, use it as a fill with ink on top.

## Borrowing a palette from the subject

When the subject has colours of its own (a team, a flag, a product, a season), take one or two of them as `--accent` and `--accent-2`, keep the rest from the dealt palette, and run `check`. Take the hue; let the check set the lightness. A page about tomatoes may be tomato red. A page about a bank account should not be the bank's blue unless that helps the reader.

## Palettes that are tells

- White ground, grey text, indigo or violet accent.
- Near-black ground, neon cyan and magenta.
- A blue to violet to pink gradient anywhere.
- Six rainbow colours at full chroma for six cards that are not categories.
- Grey text on a coloured ground (use a darker shade of the ground's hue instead: same h, lower L).
