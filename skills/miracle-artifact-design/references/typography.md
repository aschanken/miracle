# Typography

Read this when setting headings, tables, numerals or a drop cap, or when the type looks weak.

## Getting the faces

```
python scripts/fonts.py pairings                       # 42 curated head + body + mono sets, with what each is for
python scripts/fonts.py list --role display            # single families
python scripts/fonts.py get --pairing young-karla --out <work>/fonts.css
python scripts/fonts.py get fraunces:var figtree:400,600 --out <work>/fonts.css
```

- The page cannot fetch fonts. `fonts.py` embeds them as `data:` URIs in `fonts.css`. Link it before `style.css`.
- Budget: under 200 KB of font in the page. A pairing is usually 60 to 150 KB. Each static weight is 10 to 25 KB; a variable file is 25 to 60 KB and holds every weight.
- Ask for only the weights you use: body 400 and one bold (600 or 700), the head in one weight, italics only if the text has italics.
- Offline, `fonts.py` writes a file with no faces and the page falls back to the system stack that follows the family name in `--head`, `--body`, `--mono`. The page must still look right that way: check it once with `fonts.css` empty if you can.
- A face not on the curated list: `fonts.py get <fontsource-id>:400,700` works for any family on Fontsource. Do not use the ones the list calls overused.

## Choosing a pairing

- Take the pairing the direction names. It was chosen for that world.
- Contrast between head and body is the point. Good pairs differ in one big way: serif against sans, wide against condensed, heavy against light, old against modern. Two similar sans faces together look like a mistake.
- One family in two roles is fine when it has range (B612, IBM Plex, Overpass).
- Display faces (Limelight, Ultra, Poiret One, pixel faces) are for headings of 32px and up only. Never for body, labels or buttons.
- Handwriting (`--hand`) is a second voice for notes of a few words. Size it 1.2 times the body, since hand faces run small. At most two uses per page.
- A mono face in body text is fine for a tape or a terminal, where lines are short (under 44 characters).

## Scale

The token block gives seven sizes. Use them and no others.

| Token | Use |
|---|---|
| `--t-small` 13px | Labels, captions, table notes |
| `--t-body` 17px | Text |
| `--t-lead` | Lead paragraph, the sentence under the hero |
| `--t-h3` | Sub-heads, card titles |
| `--t-h2` | Section heads |
| `--t-h1` | Page title when the title is not the hero |
| `--t-hero` | The hero only |

- The hero may go beyond `--t-hero` when it is one short word or number: `font-size: clamp(4rem, 21vw, 10.5rem)`. A fluid size always has a `clamp()` with a floor and a ceiling.
- Check the jump: hero at least 4 times body on a desk, 2.5 times on a phone. Section heads at least 1.5 times body.
- Fewer levels read better. Hero, section head, body and label are enough for most pages.

## Setting display type

```css
.hero {
  font-family: var(--head);
  font-size: var(--t-hero);
  font-weight: var(--head-weight);
  line-height: 0.9;              /* 0.82 to 1.0 for one or two lines of large type */
  letter-spacing: -0.03em;       /* tighter as it gets larger; 0 for display faces that are already tight */
  text-wrap: balance;
  margin-left: -0.04em;          /* large letters carry side bearing: pull them back to the text edge */
}
```

- Break headline lines yourself with `<br>` when the break matters, and check the phone.
- Capitals need air: `letter-spacing: 0.06em` to `0.14em`, more as they get smaller.
- Very thin faces (Poiret One, Josefin 300) need 48px or more and strong contrast.
- A headline may run off the right edge on purpose (record sleeve, poster): put `overflow: hidden` on its container so the page does not get wider.

## Labels

One label style for the whole page:

```css
.label { font-size: 0.75rem; letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted); white-space: nowrap; }
```

`white-space: nowrap` matters: a tracked capital label that wraps mid-word ("PER MONT / H") is the most common small breakage. If a label is too long to fit, shorten the words.

## Numbers

