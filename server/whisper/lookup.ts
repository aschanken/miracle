// Quick lookup for a short note or selected phrase.
// Uses Wikipedia's REST summary API and, for film or TV-looking titles, a Wikipedia search
// restricted to film/TV pages plus a constructed IMDb search link (never scrapes IMDb).
// Public fetches only (hostLooksPublic + DNS check on every redirect hop), 5s timeout, 24h in-memory cache, zero model calls.
import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { hostLooksPublic, isPrivateAddress } from '../gather/index.ts'

export interface LookupLink {
  title: string
  url: string
  source: string
}

export interface LookupResult {
  summary: string
  links: LookupLink[]
}

export interface LookupHint {
  noteTitle?: string
  noteTags?: string[]
  noteBody?: string
  lang?: string
}

export interface LookupOpts {
  fetch?: typeof fetch
  lookup?: (host: string) => Promise<string[]>
  timeoutMs?: number
  cacheTtlMs?: number
  now?: () => number
}

const DEFAULT_TIMEOUT_MS = 5_000
const DEFAULT_CACHE_TTL_MS = 24 * 60 * 60_000
const MAX_CACHE_ENTRIES = 500
const MAX_RESPONSE_BYTES = 512 * 1024

const FILM_CUE_RE = /\b(film|films|movie|movies|cinema|series|tv|television|show|shows|season|episode|miniseries|documentary|anime|watch|watching|watched|watchlist|director|directed|imdb|letterboxd|netflix|hbo)\b/i
const TV_CUE_RE = /\b(tv|television|series|show|shows|season|episode|miniseries|sitcom|anime)\b/i
const YEAR_OR_MEDIA_PAREN_RE = /\((?:19\d{2}|20\d{2}|film|movie|tv series|television series|miniseries|documentary)\)\s*$/i
const SUMMARY_MEDIA_RE = /\b(film|movie|motion picture|television series|tv series|miniseries|sitcom|documentary film|animated series|directed by|starring)\b/i
const FILM_TAG_SET = new Set(['film', 'films', 'movie', 'movies', 'cinema', 'tv', 'television', 'show', 'shows', 'watch', 'watchlist', 'series', 'anime'])

interface WikiSummary {
  type?: string
  title?: string
  description?: string
  extract?: string
  content_urls?: { desktop?: { page?: string } }
}

