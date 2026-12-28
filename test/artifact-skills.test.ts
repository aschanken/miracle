// The skills agents read to make artifacts: that they are in the shape Hermes loads, that what they say about
// the hub is still true of the hub, and that their bundler makes one page the hub accepts.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { parse } from 'yaml'
import { BRIDGE_JS } from '../server/epiphany/bridge.ts'
import { MAX_HTML_BYTES, VALID_CAPABILITIES, artifactCsp, validateAndPrepareHtml } from '../server/epiphany/validate.ts'

const root = resolve(import.meta.dirname, '../skills')
const names = ['miracle-artifacts', 'miracle-artifact-design', 'miracle-dataviz']
const read = (...p: string[]) => readFileSync(join(root, ...p), 'utf8')
const work = mkdtempSync(join(tmpdir(), 'miracle-skills-'))
after(() => rmSync(work, { recursive: true, force: true }))
const python = ['python3', 'python'].find((p) => spawnSync(p, ['-c', 'import sys; sys.exit(sys.version_info < (3, 10))']).status === 0)
const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', MIRACLE_TOKEN: '', HOME: mkdtempSync(join(tmpdir(), 'mir-nohome-')) }

describe('artifact skills', () => {
  for (const name of names) {
    it(`${name} is a skill Hermes can load`, () => {
      const text = read(name, 'SKILL.md')
      const [, front, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text)!
      const meta = parse(front)
      assert.equal(meta.name, name)
      assert.ok(meta.description.length <= 60, 'Hermes\'s index shows 60 characters of a description')
      for (const k of ['version', 'author', 'license']) assert.ok(meta[k], k)
      assert.ok(meta.metadata.hermes.tags.length)
      for (const r of meta.metadata.hermes.related_skills) assert.ok(existsSync(join(root, r, 'SKILL.md')), r)
      assert.ok(body.length <= 24_000, 'the body stays in context for the whole session')
      assert.match(body, /^## When to Use/m)
      for (const [rel] of body.matchAll(/\b(?:references|assets)\/[\w./-]*\w/g)) assert.ok(existsSync(join(root, name, rel)), rel)
      for (const file of readdirSync(join(root, name, 'references'))) assert.ok(body.includes(`references/${file}`), `${file} is never mentioned`)
    })
  }

  it('says about the hub what the hub does', () => {
    const cli = read('miracle-artifacts', 'scripts', 'miracle.py')
    const caps = JSON.parse(/^CAPS = (\[.*\])$/m.exec(cli)![1])
    assert.deepEqual([...caps].sort(), [...VALID_CAPABILITIES].sort())
    const browser = read('miracle-artifacts', 'scripts', 'browser.py')
    const csp = /^CSP = \(([\s\S]*?)\)$/m.exec(browser)![1].match(/"([^"]*)"/g)!.map((s) => s.slice(1, -1)).join('')
    assert.equal(csp, artifactCsp(), 'the local check must use the hub\'s own policy')
    for (const call of ['artifact', 'shared', 'data', 'store', 'files', 'submit', 'ask', 'live', 'query']) {
      assert.match(BRIDGE_JS, new RegExp(`^    ${call}:`, 'm'))
      assert.match(browser, new RegExp(`\\b${call}:`), `the stand-in lacks hub.${call}`)
    }
    assert.match(read('miracle-artifacts', 'scripts', 'bundle.py'), /MAX_HTML = 2 \* 1024 \* 1024/)
    assert.equal(MAX_HTML_BYTES, 2 * 1024 * 1024)
  })

  it('picks out the sentences to prove, with the weekday of their dates', { skip: !python && 'no Python 3.10' }, () => {
    const said = ['Built in 2026.', 'It paused for the weekend: 21 December and December 22nd have one commit each. A plain sentence.', 'Most of it is server code.']
    const out = execFileSync(python!, ['-c', 'import sys, json; sys.path.insert(0, sys.argv[1]); import miracle; print(json.dumps(miracle.claims(json.loads(sys.argv[2]))))',
      join(root, 'miracle-artifacts', 'scripts'), JSON.stringify(said)], { env, encoding: 'utf8' })
    assert.deepEqual(JSON.parse(out), [
      'It paused for the weekend: 21 December and December 22nd have one commit each.  [21 Dec 2026 is a Monday; 22 Dec 2026 is a Tuesday]',
      'Most of it is server code.',
    ])
  })

  it('bundles a folder into one page', { skip: !python && 'no Python 3.10' }, () => {
    const dir = join(work, 'page')
    mkdirSync(join(dir, 'img'), { recursive: true })
    writeFileSync(join(dir, 'index.html'), '<!doctype html><html lang="en"><head><link rel="stylesheet" href="style.css" media="screen"></head><body><h1 style="background:url(img/a.svg)">Hi</h1><img alt="" src="img/a.svg"><script>var t = "<img src=\'nope.png\'>"</script><script src="app.js" defer></script></body></html>')
    writeFileSync(join(dir, 'style.css'), '@import "more.css";\nh1{color:red}')
    writeFileSync(join(dir, 'more.css'), 'body{background:url("img/a.svg")}')
    writeFileSync(join(dir, 'app.js'), 'window.end = "</script>"; // $& $1 \\1')
    writeFileSync(join(dir, 'img', 'a.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    const run = (...args: string[]) => spawnSync(python!, [join(root, 'miracle-artifacts/scripts/miracle.py'), ...args], { encoding: 'utf8', env })
    const out = join(work, 'out.html')
    const done = run('bundle', dir, '-o', out)
    assert.equal(done.status, 0, done.stderr)
    const html = readFileSync(out, 'utf8')
    assert.ok(validateAndPrepareHtml(html, 'x').ok)
    assert.equal(html.match(/data:image\/svg\+xml;base64/g)!.length, 3)
    assert.ok(html.includes('<style media="screen">') && html.includes('h1{color:red}'))
    assert.ok(html.includes("<img src='nope.png'>"), 'a tag inside a script is left alone')
    assert.ok(html.includes('"<\\/script>"; // $& $1 \\1') && !/src="app|href="style/.test(html))

    writeFileSync(join(dir, 'index.html'), '<img src="../../secret.png">')
    assert.match(run('bundle', dir, '-o', out).stderr, /outside the working folder/)
    writeFileSync(join(dir, 'index.html'), '<script src="https://cdn.example/x.js"></script>')
    assert.match(run('bundle', dir, '-o', out).stderr, /outside the page/)
    assert.match(run('list').stderr, /MIRACLE_TOKEN is not set/)
  })

  it('every dealt look passes its own colour rules', { skip: !python && 'no Python 3.10' }, () => {
    execFileSync(python!, [join(root, 'miracle-artifact-design/scripts/direction.py'), 'selftest'], { env })
  })
})
