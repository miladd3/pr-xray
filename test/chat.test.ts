import { test } from 'node:test'
import assert from 'node:assert/strict'
import { taskMarkdown } from '../src/legacy-handoff/task-file.ts'
import { validateAnswer } from '../src/legacy-handoff/answers.ts'

const answer = (extra: object = {}) => JSON.stringify({
  overall: 'Retries payments.', boringSummary: '',
  files: [{ path: 'src/pay.ts', summary: 'Retry', risky: false, reason: '', why: 'Retries the charge.' },
    { path: 'src/auth.ts', summary: 'Timeout', risky: true, reason: 'auth', why: 'Shorter sessions.' }],
  notes: [], skipped: [], ...extra,
})
const expect = { files: ['src/pay.ts', 'src/auth.ts'], edited: [], scope: ['src/pay.ts', 'src/auth.ts'] }

test('chat mode: the task asks to check each file against the prompts', () => {
  const md = taskMarkdown({ title: 't', answerFile: '/a.json', rerun: 'load', intent: 'P1: Add retry', files: [], diff: '', diffCut: false,
    scope: [{ path: 'src/pay.ts', by: ['P1'] }, { path: 'src/auth.ts', by: [] }] })
  assert.match(md, /"scope": \[/)
  assert.match(md, /- src\/auth\.ts: none/)
  assert.doesNotMatch(taskMarkdown({ title: 't', answerFile: '/a.json', rerun: 'load', intent: '', files: [], diff: '', diffCut: false }), /scope/)
})

test('chat mode: reads the scope check from the answer, and says what is missing', () => {
  const scope = [{ path: 'src/pay.ts', asked: true, reason: 'P1.' }, { path: 'src/auth.ts', asked: false, reason: 'Not asked.' }]
  assert.deepEqual(validateAnswer(answer({ scope }), expect).scope, scope)
  assert.throws(() => validateAnswer(answer(), expect), /"scope" must be an array/)
  assert.throws(() => validateAnswer(answer({ scope: scope.slice(0, 1) }), expect), /no entry for: src\/auth\.ts/)
  // No prompts found: no scope asked for.
  assert.equal(validateAnswer(answer(), { ...expect, scope: [] }).scope, undefined)
})
