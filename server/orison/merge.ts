// Pure line-based three-way merge for Orison notes. Zero external dependencies.

export interface MergeConflict {
  base?: string
  mine: string
  theirs: string
}

export interface MergeResult {
  merged: string
  conflicts: MergeConflict[]
}

interface Edit {
  /** inclusive start line index in base */
  bStart: number
  /** exclusive end line index in base (equals bStart for pure insertion) */
  bEnd: number
  /** replacement lines */
  lines: string[]
}

type DiffOp =
  | { kind: 'eq'; aIdx: number }
  | { kind: 'del'; aIdx: number }
  | { kind: 'ins'; aIdx: number; line: string }

const MAX_EDIT_DISTANCE = 2000

function normalizeLines(text: string): string[] {
  return text.replace(/\r\n/g, '\n').split('\n')
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

/**
 * Myers O(ND) shortest edit script between `base` and `target`, returned as
 * sorted, non-overlapping coalesced edit hunks anchored on `base` line indices.
 */
function diffLines(base: string[], target: string[]): Edit[] {
  let p = 0
  while (p < base.length && p < target.length && base[p] === target[p]) p++

  let s = 0
  while (
    s < base.length - p &&
    s < target.length - p &&
    base[base.length - 1 - s] === target[target.length - 1 - s]
  ) {
    s++
  }

  const aMid = base.slice(p, base.length - s)
  const bMid = target.slice(p, target.length - s)
  const n = aMid.length
  const m = bMid.length

  if (n === 0 && m === 0) return []
  if (n === 0 || m === 0) {
    return [{ bStart: p, bEnd: p + n, lines: bMid }]
  }

  const max = n + m
  const limit = Math.min(max, MAX_EDIT_DISTANCE)
  const offset = limit
  const v = new Int32Array(2 * limit + 1)
  const trace: Int32Array[] = []

  for (let d = 0; d <= limit; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x: number
      if (d === 0) {
        x = 0
      } else if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1]
      } else {
        x = v[offset + k - 1] + 1
      }
      let y = x - k
      while (x < n && y < m && aMid[x] === bMid[y]) {
        x++
        y++
      }
      v[offset + k] = x
      if (x >= n && y >= m) {
        return backtrackEdits(trace, d, p, aMid, bMid)
      }
    }
    trace.push(v.slice(offset - d, offset + d + 1))
  }

  // Fallback for huge completely rewritten notes: treat middle span as one edit.
  return [{ bStart: p, bEnd: p + n, lines: bMid }]
}

function backtrackEdits(
  trace: Int32Array[],
  finalD: number,
  prefixLen: number,
  aMid: string[],
  bMid: string[],
): Edit[] {
  const revOps: DiffOp[] = []
  let x = aMid.length
  let y = bMid.length

  for (let d = finalD; d >= 1; d--) {
    const prev = trace[d - 1]
    const prevOffset = d - 1
    const k = x - y
    const prevK =
      k === -d || (k !== d && prev[prevOffset + k - 1] < prev[prevOffset + k + 1])
        ? k + 1
        : k - 1
    const prevX = prev[prevOffset + prevK]
    const prevY = prevX - prevK
    const midX = prevK === k + 1 ? prevX : prevX + 1
    const midY = prevK === k + 1 ? prevY + 1 : prevY

    while (x > midX && y > midY) {
      x--
      y--
      revOps.push({ kind: 'eq', aIdx: x })
    }

    if (prevK === k + 1) {
      revOps.push({ kind: 'ins', aIdx: prevX, line: bMid[prevY] })
    } else {
      revOps.push({ kind: 'del', aIdx: prevX })
    }
    x = prevX
    y = prevY
  }

  while (x > 0 && y > 0) {
    x--
    y--
    revOps.push({ kind: 'eq', aIdx: x })
  }

  const edits: Edit[] = []
  let cur: Edit | null = null
  for (let i = revOps.length - 1; i >= 0; i--) {
    const op = revOps[i]
    if (op.kind === 'eq') {
      cur = null
    } else if (op.kind === 'del') {
      if (!cur) {
        cur = { bStart: prefixLen + op.aIdx, bEnd: prefixLen + op.aIdx + 1, lines: [] }
        edits.push(cur)
      } else {
        cur.bEnd = prefixLen + op.aIdx + 1
      }
    } else {
      if (!cur) {
        cur = { bStart: prefixLen + op.aIdx, bEnd: prefixLen + op.aIdx, lines: [op.line] }
        edits.push(cur)
      } else {
        cur.lines.push(op.line)
      }
    }
  }
  return edits
}

function hunksOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  const aIns = aStart === aEnd
  const bIns = bStart === bEnd
  if (aIns && bIns) return aStart === bStart
  if (aIns) return aStart > bStart && aStart < bEnd
  if (bIns) return bStart > aStart && bStart < aEnd
  return aStart < bEnd && bStart < aEnd
}

