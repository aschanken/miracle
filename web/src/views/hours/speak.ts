// Reading an entry written the way a person would say it: "Dinner at Rosa's fri 7pm", "Dentist tomorrow 2-3",
// "Trash night every tuesday", "Cabin dec 27 to jan 2". No model: it is a handful of patterns, so it answers as
// you type and never guesses wildly. Whatever it does not understand stays in the title.
import type { HoursRepeat } from '../../api'
import { addDays, dateOf, today, weekday, ymd } from './dates'

export interface Heard {
  title: string
  /** the day it falls on, when one was said */
  day?: string
  /** last day, for "dec 27 to jan 2" */
  until?: string
  /** minutes past midnight */
  start?: number
  end?: number
  allDay?: boolean
  repeat?: HoursRepeat
  location?: string
  /** the words that were understood, to show back: ["Friday", "7 PM"] */
  heard: string[]
}

const WD = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const WD_RE = '(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:s|nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)'
const MO = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const MO_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)'
const BY = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const
const wdIndex = (s: string) => WD.findIndex((w) => w.startsWith(s.slice(0, 3).toLowerCase()))
const moIndex = (s: string) => MO.indexOf(s.slice(0, 3).toLowerCase())

/** "7", "7pm", "7:30 pm", "19:00", "noon" → minutes; `lean` is am/pm to assume when none is said. */
function minutes(h: string, m: string | undefined, ap: string | undefined, lean?: 'a' | 'p'): number | undefined {
  let hour = +h; const min = m ? +m : 0
  if (hour > 24 || min > 59) return undefined
  const half = (ap ?? '').toLowerCase()[0] as 'a' | 'p' | undefined
  if (half) { if (hour > 12) return undefined; hour = (hour % 12) + (half === 'p' ? 12 : 0) }
  else if (hour <= 12 && !m && !lean) return undefined // a bare "7" is not a time
  else if (hour < 12 && lean === 'p') hour += 12
  else if (hour === 12 && lean === 'a') hour = 0
  else if (!lean && hour >= 1 && hour <= 6) hour += 12 // "2:30" with nothing else said is the afternoon
  return hour * 60 + min
}

