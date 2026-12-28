// What the library hides when it reads a person's config files (docs/briefs/library-reference.md, D3).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HIDDEN, isSecretName, neverRead, redact, redactForShelf } from '../server/scriptorium/redact.ts'

const hides = (line: string, secret: string) => {
  const r = redact(line)
  assert.ok(!r.text.includes(secret), `${line} → ${r.text}`)
  assert.ok(r.text.includes(HIDDEN), `${line} → ${r.text}`)
  assert.ok(r.hidden >= 1)
}
const keeps = (text: string) => {
  const r = redact(text)
  assert.equal(r.text, text, `changed: ${text} → ${r.text}`)
  assert.equal(r.hidden, 0)
}

test('assignments named like a secret are hidden, in every shape a config writes them', () => {
  hides('export OPENAI_API_KEY=abc123def456', 'abc123def456')
  hides('export GITHUB_TOKEN="hunter2-value"', 'hunter2-value')
  hides('DB_PASSWORD=swordfish', 'swordfish')
  hides('set -gx ANTHROPIC_API_KEY zzz-not-real-999', 'zzz-not-real-999')
  hides('set -x SECRET plaintext', 'plaintext')
  hides('setenv MY_PASS letmein', 'letmein')
  hides('token = "abc.def.ghi"', 'abc.def.ghi')
  hides('  password: correct horse battery', 'horse battery')
  hides('{"api_key": "qwerty12345"}', 'qwerty12345')
  hides('local apiKey = "qwerty12345"', 'qwerty12345')
  hides('Environment=SERAPH_AUTH=opensesame', 'opensesame')
  hides('ExecStart=/usr/bin/node server.js --token=tok123abc', 'tok123abc')
  hides('curl --password swordfish https://example.com', 'swordfish')
  hides('ngrok_authtoken: 2abcDEF', '2abcDEF')
  hides('cookie = session=abcdef', 'session=abcdef')
  hides('key = "a8f5f167f44f4964e6c998dee827110c"', 'a8f5f167f44f4964e6c998dee827110c')
  hides('export SSH_KEY_PASSPHRASE=open', 'open')
  hides('aws_secret_access_key = wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY', 'wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY')
})

