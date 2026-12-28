import { hostname } from 'node:os'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { existsSync } from 'node:fs'
import type { Actor, Me, ScrollEvent } from '../shared/types.ts'
import { config } from './core/config.ts'
import { makeCore, type Core } from './core/core.ts'
import { accessGate } from './core/access.ts'
import { armSetupCode, mountAuth } from './core/auth.ts'
import { AuthError, requireActor, sigil } from './core/sigil.ts'
import { SettingError } from './core/settings.ts'
import { ToolError } from './core/tools.ts'
import { versionInfo } from './core/version.ts'
import { decideTalent, talentOn } from './talent/enabled.ts'
import { isOwner, requireYou } from './core/sigil.ts'

const app = new Hono()
const core = makeCore(app)

app.onError((err, c) => {
  const status = err instanceof ToolError || err instanceof AuthError || err instanceof SettingError ? err.status : 500
  if (status === 500) console.error(err)
  return c.json({ error: err.message }, status as any)
})

// The three doors that stand open: is there an owner yet, create the first one, sign in.
// Cloudflare Access, when set up, vouches for the browser before any door is tried.
app.use('*', accessGate)
const OPEN = new Set(['/api/auth/state', '/api/auth/setup', '/api/auth/login', '/api/auth/logout'])
app.use('/api/*', (c, next) => (OPEN.has(c.req.path) ? next() : requireActor(c, next)))
app.use('/a/*', requireActor)
app.use('/plugins/*', requireActor)
mountAuth(app)

app.get('/api/me', (c) =>
  c.json<Me>({ user: sigil.user(c) ?? undefined, actor: c.get('actor'), host: process.env.HOSTNAME ?? hostname(), version: config.version, dev: config.dev }))

// Personal & household modules whose tools a non-owner member may see and call.
const PERSONAL_TOOL_PLUGINS = new Set([
  'orison',
  'scriptorium',
  'epiphany',
  'related',
  'pulse',
  'gather',
  'whisper',
  'altar',
  'hearth',
  'hours',
])

function canUseTool(tool: { name: string; plugin: string; gated?: boolean }, actor: Actor): boolean {
  if (isOwner(actor) || actor.kind === 'system') return true
  if (tool.gated) return false
  if (actor.kind === 'you') {
    if (PERSONAL_TOOL_PLUGINS.has(tool.plugin)) return true
    if ((tool.plugin === 'ladder' || tool.plugin === 'ophanim' || tool.plugin === 'atlas') && (core.services.ladder?.list?.(actor)?.length ?? 0) > 0) {
      return true
    }
    return false
  }
  return true
}

// Which lines of the Scroll belong in this person's feed.
const hears = (e: ScrollEvent, actor: Actor): boolean => {
  const audience = e.data?.audience
  if (Array.isArray(audience) && actor.kind === 'you') {
    return audience.some((a) => String(a).toLowerCase() === actor.id.toLowerCase())
  }
  if (e.type === 'conv.message' && core.services.voice?.hears) return Boolean(core.services.voice.hears(e, actor))
  if (typeof e.data?.note === 'string' && core.services.orison?.hears) return Boolean(core.services.orison.hears(e, actor))
  if (e.type.startsWith('artifact.') && core.services.epiphany?.hears) return Boolean(core.services.epiphany.hears(e, actor))
  if (e.type.startsWith('library.') && core.services.scriptorium?.hears) return Boolean(core.services.scriptorium.hears(e, actor))
  if (e.type.startsWith('petition.') && core.services.altar?.hears) return Boolean(core.services.altar.hears(e, actor))
  if (e.type.startsWith('hearth.') && core.services.hearth?.hears) return Boolean(core.services.hearth.hears(e, actor))
  if (e.type.startsWith('hours.') && core.services.hours?.hears) return Boolean(core.services.hours.hears(e, actor))
  if (isOwner(actor) || actor.kind !== 'you') return true
  if (
    e.project &&
    core.services.ladder?.canAccess?.(e.project, actor) &&
    (e.type.startsWith('errand.') || e.type.startsWith('plan.') || e.type.startsWith('spec.') || e.type.startsWith('brief.') || e.type.startsWith('ledger.') ||
      e.type.startsWith('code.') || e.type.startsWith('goal.') || e.type.startsWith('history.') || e.type.startsWith('todo.') || e.type.startsWith('resource.'))
  ) {
    return true
  }
  return false
}
core.services.scrollHears = hears
core.services.canUseTool = canUseTool