export function hear(text: string, from = today()): Heard {
  const out: Heard = { title: text, heard: [] }
  let rest = ` ${text} `
  const take = (re: RegExp, f: (m: RegExpMatchArray) => boolean | void) => {
    const m = rest.match(re)
    if (m && f(m) !== false) rest = rest.replace(m[0], ' ')
  }
  const T = '(\\d{1,2})(?::(\\d{2}))?\\s*(a\\.?m\\.?|p\\.?m\\.?|a|p)?'

  // repeats
  take(new RegExp(`\\s(?:every|each)\\s+(other\\s+)?${WD_RE}s?(?=\\W)`, 'i'), (m) => { const i = wdIndex(m[2]); out.repeat = { freq: 'weekly', byDay: [BY[i]], ...(m[1] ? { interval: 2 } : {}) }; if (!out.day) out.day = nextWeekday(from, i, true); out.heard.push(`Every ${m[1] ? 'other ' : ''}${cap(WD[i])}`) })
  take(/\s(?:every\s+(other\s+)?(day|week|month|year)|(daily|weekly|monthly|yearly|annually))(?=\W)/i, (m) => {
    const word = (m[2] ?? m[3]).toLowerCase()
    const freq = word.startsWith('da') ? 'daily' : word.startsWith('w') ? 'weekly' : word.startsWith('m') ? 'monthly' : 'yearly'
    out.repeat = { freq, ...(m[1] ? { interval: 2 } : {}) }; out.heard.push(m[1] ? `Every other ${word}` : cap(freq))
  })
  take(/\s(?:on\s+)?weekdays(?=\W)/i, () => { out.repeat = { freq: 'weekly', byDay: ['MO', 'TU', 'WE', 'TH', 'FR'] }; out.heard.push('Weekdays') })

  // days
  let lean: 'a' | 'p' | undefined
  const setDay = (d: string, label?: string) => { out.day = d; if (label) out.heard.push(label) }
  take(new RegExp(`\\s(?:from\\s+)?${MO_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:-|–|to|through|thru|until)\\s*(?:${MO_RE}\\.?\\s+)?(\\d{1,2})(?:st|nd|rd|th)?(?=\\W)`, 'i'), (m) => {
    const a = monthDay(from, moIndex(m[1]), +m[2]); if (!a) return false
    const b = monthDay(a, m[3] ? moIndex(m[3]) : moIndex(m[1]), +m[4]); if (!b || b < a) return false
    out.day = a; out.until = b; out.allDay = true; out.heard.push(`${label(a)} to ${label(b)}`)
  })
  take(/\s(today|tonight|tomorrow|tmrw|tmw)(?=\W)/i, (m) => { const w = m[1].toLowerCase(); setDay(w.startsWith('t') && w !== 'today' && w !== 'tonight' ? addDays(from, 1) : from, w === 'tonight' ? 'Tonight' : w === 'today' ? 'Today' : 'Tomorrow'); if (w === 'tonight') lean = 'p' })
  if (!out.day || out.repeat) take(new RegExp(`\\s(?:on\\s+)?(next\\s+|this\\s+)?${WD_RE}(?=\\W)`, 'i'), (m) => { if (out.repeat?.byDay && out.day) return false; const i = wdIndex(m[2]); let d = nextWeekday(from, i, false); if (/next/i.test(m[1] ?? '') && d < addDays(from, 7 - ((weekday(from) + 6) % 7))) d = addDays(d, 7); setDay(d, cap(WD[i])) })
  if (!out.day) take(new RegExp(`\\s(?:on\\s+)?${MO_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?(?=\\W)`, 'i'), (m) => { const d = monthDay(from, moIndex(m[1]), +m[2], m[3] ? +m[3] : undefined); if (!d) return false; setDay(d, label(d)) })
  if (!out.day) take(new RegExp(`\\s(?:on\\s+)?(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)\\s+(?:of\\s+)?${MO_RE}(?=\\W)`, 'i'), (m) => { const d = monthDay(from, moIndex(m[2]), +m[1]); if (!d) return false; setDay(d, label(d)) })
  if (!out.day) take(/\s(?:on\s+)?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?=\W)/, (m) => { const d = monthDay(from, +m[1] - 1, +m[2], m[3] ? (+m[3] < 100 ? 2000 + +m[3] : +m[3]) : undefined); if (!d) return false; setDay(d, label(d)) })
  take(/\sin\s+(\d{1,2})\s+(day|week)s?(?=\W)/i, (m) => { if (out.day) return false; const d = addDays(from, +m[1] * (m[2].toLowerCase() === 'week' ? 7 : 1)); setDay(d, label(d)) })

  // times
  take(/\s(?:all[\s-]day)(?=\W)/i, () => { out.allDay = true; out.heard.push('All day') })
  take(/\s(?:at\s+)?(noon|midday|midnight)(?=\W)/i, (m) => { out.start = m[1].toLowerCase() === 'midnight' ? 0 : 720; out.heard.push(cap(m[1])) })
  if (out.start === undefined) take(new RegExp(`\\s(?:from\\s+|at\\s+)?${T}\\s*(?:-|–|to|until|till)\\s*${T}(?=\\W)`, 'i'), (m) => {
    const apB = m[6], apA = m[3] ?? (apB && +m[1] <= +m[4] ? apB : undefined)
    if (!apA && !apB && !m[2] && !m[5]) return false // "2-3" alone could be anything; needs am/pm or a colon
    const a = minutes(m[1], m[2], apA, apA ? undefined : (apB ? (/^p/i.test(apB) && +m[1] > +m[4] ? 'a' : 'p') : lean) ?? 'p')
    let b = minutes(m[4], m[5], apB, apB ? undefined : a !== undefined && a >= 720 ? 'p' : 'a')
    if (a === undefined || b === undefined) return false
    if (b <= a) b += b + 720 > a && b + 720 <= 1440 ? 720 : 0
    if (b <= a) return false
    out.start = a; out.end = b
  })
  if (out.start === undefined) take(new RegExp(`\\s(?:at|@)\\s+${T}(?=\\W)`, 'i'), (m) => { const a = minutes(m[1], m[2], m[3], m[3] ? undefined : lean ?? (+m[1] >= 7 && +m[1] < 12 ? 'a' : 'p')); if (a === undefined) return false; out.start = a })
  if (out.start === undefined) take(new RegExp(`\\s(\\d{1,2})(?::(\\d{2}))?\\s*(a\\.?m\\.?|p\\.?m\\.?|a|p)(?=\\W)`, 'i'), (m) => { const a = minutes(m[1], m[2], m[3]); if (a === undefined) return false; out.start = a })
  if (out.start === undefined) take(/\s(\d{1,2}):(\d{2})(?=\W)/, (m) => { const a = minutes(m[1], m[2], undefined, lean); if (a === undefined) return false; out.start = a })
  take(/\sfor\s+(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours|m|min|mins|minutes)(?=\W)/i, (m) => { if (out.start === undefined) return false; out.end = out.start + Math.round(+m[1] * (/^h/i.test(m[2]) ? 60 : 1)) })
  // a place: "@ Rosa's" or a trailing "at Rosa's"
  take(/\s@\s*([^@]+?)\s*$/, (m) => { out.location = m[1].trim() })

  if (out.start !== undefined) {
    out.allDay = false
    if (out.end === undefined) out.end = out.start + 60
    // a time that has already gone by today, with no day said, means tomorrow
    if (!out.day && !out.repeat) { const now = new Date(); if (ymd(now) === from && out.start < now.getHours() * 60 + now.getMinutes() - 5) { out.day = addDays(from, 1); out.heard.unshift('Tomorrow') } }
  }
  out.title = rest.replace(/\s+/g, ' ').replace(/\s+(on|at|from|in)\s*$/i, '').trim()
  if (out.title) out.title = out.title[0].toUpperCase() + out.title.slice(1)
  return out
}

const cap = (s: string) => s[0].toUpperCase() + s.slice(1)
const label = (d: string) => dateOf(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
/** The next day with this weekday; today counts unless `strict`… then today still counts for a repeat's first day. */
function nextWeekday(from: string, wd: number, _first: boolean): string {
  const ahead = (wd - weekday(from) + 7) % 7
  return addDays(from, ahead)
}
/** The next time this month and day comes round, on or after `from`. */
function monthDay(from: string, month: number, day: number, year?: number): string | undefined {
  if (month < 0 || month > 11 || day < 1 || day > 31) return undefined
  const y = year ?? +from.slice(0, 4)
  const make = (yy: number) => { const d = new Date(yy, month, day); return d.getMonth() === month ? ymd(d) : undefined }
  const d = make(y)
  if (!d) return undefined
  return !year && d < from ? make(y + 1) : d
}
