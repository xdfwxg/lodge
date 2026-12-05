import assert from 'node:assert/strict'
import test from 'node:test'
import { changedPathsFor, changedStatsFor, isSmallChange, parsePushLines, pushRanges } from './pre-push-gate.mjs'

const ZERO = '0000000000000000000000000000000000000000'
const line = (localRef, localSha, remoteSha) => `${localRef} ${localSha} ${localRef} ${remoteSha}`

test('pre-push lines are parsed and malformed lines are ignored', () => {
  const parsed = parsePushLines([
    line('refs/heads/main', 'aaa', 'bbb'),
    'not enough fields',
    '',
  ].join('\n'))
  assert.deepEqual(parsed, [
    { localRef: 'refs/heads/main', localSha: 'aaa', remoteRef: 'refs/heads/main', remoteSha: 'bbb' },
  ])
})

test('an existing branch compares the pushed commits against the remote tip', () => {
  const calls = []
  const git = args => { calls.push(args); return '' }
  const ranges = pushRanges([{ localRef: 'refs/heads/main', localSha: 'new', remoteSha: 'old' }], git)
  assert.deepEqual(ranges, { ranges: [{ from: 'old', to: 'new' }], incomplete: false })
  assert.deepEqual(calls, [])
})

test('a new branch starts at the merge base with origin/main', () => {
  const git = args => (args[0] === 'merge-base' ? 'base' : null)
  const ranges = pushRanges([{ localRef: 'refs/heads/topic', localSha: 'new', remoteSha: ZERO }], git)
  assert.deepEqual(ranges, { ranges: [{ from: 'base', to: 'new' }], incomplete: false })
})

test('a new branch without a merge base falls back to the full gate', () => {
  const git = () => null
  const ranges = pushRanges([{ localRef: 'refs/heads/topic', localSha: 'new', remoteSha: ZERO }], git)
  assert.equal(ranges.incomplete, true)
})

test('tags and branch deletions do not scope the gate', () => {
  const ranges = pushRanges([
    { localRef: 'refs/tags/v1', localSha: 'tag', remoteSha: ZERO },
    { localRef: 'refs/heads/gone', localSha: ZERO, remoteSha: 'old' },
  ], () => { throw new Error('git should not be called') })
  assert.deepEqual(ranges, { ranges: [], incomplete: false })
})

test('changed paths are the union of every pushed range', () => {
  const git = args => (args[2] === 'a' ? 'server/a.js\nui/b.js\n' : 'ui/b.js\nshared/c.js\n')
  const paths = changedPathsFor({ ranges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }], incomplete: false }, git)
  assert.deepEqual(paths, ['server/a.js', 'ui/b.js', 'shared/c.js'])
})

test('an incomplete range or a git failure means the full gate', () => {
  assert.equal(changedPathsFor({ ranges: [], incomplete: true }, () => ''), null)
  assert.equal(changedPathsFor({ ranges: [{ from: 'a', to: 'b' }], incomplete: false }, () => null), null)
})

test('small changes are at most three files and fifty changed lines', () => {
  assert.equal(isSmallChange({ files: 1, lines: 3, binary: false }), true)
  assert.equal(isSmallChange({ files: 3, lines: 50, binary: false }), true)
  assert.equal(isSmallChange({ files: 4, lines: 3, binary: false }), false)
  assert.equal(isSmallChange({ files: 1, lines: 51, binary: false }), false)
  assert.equal(isSmallChange({ files: 1, lines: 3, binary: true }), false)
  assert.equal(isSmallChange({ files: 0, lines: 0, binary: false }), false)
  assert.equal(isSmallChange(null), false)
})

test('changed stats sum numstat across ranges and treat binary as large', () => {
  const git = args => (args[2] === 'a' ? '3\t1\ta.js\n' : '2\t0\tb.md\n-\t-\tc.png\n')
  const stats = changedStatsFor({
    ranges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }],
    incomplete: false,
  }, git)
  assert.deepEqual(stats, { files: 3, lines: 6, binary: true })
  assert.equal(changedStatsFor({ ranges: [], incomplete: true }, () => ''), null)
})
