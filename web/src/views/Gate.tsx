// The door: first-run setup and sign-in. Laid out like the panel a schema monk wears: narrow, tall, symmetrical.
import { forget } from '../phone'
import { firstRunAfterSetup } from '../firstrun'
import { useEffect, useState } from 'react'
import { api, type SessionInfo, type TokenRow, type UserInfo } from '../api'
import { cast } from '../aether'
import { go } from '../router'
import { Icon, Script, toll } from '../sigils'
import { plain } from '../skin'
import { ago, attempt, errText, since, useHub } from '../store'
import { Firmament } from './altar/Firmament'
import { SealBones, SealRings } from './altar/Orrery'
import '../hearth.css'

export const ACCENT_COLORS = ['gilt', 'ember', 'rose', 'sage', 'sky', 'plum'] as const

export function Gate({ setup }: { setup: boolean }) {
  const [username, setUsername] = useState('')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const access = useHub((s) => s.access)
  const wantsCode = useHub((s) => s.setupCode) && setup
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError('')
    if (setup && password !== again) { setError('The two passwords differ.'); return }
    setBusy(true)
    try {
      const me = setup ? await api.setup({ username, name: name || username, password, ...(wantsCode ? { code: code.trim() } : {}) }) : await api.login(username, password)
      if (setup) firstRunAfterSetup()
      toll(262); cast({ verb: 'seal', from: '.gate-cross', silent: true })
      useHub.setState({ me, gate: null })
      useHub.getState().enter()
    } catch (err) { setError(errText(err)); setBusy(false) }
  }
  return (
    <div className="gate">
      {/* Behind the door, the Seal turns in its smoke. It quickens while the door is being opened. */}
      {!plain && <div className={`gate-seal ${busy ? 'opening' : ''}`} aria-hidden><Firmament heat={busy ? 1 : 0.5} busy={busy} /><SealRings /><SealBones /></div>}
      <form className={`gate-panel plaque ${error ? 'shake' : ''}`} onSubmit={submit} key={error}>
        <Script text="miracle" size={13} />
        <svg className="gate-cross" viewBox="-30 -44 60 88" width="74" height="108" aria-hidden>
          <path d="M0,-40V40M-18,-20H18M-12,22H12" /><path className="faint" d="M-26,40H26M-20,34H20M-24,-20L-18,-26M24,-20L18,-26" />
        </svg>
        <h1>Miracle</h1>
        <p className="lede">{setup ? 'No one keeps this hub yet. The first to arrive becomes its owner.' : 'Say who you are.'}</p>
        {access && !access.linked && <p className="dim" role="note">Google signed you in as <b>{access.email}</b>, but no account here has that email yet. {setup ? 'It will be tied to the owner you create.' : 'Sign in once with your Miracle password and it will be tied to you; after that, Google alone lets you in.'}</p>}
        <label><span>Username</span><input autoFocus autoComplete="username" autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} required /></label>
        {setup && <label><span>Your name</span><input autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} placeholder={username} /></label>}
        <label><span>Password</span><input type="password" autoComplete={setup ? 'new-password' : 'current-password'} value={password} onChange={(e) => setPassword(e.target.value)} required minLength={setup ? 10 : 1} /></label>
        {setup && <label><span>Once more</span><input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required /></label>}
        {wantsCode && <label><span>Setup code</span><input autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} required /><small className="gate-hint">Proves you are at the hub's own computer. It is printed in the hub's log when it starts, and saved in the data folder as <code>setup-code</code>.</small></label>}
        {error && <p className="red" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{setup ? 'Take up the keys' : 'Enter'}</button>
        {setup && <small>At least ten characters. It is hashed with scrypt and never leaves this machine.</small>}
        <Script text="only you approve the undoable" size={9} />
      </form>
    </div>
  )
}

const ROLE_HINT: Record<string, string> = {
  owner: 'Full stewardship of the hub, including system controls and what cannot be undone.',
  member: 'Your own private notes, Scriptorium shelf, Voice, Epiphany pages, and the shared Hearth.',
  viewer: 'Reads your own and shared items, changes nothing.',
}

async function refreshMeAndHearth() {
  try {
    const me = await api.me()
    useHub.setState({ me })
    useHub.getState().refresh('hearth')
  } catch { /* ignore */ }
}