function cleanQuery(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#+\s*/gm, '')
    .replace(/^>\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .trim()
    .slice(0, 200)
}

/** Strip conversational media prefixes/suffixes ("watch Inception", "Dune movie") for cleaner title lookups and IMDb links. */
export function normalizeMediaTitle(query: string): string {
  let t = query.trim()
  t = t.replace(/^(?:watch|watching|watched|see|movie|film|tv|show|series)\s*[:\-–—]?\s+/i, '')
  t = t.replace(/\s+(?:movie|film|tv\s+show|tv\s+series|series|show)$/i, '')
  t = t.replace(/\s*\((?:19\d{2}|20\d{2}|film|movie|tv series|television series|miniseries)\)\s*$/i, '')
  return t.trim() || query.trim()
}

export function looksLikeFilmOrTv(query: string, hint: LookupHint = {}, summary?: WikiSummary): boolean {
  if (YEAR_OR_MEDIA_PAREN_RE.test(query) || FILM_CUE_RE.test(query)) return true
  if (hint.noteTags?.some((t) => FILM_TAG_SET.has(t.toLowerCase()))) return true
  if (hint.noteTitle && FILM_CUE_RE.test(hint.noteTitle)) return true
  if (summary) {
    const desc = String(summary.description ?? '')
    const ext = String(summary.extract ?? '')
    if (SUMMARY_MEDIA_RE.test(desc) || SUMMARY_MEDIA_RE.test(ext.slice(0, 350))) return true
  }
  return false
}

export function extractQueryFromNote(title: string, body: string): string {
  const lines = body
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('>') && !/^!?\[[^\]]*\]\(\/api\/notes\/files\//.test(l) && !/^@[\w:-]+$/.test(l))
  const first = lines[0] ?? ''
  const cleanedBody = cleanQuery(first)
  if (cleanedBody) return cleanedBody
  return cleanQuery(title)
}

export function createLookup(opts: LookupOpts = {}) {
  const doFetch = opts.fetch ?? fetch
  const resolveHost = opts.lookup ?? (async (host: string) => (await dnsLookup(host, { all: true })).map((a) => a.address))
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const cacheTtlMs = opts.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
  const nowFn = opts.now ?? (() => Date.now())

  const cache = new Map<string, { expiresAt: number; value: LookupResult }>()

  async function fetchPublicJson(rawUrl: string): Promise<any | undefined> {
    let url = rawUrl
    for (let hop = 0; hop < 4; hop++) {
      let u: URL
      try {
        u = new URL(url)
      } catch {
        return undefined
      }
      if (!/^https?:$/.test(u.protocol) || u.username || u.password || !hostLooksPublic(u.hostname)) {
        return undefined
      }
      const hostBare = u.hostname.replace(/^\[|\]$/g, '')
      if (!isIP(hostBare)) {
        const addrs = await resolveHost(hostBare).catch(() => [] as string[])
        if (!addrs.length || addrs.some(isPrivateAddress)) return undefined
      }
      let res: Response
      try {
        res = await doFetch(u.toString(), {
          redirect: 'manual',
          headers: {
            accept: 'application/json',
            'user-agent': 'Miracle-lookup/1 (personal note quick lookup)',
          },
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch {
        return undefined
      }
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location')
        await res.body?.cancel().catch(() => {})
        if (!loc) return undefined
        try {
          url = new URL(loc, u).toString()
        } catch {
          return undefined
        }
        continue
      }
      if (!res.ok) return undefined
      const buf = Buffer.from(await res.arrayBuffer())
      try {
        return JSON.parse(buf.subarray(0, MAX_RESPONSE_BYTES).toString('utf8'))
      } catch {
        return undefined
      }
    }
    return undefined
  }

  async function wikiRestSummary(title: string, lang: string): Promise<WikiSummary | undefined> {
    const slug = title.trim().replace(/\s+/g, '_')
    if (!slug) return undefined
    const url = `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(slug)}`
    const j = await fetchPublicJson(url)
    if (!j || typeof j !== 'object' || typeof j.title !== 'string') return undefined
    return j as WikiSummary
  }

  async function wikiSearch(srsearch: string, lang: string, limit = 3): Promise<{ title: string; url: string }[]> {
    const url = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(srsearch)}&srlimit=${limit}&format=json`
    const j = await fetchPublicJson(url)
    const rows = Array.isArray(j?.query?.search) ? j.query.search : []
    return rows
      .filter((r: any) => typeof r?.title === 'string' && r.title.trim())
      .map((r: any) => {
        const t = String(r.title).trim()
        return {
          title: t,
          url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(t.replace(/ /g, '_'))}`,
        }
      })
  }

  function wikiPageUrl(summary: WikiSummary, lang: string): string {
    const desktop = summary.content_urls?.desktop?.page
    if (typeof desktop === 'string' && desktop.startsWith('http')) return desktop
    return `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(String(summary.title ?? '').replace(/ /g, '_'))}`
  }

  async function lookup(rawQuery: string, hint: LookupHint = {}): Promise<LookupResult> {
    const query = cleanQuery(rawQuery)
    if (!query) return { summary: '', links: [] }
    const lang = /^[a-z]{2,3}$/.test(hint.lang ?? '') ? hint.lang! : 'en'
    const mediaHint = looksLikeFilmOrTv(query, hint)
    const cacheKey = `${lang}\0${mediaHint ? '1' : '0'}\0${query.toLowerCase()}`

    const nowMs = nowFn()
    const cached = cache.get(cacheKey)
    if (cached && cached.expiresAt > nowMs) {
      return { summary: cached.value.summary, links: cached.value.links.map((l) => ({ ...l })) }
    }

    const mediaTitle = normalizeMediaTitle(query)
    const links: LookupLink[] = []
    const seenUrls = new Set<string>()
    const addLink = (link: LookupLink) => {
      if (!link.url || seenUrls.has(link.url)) return
      seenUrls.add(link.url)
      links.push(link)
    }

    // 1. Primary Wikipedia REST summary lookup
    let primary = await wikiRestSummary(mediaTitle, lang)
    if (!primary && mediaTitle.toLowerCase() !== query.toLowerCase()) {
      primary = await wikiRestSummary(query, lang)
    }
    if (!primary) {
      const hits = await wikiSearch(mediaTitle, lang, 3)
      if (hits.length > 0) {
        primary = await wikiRestSummary(hits[0].title, lang)
      }
    }

    let summaryText = typeof primary?.extract === 'string' ? primary.extract.trim() : ''
    const isFilmOrTv = mediaHint || looksLikeFilmOrTv(query, hint, primary)

    // 2. For film/TV-looking titles: Wikipedia search restricted to film (or TV) pages + IMDb search link (no scraping)
    if (isFilmOrTv) {
      let mediaHits = await wikiSearch(`${mediaTitle} hastemplate:"Infobox film"`, lang, 3)
      if (!mediaHits.length && TV_CUE_RE.test(`${query} ${hint.noteTitle ?? ''} ${(hint.noteTags ?? []).join(' ')}`)) {
        mediaHits = await wikiSearch(`${mediaTitle} hastemplate:"Infobox television"`, lang, 3)
      }
      // If primary was missing or only a disambiguation page, upgrade the summary from the top film hit.
      if (mediaHits.length > 0 && (!primary || primary.type === 'disambiguation' || !summaryText)) {
        const filmSummary = await wikiRestSummary(mediaHits[0].title, lang)
        if (filmSummary?.extract) {
          primary = filmSummary
          summaryText = filmSummary.extract.trim()
        }
      }
      if (primary?.title) {
        addLink({ title: primary.title, url: wikiPageUrl(primary, lang), source: 'wikipedia' })
      }
      for (const hit of mediaHits) {
        addLink({ title: hit.title, url: hit.url, source: 'wikipedia-film' })
      }
      addLink({
        title: `Search IMDb for "${mediaTitle}"`,
        url: `https://www.imdb.com/find/?q=${encodeURIComponent(mediaTitle)}`,
        source: 'imdb',
      })
    } else if (primary?.title) {
      addLink({ title: primary.title, url: wikiPageUrl(primary, lang), source: 'wikipedia' })
    }

    const result: LookupResult = { summary: summaryText, links }

    // Evict expired or oldest entries to keep cache bounded
    if (cache.size >= MAX_CACHE_ENTRIES) {
      for (const [k, v] of cache) {
        if (v.expiresAt <= nowMs) cache.delete(k)
      }
      if (cache.size >= MAX_CACHE_ENTRIES) {
        const firstKey = cache.keys().next().value
        if (firstKey !== undefined) cache.delete(firstKey)
      }
    }
    cache.set(cacheKey, { expiresAt: nowMs + cacheTtlMs, value: result })
    return { summary: result.summary, links: result.links.map((l) => ({ ...l })) }
  }

  return {
    lookup,
    clearCache: () => cache.clear(),
  }
}
