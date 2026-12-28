// Sigil agent token routes (you only).
import type { Core } from '../core/core.ts'
import { requireYou } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'

export function registerTokenRoutes(core: Core): void {
  core.app.use('/api/sigil/tokens', requireYou)
  core.app.use('/api/sigil/tokens/*', requireYou)

  core.app.get('/api/sigil/tokens', (c) => c.json(core.sigil.list()))

  core.app.post('/api/sigil/tokens', async (c) => {
    const body = await c.req.json().catch(() => null)
    const id = typeof body?.id === 'string' ? body.id.trim() : ''
    const name = typeof body?.name === 'string' ? body.name.trim() : ''
    if (!id || !name) throw new ToolError('Both id and name are required.', 400)
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(id)) {
      throw new ToolError('Token id must be 1-64 alphanumeric, dot, underscore, or hyphen characters.', 400)
    }
    const secret = core.sigil.issue(id, name)
    core.scroll.append({
      type: 'sigil.token.issued',
      actor: c.get('actor'),
      summary: `Issued agent token ${id} (${name})`,
      data: { id, name },
    })
    return c.json({ secret })
  })

  core.app.delete('/api/sigil/tokens/:id', (c) => {
    const id = c.req.param('id')
    const existing = core.sigil.list().find((t) => t.id === id)
    if (!existing) throw new ToolError(`Unknown token ${id}`, 404)
    core.sigil.revoke(id)
    core.scroll.append({
      type: 'sigil.token.revoked',
      actor: c.get('actor'),
      summary: `Revoked agent token ${id}`,
      data: { id },
    })
    return c.json({ ok: true })
  })
}
