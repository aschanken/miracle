---
name: miracle-artifact-design
description: Design an artifact page for its content, never a default
version: 1.0.0
author: Miracle
license: MIT
metadata:
  hermes:
    tags: [design, artifacts, typography, colour, layout, css, miracle]
    related_skills: [miracle-artifacts, miracle-dataviz]
---

# Miracle artifact design

Make a page that was plainly designed for what it shows, that nobody would mistake for a template, and that does not look like the last page. The readers are the hub's owner and the people they share it with, on Firefox at a desk and Safari on an iPhone. The owner's words: "interesting, intuitively crafted for whatever it has to display, cool and fun". Legibility comes first. Never Miracle's own look (gothic, monastic, sigils, bone on black with red, Cormorant, blackletter) unless they ask.

This skill owns how the page looks. `miracle-artifacts` owns the working folder, bundling, checking and publishing. `miracle-dataviz` owns charts; it reads the colour tokens this skill writes.

## When to Use

- Before writing any HTML or CSS for an artifact page. Do steps 1 to 3 first; they take two tool calls.
- When a page works but looks generic, and you are asked to make it better.
- Not for pages laid out by the hub's `compose` kit (those pick a look by themselves).

## The method

### 1. Read the content, then say what the page is for

Write three lines in your notes before any design:

- **Reader does:** what the person must do or decide after ten seconds (pay, pick, pack, know the score).
- **Hero:** the single number, name, figure or control that answers that. There is exactly one.
- **Kind:** report, dashboard, tool, explainer, guide, comparison, fun or answer.

If you cannot name the hero, you do not understand the content yet. Go back to the data.

### 2. Deal directions, then choose