app.get('/api/scroll', (c) => {
  const q = c.req.query()
  const actor = c.get('actor')
  return c.json(core.scroll.query({
    after: q.after ? Number(q.after) : undefined, before: q.before ? Number(q.before) : undefined,
    limit: q.limit ? Number(q.limit) : undefined, project: q.project, errand: q.errand, type: q.type, since: q.since,
  }).filter((e) => hears(e, actor)))
})

// The tail of the Scroll, live. The whole UI updates from this one stream.
// Honors Last-Event-ID (or ?after=) on reconnect so tabs replay missed Scroll events seamlessly.
app.get('/api/scroll/stream', (c) =>
  streamSSE(c, async (stream) => {
    let open = true
    const rawLast = c.req.header('last-event-id') ?? c.req.query('after')
    const afterId = rawLast && /^\d+$/.test(rawLast.trim()) ? Number(rawLast.trim()) : undefined
    let highWater = afterId ?? 0
    const actor = c.get('actor')
    const off = core.scroll.on('*', (e) => {
      if (e.id <= highWater) return
      highWater = e.id
      if (!hears(e, actor)) return
      void stream.writeSSE({ id: String(e.id), event: 'scroll', data: JSON.stringify(e) })
    })
    stream.onAbort(() => { open = false; off() })
    await stream.writeSSE({ event: 'hello', data: '{}' })
    if (afterId !== undefined && afterId > 0) {
      const missed = core.scroll.query({ after: afterId, limit: 200 }).reverse()
      for (const e of missed) {
        if (!open) break
        if (e.id > highWater) highWater = e.id
        if (!hears(e, actor)) continue
        await stream.writeSSE({ id: String(e.id), event: 'scroll', data: JSON.stringify(e) })
      }
    }
    while (open) { await stream.sleep(20000); await stream.writeSSE({ event: 'ping', data: '{}' }) }
  }))

app.get('/api/version', (c) => { const v = versionInfo(); return c.json(isOwner(c.get('actor')) ? v : { ...v, dataDir: '' }) })

// Settings: owners read and change machine & infrastructure settings; non-owners manage their own profile instead.
app.get('/api/settings', (c) => c.json(isOwner(c.get('actor')) ? core.settings.groups() : []))
app.patch('/api/settings', requireYou, async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  // Validate everything before writing anything, so a bad value changes nothing.
  for (const [k, v] of Object.entries(body)) if (v !== null) core.settings.set(k, v, c.get('actor'))
    else core.settings.reset(k, c.get('actor'))
  return c.json(core.settings.groups())
})

// Ark: names in, names out. A value goes in through here and never comes back out through any route.
const arkName = /^[A-Za-z0-9_-]{1,64}$/
app.get('/api/ark', requireYou, (c) => c.json(core.ark.scopes().flatMap((s) => s.names.map((name) => ({ scope: s.scope, name, updatedAt: s.updatedAt })))))
app.put('/api/ark/:scope/:name', requireYou, async (c) => {
  const { scope, name } = c.req.param()
  const { value } = await c.req.json().catch(() => ({})) as { value?: unknown }
  if (!arkName.test(scope) || !arkName.test(name)) return c.json({ error: 'A secret is named with letters, digits, dashes and underscores.' }, 400)
  if (typeof value !== 'string' || !value) return c.json({ error: 'A secret needs a value.' }, 400)
  core.ark.set(scope, name, value)
  core.scroll.append({ type: 'ark.set', actor: c.get('actor'), summary: `The secret ${name} was sealed in the Ark for ${scope}.`, data: { scope, name } })
  return c.json({ ok: true })
})
app.delete('/api/ark/:scope/:name', requireYou, (c) => {
  const { scope, name } = c.req.param()
  if (!arkName.test(scope) || !arkName.test(name)) return c.json({ error: 'No such secret.' }, 404)
  core.ark.delete(scope, name)
  core.scroll.append({ type: 'ark.deleted', actor: c.get('actor'), summary: `The secret ${name} was removed from the Ark for ${scope}.`, data: { scope, name } })
  return c.json({ ok: true })
})

