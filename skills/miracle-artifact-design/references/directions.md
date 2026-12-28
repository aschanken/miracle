# Directions

Read this when none of the dealt worlds fits, when you want to invent a world from the subject, or when you need to fit a signature device to the content.

## What a direction is

A direction is a real genre of made thing: a printed form, a sign, an instrument, a package. Real genres work because people already know how to read them. A timetable tells you where the time is before you read a word. That is why a direction beats a mood ("clean", "modern", "playful"): a mood gives you nothing to build, a genre gives you parts.

A direction has seven parts, and they must agree:

1. **World:** the genre, named in three words (till receipt, atlas plate).
2. **Type:** the faces that genre is set in.
3. **Colour:** its paper or ground, its ink, the one or two colours it prints in.
4. **Layout:** how that genre arranges information.
5. **Texture:** what its surface is like.
6. **Motion:** how that kind of thing moves, if it moves at all.
7. **Signature:** the one device that makes it that thing and no other.

`direction.py worlds` lists 31 worlds. `direction.py show <id>` prints all seven parts of one.

## Choosing among dealt directions

Work down this list and stop at the first that decides it.

1. **The subject already lives there.** Money is kept in ledgers and comes on receipts. Trips come with tickets and postcards. Take that world.
2. **The reader's task matches the genre's task.** A departure board is for "what is next and when". A datasheet is for "which one and why". If the task matches, the layout will come free.
3. **The mood is right for the reader.** A child's chore chart is not a datasheet, even though it is a table.
4. **It is unlike the last page.** If the last page was dark, take a light palette, and the reverse: change `p1` to `p2` or `p3` in the code. If it used a serif, lead with a sans.

Reject a direction when its world fights the content: a playbill for a 40-row table, a museum label for a live dashboard.

## The signature, fitted to the content

The dealt signature is a device from the world. Your job is to say what from THIS subject fills it. Write the sentence:

> This page is a ___ where ___ from the subject becomes ___.

| Subject | Sentence |
|---|---|
| Can we afford the kitchen | A till receipt where each cost is an item line and the monthly payment is the double-height total |
| House power, live | An instrument panel where each appliance is an annunciator tile that lights when it needs attention |
| Weekend in Lisbon | A posted card, then each day is a dashed route with the next stop marked by a tram |
| The year's harvest | An almanac where twelve month cells show what was picked when |
| Which laptop | A datasheet where the options are columns and the chosen one carries a corner mark |

Tests for a good signature:

- It holds the hero. If the signature is decoration beside the content, move the content into it.
- It uses a real quantity, list or shape from the data. Twelve cells because there are twelve months, not because twelve looks good.
- A person could describe it in one phrase: "the one that looks like a receipt".
- It appears once. A second signature halves the first.

## Inventing a world

When the subject has its own world that is not in the list, build the direction yourself. Answer these in your notes, with specifics:

1. **What printed or physical thing do people in this subject's world handle?** (A knitting pattern, a seed catalogue, a school report, a bus ticket, a vinyl sleeve, a pharmacy label, a tide table, a scorecard, a boarding pass, a shipping label, a wine label, a library card.)
2. **What is it set in?** Run `fonts.py list` and pick by the "for" text. One display face, one text face, one mono.
3. **What is it printed on, and in how many colours?** Name the paper and at most two inks.
4. **How does it arrange information?** Pick the nearest of the fifteen layouts in `layout.md`.
5. **What one detail would make someone say "that is a ___"?** That is the signature.
6. **What does it leave plain?** Real printed things are mostly plain. Write the "keep plain" line.

Then borrow tokens from the nearest dealt world and edit them: run `direction.py tokens` on its code, change the hues in the token block, and run `direction.py check`. Record your own theme name in `artifact.json` (two words at most), so the next page can avoid it.

Worlds that are worn out, to avoid unless the subject truly is one: neon cyberpunk, glass dashboards, "hacker terminal" for anything technical, vaporwave, generic "luxury" black and gold.

## Staying coherent

- Parts come from one world. The code lets you swap one part (a palette, a layout). Swapping three makes soup.
- Texture belongs to a material. Grain is paper. Scanlines are a screen. Do not put paper grain on an instrument panel.
- Motion belongs to a mechanism. Print does not move: a printed world takes `still` or one `settle`. Boards flap, instruments tick, toys bounce.
- Radius belongs to an object. Paper has square corners. Enamel signs and toys are rounded. Use the world's `--radius` for everything.
- Era agrees. A 1930s poster face does not sit with a pixel border.

## The hub's own sixteen looks

The hub's composed pages use sixteen looks (swiss, risograph, terminal, field-guide, blueprint, magazine, arcade, bauhaus, notebook, transit, pastel-ui, newsprint, topographic, brutalist, cinema, sticker). They are built from system fonts and a few lines of CSS, so a hand-built page that copies one looks like a composed page. Each world here says which of those it sits near (`direction.py worlds`), and `--avoid` understands both sets of names. If a recent theme is `terminal`, the cockpit and pixel worlds are dealt less.