/** Your own account: profile, password, sessions, sign out. Shown in a drawer from the corner. */
export function Account({ onClose }: { onClose: () => void }) {
  const me = useHub((s) => s.me)
  const u = me?.user
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null)
  const [name, setName] = useState(u?.name ?? me?.actor.name ?? '')
  const [statusText, setStatusText] = useState(u?.statusText ?? '')
  const [color, setColor] = useState<string>(u?.color ?? 'gilt')
  const [current, setCurrent] = useState(''); const [next, setNext] = useState('')
  if (sessions === null) { setSessions([]); api.sessions().then(setSessions).catch(() => {}) }

  const saveQuickProfile = async (e: React.FormEvent) => {
    e.preventDefault()
    if (await attempt(() => api.saveProfile({ name: name.trim(), statusText, color }), 'Profile saved.')) {
      await refreshMeAndHearth()
    }
  }

  return (
    <div className="veil" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="account plaque" role="dialog" aria-label="Your account">
        <header>
          <span className="medallion sm" data-pcolor={color}><span data-own>{(name || u?.username || '?')[0]?.toUpperCase()}</span></span>
          <h2 data-own>{u?.name ?? me?.actor.name}</h2>
          <span className="state">{u?.role ?? 'owner'}</span>
          <div className="spacer" />
          <button className="chip" onClick={() => { onClose(); go('/settings/profile') }}>Full profile & keys</button>
          <button className="ghost icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={16} /></button>
        </header>
        <p className="dim">{ROLE_HINT[u?.role ?? 'owner']}</p>
        {me?.dev ? <p className="dim">Dev mode: every request is the owner, and there is nothing to sign out of.</p> : <>
          {u && (
            <form className="row-form" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 12 }} onSubmit={saveQuickProfile}>
              <input value={name} placeholder="Display name" aria-label="Display name" onChange={(e) => setName(e.target.value)} required />
              <input value={statusText} maxLength={140} placeholder="Hearth status line (optional)" aria-label="Hearth status line" onChange={(e) => setStatusText(e.target.value)} style={{ flex: 2 }} />
              <div className="color-swatches" role="group" aria-label="Your accent colour">
                {ACCENT_COLORS.map((c) => (
                  <button key={c} type="button" className={`color-swatch ${color === c ? 'on' : ''}`} data-pcolor={c} aria-label={c} aria-pressed={color === c} onClick={() => setColor(c)} />
                ))}
              </div>
              <button className="primary">Save</button>
            </form>
          )}
          <h4>Change your password</h4>
          <form className="row-form" onSubmit={async (e) => { e.preventDefault(); if (await attempt(() => api.changePassword(current, next), 'Password changed. Your other sessions were ended.')) { setCurrent(''); setNext('') } }}>
            <input type="password" placeholder="Current" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
            <input type="password" placeholder="New, ten characters or more" autoComplete="new-password" minLength={10} value={next} onChange={(e) => setNext(e.target.value)} required />
            <button className="primary">Change</button>
          </form>
          <h4>Where you are signed in</h4>
          <ul className="rows">{sessions?.map((s) => (
            <li key={s.id} className="row"><div><b>{device(s.agent)}{s.current ? ' · this one' : ''}</b><small>last seen {since(s.lastSeen)} · signed in {ago(s.createdAt)}</small></div>
              {!s.current && <button className="ghost" onClick={async () => { await attempt(() => api.revokeSession(s.id)); setSessions(await api.sessions()) }}>End</button>}</li>
          ))}</ul>
          <button className="ghost" onClick={async () => { forget(); const r = await api.logout().catch(() => null); if (r?.next) location.href = r.next; else location.reload() }}>Sign out</button>
        </>}
      </div>
    </div>
  )
}
const device = (ua: string) => (/iPhone|iPad/.test(ua) ? 'iPhone or iPad' : /Android/.test(ua) ? 'Android' : /Mac OS/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'A browser') + (/Firefox/.test(ua) ? ', Firefox' : /Edg\//.test(ua) ? ', Edge' : /Chrome/.test(ua) ? ', Chrome' : /Safari/.test(ua) ? ', Safari' : '')

/** Self-service profile, personal phone capture keys, password and sessions under Settings → Your profile. */
export function ProfileSection() {
  const me = useHub((s) => s.me)
  const u = me?.user
  const [name, setName] = useState(u?.name ?? me?.actor.name ?? '')
  const [about, setAbout] = useState(u?.about ?? '')
  const [statusText, setStatusText] = useState(u?.statusText ?? '')
  const [color, setColor] = useState<string>(u?.color ?? 'gilt')
  const [tokens, setTokens] = useState<TokenRow[]>([])
  const [tokName, setTokName] = useState('')
  const [secret, setSecret] = useState<string | null>(null)
  const [sessions, setSessions] = useState<SessionInfo[]>([])
  const [current, setCurrent] = useState(''); const [next, setNext] = useState('')

  useEffect(() => {
    setName(u?.name ?? me?.actor.name ?? '')
    setAbout(u?.about ?? '')
    setStatusText(u?.statusText ?? '')
    setColor(u?.color ?? 'gilt')
  }, [u?.name, u?.about, u?.statusText, u?.color])

  const loadTokens = () => { api.myTokens().then(setTokens).catch(() => {}) }
  useEffect(() => {
    loadTokens()
    if (!me?.dev) api.sessions().then(setSessions).catch(() => {})
  }, [me?.dev])

  return (
    <>
      <h2 className="rule"><span>Your profile</span></h2>
      <div className="plaque tokens">
        <p className="dim">{ROLE_HINT[u?.role ?? 'owner']} Your notes, Scriptorium files, Voice conversation, and Epiphany pages are private to you unless you share them.</p>
        {u ? (
          <form className="hearth-compose" style={{ padding: '8px 0 0', marginBottom: 0 }} onSubmit={async (e) => {
            e.preventDefault()
            if (await attempt(() => api.saveProfile({ name: name.trim(), about, statusText, color }), 'Your profile is saved.')) {
              await refreshMeAndHearth()
            }
          }}>
            <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
              <span className="medallion" data-pcolor={color}><span data-own>{(name || u.username)[0]?.toUpperCase()}</span></span>
              <label style={{ flex: 1, minWidth: 180 }}>
                <span>Display name</span>
                <input required value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <label>
                <span>Hearth colour</span>
                <div className="color-swatches" style={{ padding: '6px 0' }}>
                  {ACCENT_COLORS.map((c) => (
                    <button key={c} type="button" className={`color-swatch ${color === c ? 'on' : ''}`} data-pcolor={c} aria-label={c} aria-pressed={color === c} onClick={() => setColor(c)} />
                  ))}
                </div>
              </label>
            </div>
            <label>
              <span>A line about you (shown on the Hearth)</span>
              <input value={about} maxLength={160} placeholder="Night owl, tea drinker, keeper of the garden…" onChange={(e) => setAbout(e.target.value)} />
            </label>
            <label>
              <span>Current household status</span>
              <input value={statusText} maxLength={140} placeholder="At the market — need anything?" onChange={(e) => setStatusText(e.target.value)} />
            </label>
            <div><button className="primary">Save profile</button></div>
          </form>
        ) : (
          <p className="dim">Running in dev mode without a signed-in user record.</p>
        )}
      </div>

      <h2 className="rule"><span>Phone capture keys</span><small>for iOS Shortcuts & quick capture</small></h2>
      <div className="plaque tokens">
        <p className="dim">A personal key lets your phone send thoughts, links, or voice notes to <code>POST /api/capture</code> with an <code>Authorization: Bearer …</code> header—landing straight in your own private Orison notes and daily note.</p>
        <ul className="rows">{tokens.map((t) => (
          <li key={t.id} className={`row ${t.revoked ? 'revoked' : ''}`}>
            <Icon name="key" size={16} />
            <div><b>{t.name}</b><small>{t.id} · {t.lastUsed ? `last used ${since(t.lastUsed)}` : 'never used'}{t.revoked ? ' · revoked' : ''}</small></div>
            {!t.revoked && <button className="ghost" onClick={async () => { await attempt(() => api.revokeMyToken(t.id), 'Key revoked.'); loadTokens() }}>Revoke</button>}
          </li>
        ))}</ul>
        <form className="row-form" onSubmit={async (e) => {
          e.preventDefault()
          const r = await attempt(() => api.createMyToken(tokName.trim()))
          if (r) { setSecret(r.secret); setTokName(''); loadTokens() }
        }}>
          <input placeholder="Device or Shortcut name, e.g. iPhone Share Sheet" value={tokName} onChange={(e) => setTokName(e.target.value)} required />
          <button className="primary">Create capture key</button>
        </form>
        {secret && (
          <div className="secret">
            <code>{secret}</code>
            <button className="ghost" onClick={() => { void navigator.clipboard?.writeText(secret); useHub.getState().toast('Copied.') }}>Copy</button>
            <small>Shown once. Paste it into your Shortcut’s Authorization Bearer header.</small>
          </div>
        )}
      </div>

      {!me?.dev && (
        <>
          <h2 className="rule"><span>Password & devices</span></h2>
          <div className="plaque tokens">
            <form className="row-form" onSubmit={async (e) => { e.preventDefault(); if (await attempt(() => api.changePassword(current, next), 'Password changed. Your other sessions were ended.')) { setCurrent(''); setNext('') } }}>
              <input type="password" placeholder="Current password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
              <input type="password" placeholder="New password (10+ characters)" autoComplete="new-password" minLength={10} value={next} onChange={(e) => setNext(e.target.value)} required />
              <button className="primary">Change password</button>
            </form>
            <ul className="rows" style={{ marginTop: 12 }}>{sessions.map((s) => (
              <li key={s.id} className="row">
                <div><b>{device(s.agent)}{s.current ? ' · this browser' : ''}</b><small>last seen {since(s.lastSeen)} · signed in {ago(s.createdAt)}</small></div>
                {!s.current && <button className="ghost" onClick={async () => { await attempt(() => api.revokeSession(s.id)); setSessions(await api.sessions()) }}>End</button>}
              </li>
            ))}</ul>
          </div>
        </>
      )}
    </>
  )
}

/** Owners only: who may enter, and as what. */
export function Users() {
  const me = useHub((s) => s.me)
  const projects = useHub((s) => s.projects)
  const [list, setList] = useState<UserInfo[] | null>(null)
  const [form, setForm] = useState({ username: '', name: '', role: 'member', password: '', color: 'ember' })
  const [open, setOpen] = useState<string | null>(null)
  const load = () => api.users().then(setList).catch(() => setList([]))
  if (list === null) { setList([]); void load() }
  const patch = async (id: string, b: Parameters<typeof api.patchUser>[1], ok?: string) => { await attempt(() => api.patchUser(id, b), ok); void load(); useHub.getState().refresh('hearth') }
  if (me?.actor.role && me.actor.role !== 'owner') return null
  return (
    <>
      <h2 className="rule"><span>Sigil: people</span></h2>
      <div className="plaque tokens">
        <p className="dim">Each person gets their own private Orison notes, Scriptorium shelf, Voice conversation, and Epiphany pages—plus half of the shared Hearth. Projects and deeper system controls stay hidden unless you share a project below.</p>
        <ul className="rows">{list?.map((u) => (
          <li key={u.id} className={`user ${u.disabled ? 'revoked' : ''}`}>
            <div className="row">
              <span className="medallion sm" data-pcolor={u.color || (u.role === 'owner' ? 'gilt' : 'ember')}>
                <span data-own>{(u.name || u.username)[0]?.toUpperCase()}</span>
              </span>
              <div>
                <b>{u.name}{u.id === me?.user?.id ? ' · you' : ''}</b>
                <small>{u.username} · {u.lastSeen ? `seen ${since(u.lastSeen)}` : 'never signed in'}{u.disabled ? ' · disabled' : ''}{u.trustTailnet && u.tailscaleLogin ? ` · tailnet ${u.tailscaleLogin}` : ''}{u.accessEmail ? ` · Google ${u.accessEmail}` : ''}</small>
              </div>
              <select value={u.role} aria-label={`Role of ${u.name}`} title={ROLE_HINT[u.role]} onChange={(e) => void patch(u.id, { role: e.target.value as UserInfo['role'] })}><option value="owner">owner</option><option value="member">member</option><option value="viewer">viewer</option></select>
              <button className="ghost" onClick={() => setOpen(open === u.id ? null : u.id)} aria-expanded={open === u.id}>{open === u.id ? 'Close' : 'Manage'}</button>
            </div>
            {open === u.id && <UserDetail u={u} self={u.id === me?.user?.id} projects={projects} onPatch={(b, ok) => patch(u.id, b, ok)} onRemove={async () => { if (await attempt(() => api.removeUser(u.id), `${u.name} was removed.`)) { setOpen(null); void load(); useHub.getState().refresh('hearth') } }} />}
          </li>
        ))}</ul>
        <form className="row-form" onSubmit={async (e) => { e.preventDefault(); if (await attempt(() => api.addUser({ ...form, name: form.name || form.username }), `${form.name || form.username} can sign in now.`)) { setForm({ username: '', name: '', role: 'member', password: '', color: 'ember' }); void load(); useHub.getState().refresh('hearth') } }}>
          <input placeholder="Username" autoCapitalize="none" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} required />
          <input placeholder="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} aria-label="Role"><option value="member">member</option><option value="viewer">viewer</option><option value="owner">owner</option></select>
          <input type="password" placeholder="First password, ten or more" minLength={10} autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required />
          <button className="primary">Add a person</button>
        </form>
      </div>
    </>
  )
}