Read the `theme` of the last four artifacts (from `miracle-artifacts`' list command) and pass them to `--avoid`.

```
python ${HERMES_SKILL_DIR}/scripts/direction.py deal --subject "<what the page is about>" --kind <kind> --avoid <theme,theme,theme,theme>
```

It deals three directions that differ in ground, type and layout. Each is a real printed or physical genre (an almanac, a till receipt, a departure board) with parts that belong together: typefaces, a palette, a layout, a texture, a motion and a signature device. Choose the one whose world the subject already lives in. If none fits, run it again with `--seed 2`, or see `direction.py worlds`. You may swap one part of a code by hand; do not mix parts from three worlds. If the last page was dark, take a light palette, and the reverse: change `p1` in the code to `p2` or `p3` (`direction.py show <world>` lists them).

A direction is a tool for the content, never a costume. Ask: would a person who makes these for a living (a timetable setter, a recipe-card writer) recognise it? If the subject has its own world that the tool does not hold, invent the direction with `references/directions.md`.

### 3. Write the one-sentence idea and the signature

Before building, write: "This page is a ___ where ___ from the subject becomes ___." For example: "This page is a till receipt where each monthly cost is an item line and the money left over is the total." The idea must use something from the subject (a real quantity, list or shape), or it is decoration.

Then the rule of one:

- **One signature element**, built with care, where the hero lives. It is the thing a person would describe to someone else.
- **Everything else plain.** The direction's "Keep plain" line says what to leave alone. Follow it literally.

### 4. Write tokens and fetch type

```
python ${HERMES_SKILL_DIR}/scripts/direction.py tokens --code <code> --out <work>/style.css
python ${HERMES_SKILL_DIR}/scripts/fonts.py get --pairing <pairing id> --out <work>/fonts.css
```

The first writes the `:root` block (colours already checked, font stacks, type scale). The second embeds real typefaces as `data:` URIs, about 60 to 150 KB; offline it falls back to system stacks by itself. Link `fonts.css` before `style.css`. Then paste `${HERMES_SKILL_DIR}/assets/base.css` under the token block: it is a reset and a legibility floor with no look of its own. Record the theme in `artifact.json`.

### 5. Build, in this order

1. Semantic HTML with the real content, no styling. Check the reading order makes sense.
2. Layout at 390px wide first, then the desk layout in `@media (min-width: 760px)`.
3. Type: sizes from the scale tokens only.
4. The signature element.
5. Texture and motion last, and only what the direction names.

## Rules with numbers

**Type** (depth: `references/typography.md`)

- Body 17px (`--t-body`), never under 16px. Line height 1.5 to 1.6 for text, 1.0 to 1.15 for display sizes.
- Line length 45 to 75 characters: `max-width: 64ch` on paragraphs. On a phone, 16 to 20px side padding.
- Two families, plus a mono for figures. A third voice (`--hand`) at most twice per page.
- Scale contrast: the hero is at least 4 times the body size on a desk (68px or more), 2.5 times on a phone. If the largest text is under 2.5 times the body, the page has no hierarchy.
- At most 5 font sizes and 3 weights on a page. Use the `--t-*` tokens.
- Display type over 40px: letter-spacing -0.01 to -0.04em. Capitals under 14px: letter-spacing 0.06 to 0.14em. Never track lowercase body text.
- Numbers in tables and counters: `font-variant-numeric: tabular-nums` (class `.num` in base.css). Right-align columns of numbers.
- Labels are 11 to 13px capitals in `--muted` with `white-space: nowrap`, or small plain text. Pick one style and use it everywhere.
- Big figures go in `--head` with `.num`, not in `--mono`: a mono decimal point leaves a gap ("3. 1").

**Colour** (depth: `references/colour.md`)

- Use only the tokens. A tint is `color-mix(in srgb, var(--accent) 14%, var(--paper))`, not a new hex.
- 60/30/10 by area: about 60 percent `--paper`, 30 percent `--card` and `--ink` (text, rules), 10 percent or less accent. `--accent-2` under 5 percent.
- `--accent` marks one kind of thing (the hero, or the action, or the current item). Not headings and links and borders at once.
- `--good`, `--warn`, `--bad` mean state only, and always come with a word or a shape, never colour alone.
- After any change to a colour: `python ${HERMES_SKILL_DIR}/scripts/direction.py check <work>/style.css`. Fix every FAIL with the colour it suggests.

**Layout** (depth: `references/layout.md`)

- Spacing is multiples of 8px (`--u` is 0.5rem): 8, 16, 24, 40, 64, 96. Space between sections is at least 3 times the space within one.
- Align to few edges. On a desk, every block starts on one of at most 4 vertical lines.
- Unequal on purpose: columns 2:1 or 3:1, not 1:1:1. Three equal cards in a row is a tell.
- Rules and space group things. A box needs a reason: it is a physical object in the direction's world (a ticket, a card, a sign), or it is a control.
- One radius for the whole page (`--radius`). One border weight for hairlines, one for heavy rules.
- The page may be at most 1.4 times the window wide or the hub rejects it. Wide tables go in a `.scroll-x` wrapper. Grid children get `min-width: 0`.
- Decoration (a stamp, a postmark, a shape) never overlaps text. Check both widths.

**Detail and texture** (depth: `references/texture.md`)

- One texture, on one layer, at low strength (grain at 6 to 10 percent). If you notice the texture before the content, halve it. A full-page layer is `position: absolute` on `body::before`, never `fixed`.
- Graphics are inline SVG in the page's own line weight and colours. No emoji as icons. No stock icon set unless the world is signage.
- Every flourish comes from the direction's world. If you cannot say what it is in that world, delete it.

**Motion** (depth: `references/motion.md`)

- One motion idea per page, named by the direction. Entrances run once, 200 to 500ms, ease-out. Feedback under 150ms.
- Animate `transform` and `opacity` only. Never `transition: all`.
- The page is complete and readable with motion off. base.css ends with the reduced-motion block; keep it last.

**Phone and desk**

- Design the 390px layout as its own thing: a stacked, one-thumb page. Not the desk layout squeezed.
- Tap targets 44px or more. Form fields 16px or more (smaller makes iPhone Safari zoom). Use `100dvh` after a `100vh` fallback.
- Hover is a bonus, never the only way to see something. Wrap hover effects in `@media (hover: hover)`.
- Sliders, buttons and fields are drawn in the world's shapes (recipes in `references/motion.md`). A default grey slider on a designed page is a tell.
- Firefox and Safari are the viewers. Before using a CSS feature newer than 2023, check `references/motion.md` (compatibility table) or run the lint in step 6.

## The tells of a default page, and what to do instead

| Tell | Instead |
|---|---|
| Inter, Roboto, Poppins, Space Grotesk, or bare system-ui | A pairing from `fonts.py pairings` that belongs to the subject's world |
| Purple or indigo accent; blue to violet to pink gradient | A hue from the subject's world, flat. Gradients only between two lightnesses of one hue |
| Gradient-filled headline text | One flat colour; make it interesting with size, weight and the face |
| Pure white page, pure black dark mode | `--paper` and `--card`, which carry a tint of the palette |
| A centred hero with a pill button, then three equal icon cards | The hero is the content itself (the number, the table, the tool), placed off-centre on a real grid |
| Every block in a rounded card with a soft shadow | Hairlines and space. Boxes only for objects and controls. No shadow, or one hard offset shadow |
| Emoji before every heading | No icon, or a small SVG drawn for this page |
| A row of four equal stat tiles | One figure large; the others in a line of text or a small table beside it |
| Coloured left border on a callout box | Mark it as the world would: a stamp, a margin note, a rule above and below |
| Everything centred | Left-align. Centre one thing at most |
| Uppercase tracked label above every heading | Labels only where a value needs a name |
| Fade-up animation on every block while scrolling | One entrance on load, or none |
| Glass blur panels, glow, neon on near-black | Flat grounds from the palette; depth by overlap and scale |
| Same size, same weight headings down the page | Three clear levels: hero, section, label |
| Default form controls on a designed page | Style the track, thumb, button and field with the tokens |
| Filler words: "Welcome", "Overview", "Key insights", "At a glance" | Headings that state the finding: "Heating is 61% of the bill" |
| The hub's own looks reused by name | The sixteen looks in the hub are a floor. Deal a world and build it properly |

## What each kind of page needs

| Kind | The hero is | Layouts that suit | Watch for |
|---|---|---|---|
| report | The finding, as a sentence with its number | margin, columns, rail | Lead with the conclusion. Charts get a title that states the point |
| dashboard | The one reading that says "fine" or "act" | console, board, rail | It must fit one desk screen. Rank the readings; do not give them equal tiles |
| tool | The result, large, beside its inputs | stage, stub, tape | Result updates as you type. Inputs are real controls with labels. On a phone the result stays visible (sticky) |
| explainer | The figure or the sequence | steps, plate, margin | One idea per screen. Drawings over paragraphs |
| guide | The next thing to do | strip, steps, stub | Times, places and amounts in a fixed position on every item. It will be read on a phone, standing up |
| comparison | The verdict, then the difference | faceoff, board, ledger | Same rows in the same order for each option. Mark the winner per row and overall |
| fun | The thing you touch | mosaic, stage, poster | Bigger type, fewer words, something that reacts. Still legible |
| answer | One number or word | poster, stage, tape | 60 percent of the first screen is the answer. Three supporting facts at most |

More on each, with the questions to ask of the content: `references/page-kinds.md`.

## 6. Craft review before publishing

Run the two checks, then look.

```
python ${HERMES_SKILL_DIR}/scripts/direction.py check <work>/style.css
python ${HERMES_SKILL_DIR}/scripts/direction.py lint <work>/index.html <work>/style.css
```

Then take screenshots at 1280 and 390 wide with `miracle-artifacts`' check command and look at them with `vision_analyze`. Ask it these questions and answer each with yes or no. Any "no" is fixed before publishing.

1. **Squint:** with the image blurred or small, is the hero still the first thing seen?
2. **Ten seconds:** can a stranger say what to do or what the answer is?
3. **One signature:** is there exactly one thing worth describing, and is the rest quiet?
4. **World:** does every part (type, colour, rules, corners, texture) come from the chosen world? Name any part that does not.
5. **Edges:** do the left edges of blocks line up on few lines? Is any text touching a border or the screen edge (less than 16px)?
6. **Type:** is all text 16px or more on the phone shot, except labels? Any line longer than 75 characters or shorter than 20?
7. **Overflow:** is anything cut off, overlapping, or scrolling sideways on the phone?
8. **Tells:** go down the table above. Is any tell present?
9. **Last page:** put it beside the previous artifact. Do ground, typeface and layout all differ?

If a model without vision is doing the review, check 5 to 8 from the source and the lint, and say in the handoff that it was not looked at.

## References

- `references/directions.md`: read when no dealt world fits, or to invent a world from the subject. Also how to adapt a signature device to the content.
- `references/typography.md`: read when setting headings, tables, drop caps or numerals, or when type looks weak.
- `references/colour.md`: read when changing any colour, making tints, or fixing a check failure.
- `references/layout.md`: read when building the layout named in the direction. One recipe per layout, phone and desk.
- `references/texture.md`: read when adding the texture or drawing anything in CSS or SVG. Tested recipes.
- `references/motion.md`: read when adding motion or interaction, and for the Firefox and Safari compatibility table.
- `references/page-kinds.md`: read once you know the kind of page, for what it needs and how it fails.

## Tools

- `scripts/direction.py deal | tokens | check | lint | worlds | show <world> | selftest`
- `scripts/fonts.py list | pairings | get | verify`
- `assets/base.css`: reset and legibility floor, to paste under the token block.