core.settings.define({ key: 'sigil.sessionDays', group: 'sigil', label: 'Session length', description: 'How many days a device stays signed in after you last used Miracle on it. Each visit starts the count again.', type: 'number', default: 90, min: 1, max: 365, unit: 'days' })
core.settings.define({ key: 'sigil.minPassword', group: 'sigil', label: 'Shortest password', description: 'The fewest characters a new password may have.', type: 'number', default: 10, min: 8, max: 64, unit: 'characters' })
core.settings.define({ key: 'sigil.accessTeam', group: 'sigil', label: 'Cloudflare Access team', description: 'Your Zero Trust team name, e.g. myteam for myteam.cloudflareaccess.com. With the audience tag below, a Google sign-in through Cloudflare signs a person in to the account that has their email. Empty turns it off.', type: 'string', default: '' })
core.settings.define({ key: 'sigil.accessAud', group: 'sigil', label: 'Cloudflare Access audience tag', description: 'The Application Audience (AUD) tag from the Access application for this hub. Tokens for any other application are refused.', type: 'string', default: '', pattern: '^[a-f0-9]{0,128}$' })
core.settings.define({ key: 'sigil.accessNewMembers', group: 'sigil', label: 'Let Cloudflare add members', description: 'When someone you let through Cloudflare Access has no account here, make them a member. Off: they sign in once with a Miracle password and their Google email is tied to that account.', type: 'boolean', default: false })
// A new hub starts in the plain look; a hub that already had people keeps the look it has always had.
if (!core.db.prepare("SELECT 1 FROM settings WHERE key = 'hub.look'").get()) {
  core.db.prepare('INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)').run('hub.look', JSON.stringify(sigil.users.count() > 0 ? 'rite' : 'plain'), core.now(), 'system')
}
core.settings.define({ key: 'hub.look', group: 'hub', label: 'Look for new browsers', description: 'The look a browser gets until the person picks one under Settings, Look: plain, or Miracle\'s own themed look.', type: 'select', options: [{ value: 'plain', label: 'Plain' }, { value: 'rite', label: 'Miracle\'s own look' }], default: 'plain' })
core.settings.define({ key: 'hub.name', group: 'hub', label: 'Name of this hub', description: 'Shown on the sign-in door and in the browser tab.', type: 'string', default: 'Miracle' })

app.get('/api/tools', (c) => {
  const actor = c.get('actor')
  return c.json(core.tools.list().filter((t) => canUseTool(t, actor)))
})
app.post('/api/tools/:name/call', async (c) => {
  const actor = c.get('actor')
  const name = c.req.param('name')
  const def = core.tools.get(name)
  if (def && !canUseTool(def, actor)) {
    throw new ToolError('Only an owner may use system infrastructure tools.', 403)
  }
  const body = await c.req.json().catch(() => ({}))
  const out = await core.tools.call(name, body.input ?? body, { actor, project: body.project, errand: body.errand })
  return c.json({ result: out ?? null })
})
app.get('/api/watchtowers', async (c) => c.json(isOwner(c.get('actor')) ? await core.watch.all() : []))