- Columns and counters: `font-variant-numeric: tabular-nums lining-nums` (class `.num`). Right-align the column, same number of decimals in every row.
- Big figures: set them in `--head` with `.num`, not in `--mono`. In a mono face the decimal point takes a whole character cell, so "3.1" at 80px shows a gap ("3. 1").
- Units are smaller and lighter than the number: `<b>3.1<small>kW</small></b>` with the small at 30 to 40 percent of the size, in `--muted`.
- Write numbers the way the reader says them: £1,240 not 1240.00 GBP; 3 h 20 min not 200 minutes.
- Old-style figures (`font-variant-numeric: oldstyle-nums`) suit running text in almanac and book worlds, where the face has them.

## Text

- `max-width: 64ch` on paragraphs; 45 to 75 characters is the range. In narrow columns never fewer than 20 characters per line: if a column is narrower, stack instead.
- Left-aligned, ragged right. No justified text.
- `hyphens: auto` with `lang="en"` on `<html>` for narrow columns.
- Paragraph spacing 0.8em, or first-line indent 1.2em with no spacing (book worlds). Not both.
- Emphasis: italic or weight, one at a time. No underlines except links.
- Use real punctuation: curly quotes, a true multiplication sign in "3 × 4", non-breaking space between a number and its unit (`&nbsp;`).

## Recipes

Drop cap that works in Firefox and Safari (`initial-letter` does not):

```css
.lead::first-letter {
  float: left;
  font-family: var(--head);
  font-size: 3.6em;        /* about three lines */
  line-height: 0.8;
  padding: 0.06em 0.08em 0 0;
  color: var(--accent);
}
```

Stacked headline, every line the same width (playbill, poster). Wrap each line in a span and size them by hand so the widths match; check at 390 and 1280:

```css
.stack { display: grid; justify-items: start; line-height: 0.9; text-transform: uppercase; }
.stack span:nth-child(1) { font-size: 13.2vw; }          /* short word, large */
.stack span:nth-child(2) { font-size: 5.1vw; letter-spacing: 0.12em; font-family: var(--body); font-weight: 700; }
.stack span:nth-child(3) { font-size: 9.4vw; }
@media (min-width: 900px) { .stack { font-size: 0; } .stack span:nth-child(1) { font-size: 7.4rem; } /* fixed sizes on a desk */ }
```

Outlined numerals behind a row (matchday, poster). `-webkit-text-stroke` works in Firefox and Safari:

```css
.rank { font-family: var(--head); font-size: 6rem; line-height: 0.8; color: transparent; -webkit-text-stroke: 2px var(--line); }
```

Hanging step numeral:

```css
.step { display: grid; grid-template-columns: 56px 1fr; column-gap: 12px; }
.step > .n { font-family: var(--head); font-size: 4.6rem; line-height: 0.8; color: var(--accent); }
```

Small caps where the face has none (most web faces): use the label style above instead of `font-variant: small-caps`, which fakes them by shrinking capitals.

Field pair (ticket, datasheet title block):

```css
.field { display: grid; gap: 2px; }
.field .label { /* as above */ }
.field b { font-family: var(--mono); font-weight: 400; font-size: 1.0625rem; }
```

## Weak type: the usual causes

| Symptom | Cause | Fix |
|---|---|---|
| Looks like a default page | System font, or an overused face | A real pairing from `fonts.py` |
| Flat, no entry point | Largest text under 2.5 times body | Make the hero 4 times body or more |
| Busy | More than 5 sizes or 3 weights | Collapse to the scale tokens |
| Headline looks loose | Default tracking at large size | `letter-spacing: -0.02em` or tighter |
| Grey and tiring | Body in `--muted`, or under 16px | Body in `--ink` at 17px |
| Numbers jiggle when they update | Proportional figures | `.num` |
| Fonts did not load | `fonts.css` linked after `style.css`, or the name in `--head` differs from the `@font-face` family | Link order; copy the name `fonts.py` printed |
