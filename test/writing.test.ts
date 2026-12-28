import './temp-data.ts'
import assert from 'node:assert/strict'
import { it } from 'node:test'
import { formatReviewSummary } from '../server/ophanim/verifier.ts'
import { renderHandoffMarkdown } from '../server/ophanim/handoff.ts'
import { gist, renderMd } from '../web/src/mdtext.ts'

const verifier = (over = {}) => ({ verdict: 'doubt' as const, reasons: ['The page is blank.'], unmet: ['Show the page.', 'The page is blank.'], model: 'm', checkedAt: '2026-12-23T00:00:00Z', ...over })

it('a review summary lists each doubt once, on a line of its own, before what changed', () => {
  const md = formatReviewSummary('The page loads faster.', verifier())
  assert.equal(md, '**A second reader has doubts.**\n\n- The page is blank.\n- Not met: Show the page.\n\n**What changed**\n\nThe page loads faster.')
  assert.equal(formatReviewSummary('Fine.', verifier({ verdict: 'pass' })), 'Fine.')
  assert.match(formatReviewSummary('', verifier({ reasons: [], unmet: [] })), /gave no reasons/)
})

it('a row shows the first thing a summary says, without its markup', () => {
  assert.equal(gist('**Pages** open in `half` the time.\n\n- one\n- two'), 'Pages open in half the time.')
  assert.equal(gist('## Done\n\n- See [the page](/a/x) now\n- two'), 'See the page now two')
  assert.equal(gist('server/a_b.ts keeps its_name * 2'), 'server/a_b.ts keeps its_name * 2')
  assert.equal(gist(undefined), '')
})

it('a handoff keeps an ask and what shows it on separate lines', () => {
  const md = renderHandoffMarkdown({ id: 'er_1', title: 'T', project: 'p' } as any, { verdict: 'pass' } as any, { asks: [{ ask: 'Add it', status: 'done', evidence: 'It is there.' }], unaskedChanges: [], openQuestions: [] }, 'm')
  assert.match(md, /- \*\*\[done\]\*\* Add it\n  - It is there\./)
  assert.match(renderMd(md), /Add it[\s\S]*<ul>[\s\S]*It is there\./)
})