// Modules. Order matters only where one needs another's service at register time (it should not).
const modules: [string, () => Promise<{ register: (core: Core) => unknown }>][] = [
  ['choir', () => import('./choir/index.ts')],
  ['altar', () => import('./altar/index.ts')],
  ['trumpet', () => import('./trumpet/index.ts')],
  ['ladder', () => import('./ladder/index.ts')],
  ['orison', () => import('./orison/index.ts')],
  ['scriptorium', () => import('./scriptorium/index.ts')],
  ['goals', () => import('./goals/index.ts')],
  ['atlas', () => import('./atlas/index.ts')],
  ['epiphany', () => import('./epiphany/index.ts')],
  ['related', () => import('./related/index.ts')],
  ['gitcare', () => import('./gitcare/index.ts')],
  ['ophanim', () => import('./ophanim/index.ts')],
  ['voice', () => import('./voice/index.ts')],
  ['host', () => import('./host/index.ts')],
  ['vigil', () => import('./vigil/index.ts')],
  ['ark-backup', () => import('./ark-backup/index.ts')],
  ['gather', () => import('./gather/index.ts')],
  ['talent', () => import('./talent/index.ts')],
  ['automations', () => import('./automations/index.ts')],
  ['whisper', () => import('./whisper/index.ts')],
  ['hearth', () => import('./hearth/index.ts')],
  ['hours', () => import('./hours/index.ts')],
  ['pulse', () => import('./pulse/index.ts')],
  ['hub-control', () => import('./hub-control/index.ts')],
]
console.log(`  Data folder: ${config.dataDir}`)
await decideTalent(core)

for (const [name, load] of modules) {
  if (name === 'talent' && !talentOn(core)) { console.log('  · talent (off)'); continue }
  try {
    const m = await load()
    await m.register(core)
    console.log(`  ✠ ${name}`)
  } catch (e: any) {
    if (e?.code === 'ERR_MODULE_NOT_FOUND' && String(e.message).includes(`/server/${name}/`)) console.log(`  · ${name} (not built yet)`)
    else { console.error(`  ✗ ${name}`, e) }
  }
}

app.all('/api/*', (c) => c.json({ error: 'No such route.' }, 404))

if (existsSync('web/dist/index.html')) {
  app.use('/*', serveStatic({ root: 'web/dist' }))
  app.get('*', serveStatic({ path: 'web/dist/index.html' }))
}

// Before the port opens, so there is no moment when a new hub can be claimed without the code.
armSetupCode(`http://${['0.0.0.0', '::'].includes(config.host) ? '127.0.0.1' : config.host}:${config.port}`)

const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (i) => {
  core.scroll.append({ type: 'hub.started', summary: `Miracle ${config.version} is awake on ${i.address}:${i.port}` })
  console.log(`\n  Miracle is awake: http://${i.address}:${i.port}${config.dev ? '  (dev: every request is you)' : ''}\n`)
})

// Shut down on SIGTERM/SIGINT: stop taking requests, end open streams, detach running errands (they resume on
// the next start), stop plugin processes, then exit. Without this a module's own signal listener kept the
// process alive until systemd's stop timeout killed it.
let stopping = false
async function shutdown(signal: string): Promise<void> {
  if (stopping) return
  stopping = true
  console.log(`\n  Miracle is going to sleep (${signal})`)
  const hardStop = setTimeout(() => process.exit(0), 5000)
  hardStop.unref()
  try { core.scroll.append({ type: 'hub.stopping', summary: `Miracle is going to sleep (${signal}).` }) } catch { /* ignore */ }
  ;(server as any).closeAllConnections?.()
  server.close()
  const steps: Promise<unknown>[] = []
  for (const step of [() => core.services.ophanim?.dispose?.(), () => core.services.host?.close?.()]) {
    try { steps.push(Promise.resolve(step())) } catch { /* ignore */ }
  }
  await Promise.allSettled(steps)
  process.exit(0)
}
process.on('SIGTERM', () => { void shutdown('SIGTERM') })
process.on('SIGINT', () => { void shutdown('SIGINT') })
