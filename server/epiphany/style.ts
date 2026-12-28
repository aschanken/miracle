// How artifacts made by Miracle's agents should look. The owner (2026-12-16): the default artifact style should be
// "interesting, intuitively crafted for whatever it has to display, cool and fun; not linked to the gothic
// aesthetic we have in miracle itself". Legibility first, and a different look from one page to the next.
// Miracle's own chrome (Cormorant, bone on ink, red, sigils) belongs to the app, never to what it makes.

/** Directions an agent can start from. Each names a look concrete enough to build without outside fonts. */
export const LOOKS: readonly { name: string; brief: string }[] = [
  { name: 'swiss', brief: 'Swiss poster: white, one loud accent (signal red or cobalt), big tight Helvetica-style headings, a strict grid, numbers set huge' },
  { name: 'risograph', brief: 'Risograph print: warm paper, two overlapping inks (fluorescent pink and teal, or yellow and blue), slight misregistration offsets, chunky shapes' },
  { name: 'terminal', brief: 'Phosphor terminal: near-black, green or amber monospace, box-drawing borders, blinking cursor, data in aligned columns' },
  { name: 'field-guide', brief: 'Field guide: cream stock, olive and rust, serif body, labelled specimen cards, hand-ruled dividers, small caps captions' },
  { name: 'blueprint', brief: 'Blueprint: deep blue ground, white and cyan linework, a fine grid, dimension lines and callouts, technical monospace labels' },
  { name: 'magazine', brief: 'Magazine spread: high-contrast Didone headline, generous margins, pull quotes, a drop cap, one photographic-feeling colour block' },
  { name: 'arcade', brief: 'Arcade: dark with neon magenta, cyan and yellow, chunky rounded panels, score-style numerals, playful hover bounces' },
  { name: 'bauhaus', brief: 'Bauhaus: primary red, yellow and blue circles, squares and triangles as structure, geometric sans, off-white ground' },
  { name: 'notebook', brief: 'Notebook: lined or dotted paper, a handwriting-feel accent face for notes, highlighter marks, sticky-note callouts' },
  { name: 'transit', brief: 'Transit signage: coloured line bars and station dots, bold rounded sans, pictogram-like icons, crisp wayfinding hierarchy' },
  { name: 'pastel-ui', brief: 'Soft product UI: pastel gradients, frosted cards, large rounded corners, friendly rounded sans, gentle shadows' },
  { name: 'newsprint', brief: 'Newsprint: greyed paper, multi-column body, condensed headline face, hairline rules, a dateline and section flags' },
  { name: 'topographic', brief: 'Topographic: contour-line backgrounds in SVG, earth and moss tones, elevation-style data bands, map-legend keys' },
  { name: 'brutalist', brief: 'Web brutalist: raw black borders, system monospace and one big sans, flat bright fills, visible structure, no shadows' },
  { name: 'cinema', brief: 'Cinema title card: letterboxed dark frame, one warm spotlight gradient, wide-tracked caps, a slow reveal on load' },
  { name: 'sticker', brief: 'Sticker sheet: bright flat colours, thick white outlines, slightly rotated badges, bold rounded type, cheerful icons' },
]

/** The rules every artifact-making agent gets, in its prompt or tool description. */
export const ARTIFACT_STYLE_RULES = [
  'How artifacts should look (the owner asked for this):',
  '- Design for the content first: pick the form that makes this information easiest to read (a chart, a table, cards, a timeline, a map, a single big number, a step list) and build the page around it.',
  '- Then give it its own look: interesting, cool and fun, and different from the last artifact. Choose a fitting direction (for example swiss poster, risograph print, phosphor terminal, field guide, blueprint, magazine spread, arcade, bauhaus, notebook, transit signage, soft pastel UI, newsprint, topographic, web brutalist, cinema title card, sticker sheet) or invent one that suits the subject, and commit to it: palette, type, layout and small details all agree.',
  '- Never use Miracle\'s own look for an artifact: no gothic or monastic styling, no sigils, crosses, seals or Enochian marks, no bone-on-black with red, no Cormorant or blackletter, unless the owner asks for it.',
  '- Legibility is not negotiable: body text at least 16px, contrast at least WCAG AA, clear hierarchy, works from 360px wide to a desktop, light or dark chosen for the content.',
  '- Write it plainly: everyday words, short sentences, the main point at the top, a line on what each number means, and no jargon left unexplained. Break long text into short paragraphs and lists, in columns no wider than about 70 characters.',
  '- Self-contained: no outside fonts, scripts or images (the page cannot fetch them). Use system font stacks (for example "Avenir Next", Futura, "Gill Sans", Optima, Didot, Rockwell, Charter, "Iowan Old Style", Menlo, system-ui), inline SVG and CSS for every graphic, and keep motion short and optional (respect prefers-reduced-motion).',
  '- Record the direction you chose as the artifact\'s `theme` (a word or two), so the next page can be different.',
].join('\n')

/** One line naming the looks used lately, so a coordinator can avoid repeating them. */
export function recentLooksLine(themes: (string | undefined)[]): string {
  const seen = [...new Set(themes.map((t) => t?.trim()).filter((t): t is string => !!t))].slice(0, 6)
  return seen.length ? `Recent artifact looks: ${seen.join(', ')}. Pick a different one next.` : ''
}

/** A stable choice for pages laid out by code: the same seed always gets the same look. */
export function lookFor(seed: string, count = LOOKS.length): number {
  let h = 2166136261
  for (const ch of seed) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619) >>> 0
  return h % count
}