function UserDetail({ u, self, projects, onPatch, onRemove }: { u: UserInfo; self: boolean; projects: import('../api').Project[]; onPatch: (b: Parameters<typeof api.patchUser>[1], ok?: string) => Promise<void>; onRemove: () => void }) {
  const [name, setName] = useState(u.name)
  const [about, setAbout] = useState(u.about ?? '')
  const [color, setColor] = useState(u.color ?? (u.role === 'owner' ? 'gilt' : 'ember'))
  const [pw, setPw] = useState(''); const [login, setLogin] = useState(u.tailscaleLogin ?? ''); const [email, setEmail] = useState(u.accessEmail ?? '')

  const toggleProject = async (p: import('../api').Project) => {
    const cur = p.members ?? []
    const next = cur.includes(u.username) ? cur.filter((x) => x !== u.username) : [...cur, u.username]
    if (await attempt(() => api.setProject(p.id, { members: next }), next.includes(u.username) ? `Shared ${p.name} with ${u.name}.` : `Unshared ${p.name} from ${u.name}.`)) {
      useHub.getState().refresh('projects')
    }
  }

  return (
    <div className="user-detail">
      <form className="row-form" style={{ flexWrap: 'wrap' }} onSubmit={(e) => { e.preventDefault(); void onPatch({ name: name.trim(), about, color }, 'Saved.') }}>
        <input placeholder="Display name" value={name} onChange={(e) => setName(e.target.value)} required />
        <input placeholder="About / motto" value={about} onChange={(e) => setAbout(e.target.value)} style={{ flex: 2 }} />
        <div className="color-swatches">
          {ACCENT_COLORS.map((c) => (
            <button key={c} type="button" className={`color-swatch ${color === c ? 'on' : ''}`} data-pcolor={c} aria-label={c} onClick={() => setColor(c)} />
          ))}
        </div>
        <button>Save profile</button>
      </form>
      {u.role !== 'owner' && projects.length > 0 && (
        <div className="row-form" style={{ flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          <small style={{ width: '100%' }}>Shared projects (by default, projects and coding errands stay private to owners):</small>
          {projects.map((p) => {
            const shared = (p.members ?? []).includes(u.username)
            return (
              <button key={p.id} type="button" className={`chip ${shared ? 'lit' : ''}`} onClick={() => void toggleProject(p)}>
                <Icon name={shared ? 'check' : 'plus'} size={12} /> <span data-own>{p.name}</span>
              </button>
            )
          })}
        </div>
      )}
      <form className="row-form" onSubmit={(e) => { e.preventDefault(); void onPatch({ password: pw }, 'New password set. Their sessions were ended.').then(() => setPw('')) }}>
        <input type="password" placeholder="Set a new password" minLength={10} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} required /><button>Set password</button>
      </form>
      <form className="row-form" onSubmit={(e) => { e.preventDefault(); void onPatch({ tailscaleLogin: login || null, trustTailnet: !!login }, login ? 'That Tailscale login now signs them in.' : 'Tailscale sign-in turned off.') }}>
        <input placeholder="Tailscale login, e.g. you@github" value={login} onChange={(e) => setLogin(e.target.value)} /><button>{login ? 'Trust this login' : 'Turn off'}</button>
        <small>Signs them in with no password when they arrive through the tailnet device. Any program running on the hub's own machine could claim this login, so it is off unless you turn it on.</small>
      </form>
      <form className="row-form" onSubmit={(e) => { e.preventDefault(); void onPatch({ accessEmail: email.trim() || null }, email.trim() ? 'That Google account now signs them in through Cloudflare.' : 'Google sign-in removed.') }}>
        <input type="email" placeholder="Google email, e.g. them@gmail.com" autoCapitalize="none" value={email} onChange={(e) => setEmail(e.target.value)} /><button>{email.trim() ? 'Tie this Google account' : 'Remove'}</button>
        <small>When Miracle is opened through Cloudflare Access, the Google account Cloudflare signed in names the Miracle account. Add the same email to the Access policy in Cloudflare too, or Cloudflare will not let them reach the door.</small>
      </form>
      {!self && <div className="row-form">
        <button onClick={() => void onPatch({ disabled: !u.disabled }, u.disabled ? 'Enabled.' : 'Disabled, and signed out everywhere.')}>{u.disabled ? 'Enable' : 'Disable'}</button>
        <button className="ghost red" onClick={onRemove}>Remove</button>
      </div>}
    </div>
  )
}
