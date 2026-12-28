# Kinds of page

Read this once you know which kind you are making. Each entry gives the question the page answers, what the first screen holds, the usual failure, and a check.

## report

- **Answers:** what happened, and what does it mean.
- **First screen:** the finding as a sentence with its number in it, set large. Then the one chart that shows it. Not a title and a date.
- **Body:** three to five sections, each headed by a statement ("Heating is 61% of the bill"), not a topic ("Heating").
- **Fails when:** it opens with a row of equal stat tiles; every chart has the same weight; the conclusion is at the bottom.
- **Layouts:** margin (notes beside the text), columns, rail.
- **Check:** read only the headings. Do they tell the story?

## dashboard

- **Answers:** is everything fine, and if not, what needs me.
- **First screen:** all of it. A dashboard that scrolls on a desk is a report. Rank the readings: one large, two or three medium, the rest small.
- **States:** every reading shows normal or not by a word or shape as well as colour. Stale data says how old it is.
- **Fails when:** twelve equal tiles; a chart for a number that needs no chart; colour that means nothing.
- **Layouts:** console, board, rail.
- **Check:** from two metres away, can you tell whether to walk over?

## tool or calculator

- **Answers:** what do I get if I put this in.
- **First screen:** the result and the inputs together. The result is the largest thing. It changes as the inputs change, with no submit button.
- **Inputs:** real controls with visible labels and units; sliders for ranges where a rough value is fine, number fields where exact; sensible starting values so the result is never empty.
- **Phone:** the result stays in view while the inputs are used (a sticky bar at the bottom, 56px high).
- **Fails when:** the result is below the fold; inputs look like a web form bolted on; nothing explains the answer.
- **Layouts:** stage, stub, tape, rail.
- **Check:** change one input. Did you see the result move without scrolling?

## explainer

- **Answers:** how does this work, or why is this so.
- **First screen:** the question and the first drawing.
- **Body:** one idea per screen, each with its own figure. A reader should get it from the figures and their captions alone.
- **Fails when:** it is an essay with a decorative header; figures repeat the text and add nothing.
- **Layouts:** steps, plate, margin.
- **Check:** cover the paragraphs. Do the figures and captions still explain it?

## guide or itinerary

- **Answers:** what do I do next, where, when.
- **First screen:** the next action and the two or three facts needed on the spot (time, place, booking code).
- **Body:** items in order, with time, place and amount in the same position on every item, so the eye can run down one column.
- **Phone first:** it is read standing up, one-handed, in sunlight. Larger text (17 to 18px), strong contrast, big tap targets, nothing that needs hover.
- **Fails when:** times are buried in sentences; the layout needs a desk; no sign of where "now" is.
- **Layouts:** strip, steps, stub.
- **Check:** find the time of the third item in two seconds on the phone shot.

## comparison

- **Answers:** which one.
- **First screen:** the verdict in one line, then the two or three differences that decided it.
- **Body:** the same rows in the same order for each option. Mark the better value in each row (weight or a small mark, not colour alone). Drop rows where the options do not differ, or put them last under "the same".
- **Fails when:** three equal cards with bullet lists; no verdict; twenty rows of equal weight.
- **Layouts:** faceoff, board, ledger.
- **Check:** can someone say which wins and why after ten seconds?

## family or fun page

- **Answers:** nothing urgent. It is for pleasure and for using together.
- **First screen:** something to touch that reacts.
- **Body:** fewer words, larger type (18px or more), names and faces, bright flat colour. One playful motion.
- **Fails when:** it is a dashboard with a cartoon font; motion that never stops; text that children cannot read.
- **Layouts:** mosaic, stage, poster.
- **Check:** would a ten-year-old know what to press?

## one big answer

- **Answers:** one question with one number, word or date.
- **First screen:** the answer at 60 percent of the screen. Under it, at most three facts that support it and when it was last true.
- **Fails when:** the answer shares the screen with navigation, a chart and four tiles.
- **Layouts:** poster, stage, tape.
- **Check:** it reads from across the room.

## Mixed pages

Pick the kind of the first screen. A report with one calculator in it is a report: the calculator is a figure. A dashboard with a long explanation is two pages.

## Charts on any kind

Draw charts with `miracle-dataviz`. This skill decides where a chart sits, how large it is and what its title says. The chart inherits the tokens, so it will match. Give every chart a title that states the point, and never more than one chart of equal size per screen.
