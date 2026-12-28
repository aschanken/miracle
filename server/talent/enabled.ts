// Talent is a separate app that not everyone has. Whether this hub uses it is settled once, at start, before the
// modules load; with it off nothing of Talent's is registered, listed or called.
import type { Core } from '../core/core.ts'

/** True unless the hub decided otherwise at start (a module registered on its own, as in tests, has Talent). */
export const talentOn = (core: Core): boolean => core.services.talentOn !== false

/** Scroll lines that only a hub which has used Talent (or found it before) can hold. */
function usedBefore(core: Core): boolean {
  return Boolean(core.db.prepare(
    `SELECT 1 FROM scroll WHERE type LIKE 'talent.%' OR type LIKE 'circuit.%' OR type = 'note.sharpened'
       OR (type = 'gather.done' AND json_extract(data, '$.talent') IS NOT NULL) LIMIT 1`,
  ).get())
}

async function answers(base: string, doFetch: typeof fetch, timeoutMs: number): Promise<boolean> {
  try {
    const r = await doFetch(`${base.replace(/\/+$/, '')}/api/health`, { signal: AbortSignal.timeout(timeoutMs) })
    // Something else may be on that port: Talent's health says `ok`.
    return typeof ((await r.json()) as any)?.ok === 'boolean'
  } catch { return false }
}

/** Define `talent.enabled` and fix its value for this run. */
export async function decideTalent(core: Core, opts: { env?: NodeJS.ProcessEnv; fetch?: typeof fetch; timeoutMs?: number } = {}): Promise<boolean> {
  const env = opts.env ?? process.env
  const chosen = Boolean(core.db.prepare("SELECT 1 FROM settings WHERE key = 'talent.enabled'").get())
  let found = Boolean(env.TALENT_URL?.trim()) || usedBefore(core)
  // Once the owner has chosen there is nothing to find out, and an "off" hub must not call Talent.
  if (!found && !chosen && core.config.talentUrl && await answers(core.config.talentUrl, opts.fetch ?? fetch, opts.timeoutMs ?? 1000)) {
    found = true
    // Remembered, so that a start where Talent is slower than Miracle does not switch it off.
    core.scroll.append({ type: 'talent.detected', summary: 'Miracle found Talent on this computer and turned its Talent features on.' })
  }
  core.settings.define({ key: 'talent.enabled', group: 'hub', label: 'Use Talent', description: 'Talent is a separate app for research, studios and a team of agents. Off: Miracle shows none of it and never calls it. Restart Miracle after changing this.', type: 'boolean', default: found })
  const on = core.settings.get<boolean>('talent.enabled')
  core.services.talentOn = on
  return on
}
