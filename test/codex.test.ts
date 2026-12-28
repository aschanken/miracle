// The Codex is the reader's markdown: pure text in, HTML out. These tests hold it to what a page must show
// and to what it must never let through.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { foldWrappers, highlight, plainSnippet, renderCodex, rstToMarkdown, safeUrl, slugOf, splitTurns } from '../web/src/codex.ts'
import { renderMd, toggleTask } from '../web/src/mdtext.ts'

const html = (src: string, opts = {}) => renderCodex(src, opts).html

describe('Codex: markdown as a page', () => {
  it('sets headings with ids that count the way the index counts them', () => {
    const r = renderCodex('# One\n\ntext\n\n## Two `code`\n\nSetext\n------\n\n```\n# not a heading\n```\n\n### Two `code`\n')
    assert.deepEqual(r.headings.map((h) => [h.level, h.text, h.id, h.slug]), [
      [1, 'One', 'h-0', 'one'], [2, 'Two code', 'h-1', 'two-code'], [2, 'Setext', 'hx-0', 'setext'], [3, 'Two code', 'h-2', 'two-code-2'],
    ])
    assert.match(r.html, /<h2 id="h-1" data-slug="two-code">/)
    assert.ok(!r.html.includes('<h1 id="h-3"'), 'a # inside a fence is code')
  })

  it('drops the title heading without losing count', () => {
    const r = renderCodex('# Title\n\nLede.\n\n## First\n', { dropTitle: true })
    assert.ok(!r.html.includes('<h1'))
    assert.deepEqual(r.headings.map((h) => h.id), ['h-1'])
    assert.ok(r.html.startsWith('<p>Lede.</p>'))
  })

  it('draws tables, keeping pipes that are inside code or escaped', () => {
    const h = html('| Route | Returns |\n|:--|--:|\n| `POST /x` `{a | b}` | `A \\| B` |\n| short |\n')
    assert.match(h, /<table>/)
    assert.match(h, /<th style="text-align:left">Route<\/th><th style="text-align:right">Returns<\/th>/)
    assert.match(h, /<code>\{a \| b\}<\/code>/)
    assert.match(h, /<code>A \| B<\/code>/)
    assert.equal((h.match(/<tr>/g) ?? []).length, 3)
    assert.match(h, /<td style="text-align:left">short<\/td><td style="text-align:right"><\/td>/, 'a short row is padded')
  })

  it('nests lists, numbers them from where they start, and shows tasks', () => {
    const h = html('- one\n  - inner **a**\n    1. deep\n  - inner b\n- [ ] to do\n- [x] done\n\n3. three\n4. four\n')
    assert.match(h, /<li>one\n?<ul><li>inner <strong>a<\/strong>\n?<ol><li>deep<\/li><\/ol><\/li><li>inner b<\/li><\/ul><\/li>/)
    assert.match(h, /<li class="task"><i class="box"/)
    assert.match(h, /<li class="task done">/)
    assert.match(h, /<ol start="3"><li>three<\/li><li>four<\/li><\/ol>/)
  })

  it('keeps a loose list item\'s paragraphs and code together', () => {
    const h = html('1. first\n\n   more\n\n   ```sh\n   echo hi\n   ```\n2. second\n')
    assert.match(h, /<ol><li><p>first<\/p><p>more<\/p><figure class="code lang-sh">/)
    assert.match(h, /<\/figure><\/li><li><p>second<\/p><\/li><\/ol>/)
  })

  it('sets quotes, nested quotes and callouts', () => {
    assert.match(html('> said\nlazily\n> > deeper\n'), /<blockquote><p>said\nlazily<\/p><blockquote><p>deeper<\/p><\/blockquote><\/blockquote>/)
    const c = html('> [!WARNING] Careful\n> It **bites**.\n')
    assert.match(c, /<aside class="callout c-warning"><b class="callout-t">Careful<\/b><p>It <strong>bites<\/strong>\.<\/p><\/aside>/)
    assert.match(html('> [!NOTE]\n> Plain.\n'), /<b class="callout-t">Note<\/b>/)
  })

  it('numbers footnotes in the order they are called and links both ways', () => {
    const h = html('First[^b] then[^a] and again[^b].\n\n[^a]: Alpha.\n[^b]: Beta\n    continues.\n')
    assert.match(h, /First<sup class="fn-ref"><a href="#fn-1" id="fnref-1" data-fn="1">1<\/a><\/sup> then<sup class="fn-ref"><a href="#fn-2"/)
    assert.match(h, /<section class="footnotes"[^>]*><ol><li id="fn-1"><p>Beta\ncontinues\. <a href="#fnref-1" class="fn-back"/)
    assert.ok(!h.includes('[^a]:'), 'the definitions are not printed where they were written')
  })

  it('follows reference links, autolinks and bare addresses, leaving the sentence its full stop', () => {
    const h = html('See [the ref][r1], [r1], <https://a.example/x> and https://b.example/a_(b). Then www.c.example/d, too.\n\n[r1]: https://ref.example "Ref"\n')
    assert.match(h, /<a href="https:\/\/ref\.example" class="ext" target="_blank" rel="noreferrer noopener" title="Ref">the ref<\/a>/)
    assert.match(h, /<a href="https:\/\/b\.example\/a_\(b\)"[^>]*>https:\/\/b\.example\/a_\(b\)<\/a>\. Then/)
    assert.match(h, /<a href="https:\/\/www\.c\.example\/d"[^>]*>www\.c\.example\/d<\/a>, too/)
  })

  it('asks where links and pictures lead, and says so when they lead nowhere', () => {
    const opts = {
      link: (href: string) => (href.startsWith('docs/') ? { href: '/library/doc-1' + (href.includes('#') ? '#' + href.split('#')[1] : ''), cls: 'doclink', title: 'The guide' } : /^https?:/.test(href) ? undefined : null),
      code: (text: string) => (text === 'docs/guide.md' ? { href: '/library/doc-1', cls: 'doclink' } : undefined),
      image: (src: string) => (/^https?:/.test(src) ? null : `/asset?path=${encodeURIComponent(src)}`),
    }
    const h = html('[guide](docs/guide.md#setup) [gone](missing.md) [out](https://x.example) `docs/guide.md` ![local](img/a.png) ![far](https://x.example/p.png)', opts)
    assert.match(h, /<a href="\/library\/doc-1#setup" class="doclink" title="The guide">guide<\/a>/)
    assert.match(h, /<span class="dead-link" title="missing\.md is not in the library">gone<\/span>/)
    assert.match(h, /<a href="https:\/\/x\.example" class="ext"/)
    assert.match(h, /<a href="\/library\/doc-1" class="doclink"><code>docs\/guide\.md<\/code><\/a>/)
    assert.match(h, /<img src="\/asset\?path=img%2Fa\.png" alt="local" loading="lazy"/)
    assert.match(h, /<span class="far-picture" data-src="https:\/\/x\.example\/p\.png"/, 'a picture on another site waits to be asked for')
    assert.ok(!/<img[^>]+x\.example/.test(h))
  })

  it('colours code by its language and never reads it as markdown', () => {
    const h = html('```ts title="a.ts"\nconst x: Foo = bar("<b>") // **not bold**\n```\n')
    assert.match(h, /<figure class="code lang-ts"><figcaption><span>a\.ts<\/span><button type="button" class="copy" data-copy/)
    assert.match(h, /<span class="tk-k">const<\/span> x: <span class="tk-t">Foo<\/span> = <span class="tk-f">bar<\/span>\(<span class="tk-s">&quot;&lt;b&gt;&quot;<\/span>\) <span class="tk-c">\/\/ \*\*not bold\*\*<\/span>/)
    assert.match(highlight('key: "v" # c\nn: 3', 'yaml'), /<span class="tk-p">key<\/span>: <span class="tk-s">&quot;v&quot;<\/span> <span class="tk-c"># c<\/span>/)
    assert.match(highlight('+added\n-gone\n same', 'diff'), /<span class="tk-add">\+added<\/span>\n<span class="tk-del">-gone<\/span>\n same/)
    assert.equal(highlight('<x> & y', 'nolang'), '&lt;x&gt; &amp; y')
  })

  it('opens details, keeps hand-written kbd and br, and shows any other tag as it was typed', () => {
    const h = html('<details><summary>More</summary>\n\nhidden *text*\n\n</details>\n\nPress <kbd>r</kbd><br>now <relay from="x">.')
    assert.match(h, /<details><summary>More<\/summary><p>hidden <em>text<\/em><\/p><\/details>/)
    assert.match(h, /<kbd>r<\/kbd><br \/>now &lt;relay from=&quot;x&quot;&gt;\./)
  })

  it('lets nothing through that could run', () => {
    const evil = [
      '<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<a href="javascript:alert(1)">x</a>', '[x](javascript:alert(1))', '[x](data:text/html,<script>1</script>)',
      '<b onclick="alert(1)">bold</b>', '![a](x" onerror="alert(1))', '[t](https://ok.example "a\\" onmouseover=\\"alert(1)")', '<iframe src="https://evil.example"></iframe>',
      '<svg onload=alert(1)>', '```" onload="alert(1)\ncode\n```', '# h <img src=x onerror=1>', '| a |\n|---|\n| <script>x</script> |', '<details open onclick=alert(1)><summary><script>1</script></summary>x</details>',
      '<style>*{display:none}</style>', '[x]: javascript:alert(1)\n\n[x]', '<https://ok.example/"onmouseover="alert(1)>', '&lt;script&gt; stays text',
    ]
    for (const src of evil) {
      const h = html(src, { image: (s: string) => s })
      assert.ok(!/<script|<iframe|<svg|<style/i.test(h), `tag got through: ${src} -> ${h}`)
      // What is inside a quoted value is only text; a handler would have to stand outside every value.
      assert.ok(!/<[^>]*\son\w+\s*=/i.test(h.replace(/"[^"]*"/g, '""')), `handler got through: ${src} -> ${h}`)
      assert.ok(!/(href|src)="\s*(javascript|data|vbscript):/i.test(h), `address got through: ${src} -> ${h}`)
    }
    assert.equal(safeUrl('JaVaScRiPt:alert(1)'), null)
    assert.equal(safeUrl('docs/a.md'), 'docs/a.md')
  })

  it('reads a turn of a session loosely: wrappers folded, tags dropped, indents forgiven', () => {
    const turn = '<relay from="coordinator">\n  The note below.\n  <note>\n      Goal: do the thing.\n      - one\n      - two\n  </note>\n</relay>\n<system-reminder>\nnoise\n</system-reminder>'
    const h = html(foldWrappers(turn), { loose: true })
    assert.ok(!h.includes('relay') && !h.includes('&lt;note'))
    assert.match(h, /<ul><li>one<\/li><li>two<\/li><\/ul>/)
    assert.match(h, /<details><summary>system reminder<\/summary><figure class="code bare">/)
    assert.equal((h.match(/<figure/g) ?? []).length, 1, 'an indented line is not code')
  })

  it('takes a session apart into its turns', () => {
    const turns = splitTurns('## Turn 1 — User\nhello\n\n## Turn 2 — Assistant\n## A heading of its own\nanswer\n\n## Turn 3 — User\nagain')
    assert.deepEqual(turns.map((t) => [t.n, t.who]), [[1, 'user'], [2, 'assistant'], [3, 'user']])
    assert.equal(turns[1].text, '## A heading of its own\nanswer')
  })

  it('says reStructuredText as markdown well enough to read', () => {
    const md = rstToMarkdown('Title\n=====\n\nUse ``code`` and `a link <https://x.example>`_.\n\n.. code-block:: python\n\n   print(1)\n\n.. warning::\n   Hot.\n\nSub\n---\n\nExample::\n\n   raw\n')
    const r = renderCodex(md)
    assert.deepEqual(r.headings.map((h) => [h.level, h.text, h.id]), [[1, 'Title', 'h-0'], [2, 'Sub', 'h-1']])
    assert.match(r.html, /<code>code<\/code> and <a href="https:\/\/x\.example"/)
    assert.match(r.html, /<figure class="code lang-python">/)
    assert.match(r.html, /<aside class="callout c-warning">/)
    assert.match(r.html, /<pre><code>raw<\/code><\/pre>/)
  })

  it('makes a search snippet plain, keeping only the marks', () => {
    assert.equal(plainSnippet('…if **x** `POST /api/<mark>sigil</mark>/tokens` | <b> [a](b)'), '…if x POST /api/<mark>sigil</mark>/tokens &lt;b&gt; a')
    assert.equal(slugOf('  Héllo, Wörld! (v2)  '), 'hello-world-v2')
  })
})

describe('Markdown in notes and messages (the Codex, with what a note adds)', () => {
  const note = [
    '# Shopping #errands',
    '',
    '- [ ] milk',
    '  - [x] oat, not cow',
    '- plain item',
    '1. [ ] numbered',
    '',
    '> - [ ] quoted box',
    '',
    '```',
    '- [ ] not a box, this is code',
    '```',
    '',
    'See [[Other note|that one]] and [[Plain]]. A table:',
    '',
    '| a | b |',
    '|---|---|',
    '| 1 | 2 |',
  ].join('\n')

  it('numbers every checkbox the way a tap will count it, however the list is nested', () => {
    const h = renderMd(note)
    const boxes = [...h.matchAll(/<li class="task( done)?" data-task="(\d+)">/g)].map((m): [number, boolean] => [Number(m[2]), !!m[1]])
    assert.deepEqual(boxes, [[0, false], [1, true], [2, false], [3, false]])
    assert.ok(!h.includes('\uE000') && !h.includes('class="box"'), 'no marker and no second box is left on the page')
    assert.match(h, /<code>- \[ \] not a box, this is code<\/code>/)
    // Ticking the nth box on the page ticks the nth box in the text, and only that one.
    for (const [n] of boxes) {
      const after = renderMd(toggleTask(note, n))
      const now = [...after.matchAll(/<li class="task( done)?" data-task="(\d+)">/g)].map((m) => !!m[1])
      assert.deepEqual(now, boxes.map(([k, done]) => (k === n ? !done : done)), `box ${n}`)
    }
    assert.equal(toggleTask(note, 3).split('\n')[7], '> - [x] quoted box')
    assert.equal(toggleTask(note, 9), note, 'a box that is not there changes nothing')
  })

  it('keeps tags, links between notes, tables, and headings without ids', () => {
    const h = renderMd(note)
    assert.match(h, /<h1>Shopping <span class="tag" data-tag="errands">#errands<\/span><\/h1>/)
    assert.match(h, /<a href="#" class="wl" data-wl="Other note">that one<\/a> and <a href="#" class="wl" data-wl="Plain">Plain<\/a>/)
    assert.match(h, /<table><thead><tr><th>a<\/th><th>b<\/th><\/tr><\/thead>/)
    assert.ok(!/ id="/.test(h), 'many messages share a page: no ids')
    assert.equal(renderMd('`#not-a-tag` and a#b and https://x.example/#frag'), '<p><code>#not-a-tag</code> and a#b and <a href="https://x.example/#frag" class="ext" target="_blank" rel="noreferrer noopener">https://x.example/#frag</a></p>')
  })

  it('shows what is kept with the notes, and loads nothing from another site unasked', () => {
    assert.equal(renderMd('![a cat](/api/notes/files/cat.png)'), '<p class="figure"><img src="/api/notes/files/cat.png" alt="a cat" loading="lazy" /></p>')
    assert.match(renderMd('[memo](/api/notes/files/m.webm)'), /<audio controls preload="none" src="\/api\/notes\/files\/m\.webm"><\/audio>/)
    assert.match(renderMd('[the paper](/api/notes/files/p.pdf)'), /<a href="\/api\/notes\/files\/p\.pdf" class="file" target="_blank" rel="noreferrer noopener">the paper<\/a>/)
    const far = renderMd('![x](https://evil.example/pixel.png) ![y](/api/notes/files/../../etc/passwd)')
    assert.ok(!/<img/.test(far), far)
    assert.match(far, /class="far-picture" data-src="https:\/\/evil\.example\/pixel\.png"/)
    assert.equal(renderMd(''), '')
    assert.equal(renderMd('*Nothing written yet.*'), '<p><em>Nothing written yet.</em></p>')
  })
})