function compareHunkStart(a: Edit, b: Edit): number {
  if (a.bStart !== b.bStart) return a.bStart - b.bStart
  const aIns = a.bStart === a.bEnd ? 0 : 1
  const bIns = b.bStart === b.bEnd ? 0 : 1
  return aIns - bIns
}

function applyHunksToRegion(base: string[], rStart: number, rEnd: number, hunks: Edit[]): string[] {
  const out: string[] = []
  let pos = rStart
  for (const h of hunks) {
    while (pos < h.bStart) out.push(base[pos++])
    out.push(...h.lines)
    pos = h.bEnd
  }
  while (pos < rEnd) out.push(base[pos++])
  return out
}

/**
 * Line-based three-way merge of `mine` and `theirs` against a common `base`.
 * Non-overlapping edits and identical edits merge cleanly; conflicting regions
 * are emitted with standard conflict markers and listed in `conflicts`.
 */
export function mergeThreeWay(baseText: string, mineText: string, theirsText: string): MergeResult {
  const base = normalizeLines(baseText)
  const mine = normalizeLines(mineText)
  const theirs = normalizeLines(theirsText)

  if (arraysEqual(mine, theirs)) return { merged: mine.join('\n'), conflicts: [] }
  if (arraysEqual(base, mine)) return { merged: theirs.join('\n'), conflicts: [] }
  if (arraysEqual(base, theirs)) return { merged: mine.join('\n'), conflicts: [] }

  const mineEdits = diffLines(base, mine)
  const theirsEdits = diffLines(base, theirs)

  const out: string[] = []
  const conflicts: MergeConflict[] = []
  let mi = 0
  let ti = 0
  let cursor = 0

  while (mi < mineEdits.length || ti < theirsEdits.length) {
    const mGroup: Edit[] = []
    const tGroup: Edit[] = []
    let rStart: number
    let rEnd: number

    const pickMine =
      ti >= theirsEdits.length ||
      (mi < mineEdits.length && compareHunkStart(mineEdits[mi], theirsEdits[ti]) <= 0)

    if (pickMine) {
      const first = mineEdits[mi++]
      mGroup.push(first)
      rStart = first.bStart
      rEnd = first.bEnd
    } else {
      const first = theirsEdits[ti++]
      tGroup.push(first)
      rStart = first.bStart
      rEnd = first.bEnd
    }

    // Pull in any transitively overlapping hunks from either side.
    let grew = true
    while (grew) {
      grew = false
      while (mi < mineEdits.length && hunksOverlap(rStart, rEnd, mineEdits[mi].bStart, mineEdits[mi].bEnd)) {
        const h = mineEdits[mi++]
        mGroup.push(h)
        if (h.bStart < rStart) rStart = h.bStart
        if (h.bEnd > rEnd) rEnd = h.bEnd
        grew = true
      }
      while (ti < theirsEdits.length && hunksOverlap(rStart, rEnd, theirsEdits[ti].bStart, theirsEdits[ti].bEnd)) {
        const h = theirsEdits[ti++]
        tGroup.push(h)
        if (h.bStart < rStart) rStart = h.bStart
        if (h.bEnd > rEnd) rEnd = h.bEnd
        grew = true
      }
    }

    while (cursor < rStart) out.push(base[cursor++])
    cursor = rEnd

    const mineLines = applyHunksToRegion(base, rStart, rEnd, mGroup)
    const theirsLines = applyHunksToRegion(base, rStart, rEnd, tGroup)

    if (mGroup.length === 0) {
      out.push(...theirsLines)
    } else if (tGroup.length === 0) {
      out.push(...mineLines)
    } else if (arraysEqual(mineLines, theirsLines)) {
      out.push(...mineLines)
    } else {
      conflicts.push({
        base: base.slice(rStart, rEnd).join('\n'),
        mine: mineLines.join('\n'),
        theirs: theirsLines.join('\n'),
      })
      out.push('<<<<<<< mine')
      out.push(...mineLines)
      out.push('=======')
      out.push(...theirsLines)
      out.push('>>>>>>> current')
    }
  }

  while (cursor < base.length) out.push(base[cursor++])
  return { merged: out.join('\n'), conflicts }
}

/** Fallback when the base version cannot be found in history: return both sides as one conflict. */
export function conflictWhole(mineText: string, theirsText: string): MergeResult {
  const mine = mineText.replace(/\r\n/g, '\n')
  const theirs = theirsText.replace(/\r\n/g, '\n')
  if (mine === theirs) return { merged: mine, conflicts: [] }
  return {
    merged: `<<<<<<< mine\n${mine}\n=======\n${theirs}\n>>>>>>> current`,
    conflicts: [{ mine, theirs }],
  }
}