test('bearer tokens, passwords in URLs, provider keys, private keys and long opaque values are hidden', () => {
  hides('curl -H "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.x.y" url', 'eyJhbGciOiJIUzI1NiJ9')
  hides('url = https://ash:s3cret@git.example.com/repo.git', 's3cret')
  hides('alias ask="OPENAI=sk-proj-abcdefghijklmnopqrstuvwx cmd"', 'sk-proj-abcdefghijklmnopqrstuvwx')
  hides('# old one: ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789')
  hides('x github_pat_11ABCDEFG0123456789_abcdefghijk', 'github_pat_11ABCDEFG0123456789_abcdefghijk')
  hides('SLACK=xoxb-1234567890-abcdefghij', 'xoxb-1234567890-abcdefghij')
  hides('aws AKIAIOSFODNN7EXAMPLE here', 'AKIAIOSFODNN7EXAMPLE')
  hides('signature=9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08', '9f86d081884c7d659a2feaa0c55ad015')
  hides('blob: "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo0NTY3ODk="', 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo0NTY3ODk')
  const pem = '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\nAAAA\n-----END OPENSSH PRIVATE KEY-----\n'
  hides(pem, 'b3BlbnNzaC1rZXktdjEAAAAA')
})

test('ordinary config is left exactly as it is', () => {
  keeps([
    'Host hubpc',
    '  HostName 100.64.0.1',
    '  User ash',
    '  IdentityFile ~/.ssh/id_ed25519',
    '  IdentitiesOnly yes',
    'PasswordAuthentication no',
    'PubkeyAuthentication yes',
    'PermitRootLogin prohibit-password',
    'PermitEmptyPasswords no',
    'KbdInteractiveAuthentication no',
    'AuthorizedKeysFile .ssh/authorized_keys',
    'HostKey /etc/ssh/ssh_host_ed25519_key',
  ].join('\n'))
  keeps([
    'set -g prefix C-a',
    'unbind C-b',
    'bind-key C-a send-prefix',
    'bind-key r source-file ~/.tmux.conf \\; display "reloaded"',
    'unbind-key -T copy-mode-vi v',
    "set -g @plugin 'tmux-plugins/tpm'",
    'set -g mouse on',
  ].join('\n'))
  keeps([
    "local wezterm = require 'wezterm'",
    'config.font = wezterm.font("JetBrains Mono")',
    "config.color_scheme = 'Catppuccin Mocha'",
    'config.keys = {',
    "  { key = 'a', mods = 'LEADER', action = wezterm.action.SplitHorizontal },",
    "  { key = 'LeftArrow', mods = 'CTRL', action = act.ActivatePaneDirection 'Left' },",
    "  { key = '-', mods = 'LEADER', action = act.SplitVertical { domain = 'CurrentPaneDomain' } },",
    "  { key = '|', mods = 'LEADER|SHIFT', action = act.SplitHorizontal { domain = 'CurrentPaneDomain' } },",
    "  { key = '1', mods = 'ALT', action = act.ActivateTab(0) },",
    "  { key = '[', mods = 'LEADER', action = act.ActivateCopyMode },",
    "  { key = 'phys:Space', mods = 'CTRL|SHIFT', action = act.QuickSelect },",
    "  { key = 'NumpadMultiply', mods = 'CTRL', action = act.ResetFontSize },",
    '}',
    'config.leader = { key = "a", mods = "CTRL", timeout_milliseconds = 1000 }',
  ].join('\n'))
  keeps([
    'export EDITOR=nvim',
    'export PATH="$HOME/.local/bin:$PATH"',
    'export GH_TOKEN=$GITHUB_TOKEN',
    'defaults write -g KeyRepeat -int 2',
    'keybindings = vi',
    "alias ll='ls -la'",
    'eval "$(starship init zsh)"',
    '[credential]',
    '\thelper = store',
    '[user]',
    '\tname = Ash',
    '\temail = a@example.com',
    'DB_PASSWORD_FILE=/run/secrets/db',
    'url = https://github.com/ash/miracle.git',
  ].join('\n'))
})

test('the secret word must be the name: KEY only at its end', () => {
  for (const n of ['API_KEY', 'SSH_KEY', 'key', 'apiKey', 'OPENAI_API_KEY', 'token', 'GITHUB_TOKEN', 'auth', 'clientSecret', 'authtoken']) assert.ok(isSecretName(n), n)
  for (const n of ['KeyRepeat', 'keybindings', 'bind-key', 'key_table', 'PubkeyAuthentication', 'PasswordAuthentication', 'credential.helper', 'IdentityFile', 'author', 'monkey', 'passive']) assert.ok(!isSecretName(n), n)
})

test('the note at the head counts what was hidden', () => {
  const r = redactForShelf('A_TOKEN=x1\nB_SECRET=y2\nplain = 1\n')
  assert.equal(r.hidden, 2)
  assert.match(r.text.split('\n')[0], /hid 2 values/)
  assert.ok(!r.text.includes('x1') && !r.text.includes('y2'))
  assert.equal(redactForShelf('set -g mouse on\n').text, 'set -g mouse on\n', 'nothing hidden: no note')
})

test('keys, key lists and credential stores are never read', () => {
  for (const p of ['/h/.ssh/id_ed25519', '/h/.ssh/id_rsa.pub', '/h/x.pem', '/h/server.key', '/h/.ssh/authorized_keys', '/h/.ssh/known_hosts', '/h/.netrc', '/h/.npmrc', '/h/.aws/credentials', '/h/proj/.env', '/h/proj/.env.local', '/h/.ssh/work_key', '/h/.gnupg/gpg.conf', '/h/.git-credentials'])
    assert.ok(neverRead(p), p)
  for (const p of ['/h/.ssh/config', '/h/proj/.env.example', '/h/.bashrc', '/h/.tmux.conf', '/etc/ssh/sshd_config', '/h/.config/wezterm/wezterm.lua', '/h/keys.md'])
    assert.ok(!neverRead(p), p)
})

// ── the indexer reads a shelf's config sources through all of the above ───────
test('a shelf of dot-files: one file read whatever its ending, keys never read, secrets hidden before indexing', async () => {
  const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const root = mkdtempSync(join(tmpdir(), 'mir-redact-'))
  const home = join(root, 'home'), data = join(root, 'data')
  for (const d of [data, join(home, '.ssh'), join(home, 'dots', 'nested'), join(home, 'dots', '.hidden')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(home, '.bashrc'), 'export EDITOR=nvim\nexport OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwx\nalias ll="ls -la"\n')
  writeFileSync(join(home, 'odd.settings'), 'token = plain-secret-value\ncolour = blue\n')
  writeFileSync(join(home, '.ssh', 'config'), 'Host hubpc\n  HostName 100.64.0.1\n  IdentityFile ~/.ssh/id_ed25519\n')
  writeFileSync(join(home, '.ssh', 'id_ed25519'), '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----\n')
  writeFileSync(join(home, '.ssh', 'authorized_keys'), 'ssh-ed25519 AAAAC3Nza me@laptop\n')
  writeFileSync(join(home, 'dots', '.tmux.conf'), 'set -g prefix C-a\n')
  writeFileSync(join(home, 'dots', 'wezterm.lua'), "config.color_scheme = 'Nord'\n")
  writeFileSync(join(home, 'dots', 'nested', 'config.fish'), 'set -gx GITHUB_TOKEN ghp_abcdefghijklmnopqrstuvwxyz0123456789\n')
  writeFileSync(join(home, 'dots', '.env'), 'SECRET=1\n')
  writeFileSync(join(home, 'dots', 'server.pem'), 'x\n')
  writeFileSync(join(home, 'dots', '.hidden', 'x.conf'), 'a = 1\n')
  writeFileSync(join(home, 'big.conf'), 'a = 1\n'.repeat(50_000))
  writeFileSync(join(home, 'blob.dat'), Buffer.from([1, 2, 0, 3, 4]))
  const origHome = process.env.HOME
  process.env.HOME = home
  process.env.MIRACLE_DATA = data
  process.env.MIRACLE_DEV = '1'
  try {
    const { Hono } = await import('hono')
    const { makeCore } = await import('../server/core/core.ts')
    const { requireActor } = await import('../server/core/sigil.ts')
    const { ToolError } = await import('../server/core/tools.ts')
    const { register } = await import('../server/scriptorium/index.ts')
    const app = new Hono()
    app.onError((e, c) => c.json({ error: e.message }, (e instanceof ToolError ? e.status : 500) as any))
    app.use('/api/*', requireActor)
    const core = makeCore(app)
    register(core)
    const call = async (method: string, path: string, body?: unknown) => { const r = await app.request(path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: await r.json() as any } }
    const made = await call('POST', '/api/library/systems', {
      title: 'Dots', kind: 'machine', sources: [
        { path: '~/.bashrc', as: 'config' }, { path: '~/odd.settings' }, { path: '~/.ssh', as: 'config' }, { path: '~/.ssh/id_ed25519', as: 'config' },
        { path: '~/.ssh/authorized_keys', as: 'config' }, { path: '~/dots', as: 'config' }, { path: '~/big.conf', as: 'config' }, { path: '~/blob.dat', as: 'config' },
      ],
    })
    assert.equal(made.status, 201, JSON.stringify(made.json))
    const got = await call('GET', '/api/library/systems/dots')
    const paths = got.json.books.map((b: any) => b.path).sort()
    assert.deepEqual(paths, ['~/.bashrc', '~/.ssh/config', '~/dots/.tmux.conf', '~/dots/nested/config.fish', '~/dots/wezterm.lua', '~/odd.settings'])
    const body = async (p: string) => (await call('GET', `/api/library/docs/${got.json.books.find((b: any) => b.path === p).id}`)).json.body as string
    const bashrc = await body('~/.bashrc')
    assert.match(bashrc, /^‹hidden› The library hid 1 value/)
    assert.ok(!bashrc.includes('sk-proj-'), bashrc)
    assert.match(bashrc, /export EDITOR=nvim/)
    assert.ok(!(await body('~/odd.settings')).includes('plain-secret-value'), 'a single file of any ending is redacted too')
    assert.ok(!(await body('~/dots/nested/config.fish')).includes('ghp_'))
    assert.equal(await body('~/dots/.tmux.conf'), 'set -g prefix C-a\n', 'nothing hidden: no note, text as it is')
    assert.ok((await call('GET', '/api/library/search?q=nvim')).json.length >= 1, 'the file is searchable')
    assert.equal((await call('GET', '/api/library/search?q=plain-secret-value')).json.length, 0, 'the hidden value is not in the index either')
    assert.equal((await call('GET', '/api/library/search?q=AAAAC3Nza')).json.length, 0, 'authorized_keys was never read')
  } finally {
    process.env.HOME = origHome
    rmSync(root, { recursive: true, force: true })
  }
})
