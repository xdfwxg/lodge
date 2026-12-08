import assert from 'node:assert/strict'
import test from 'node:test'
import { acceptanceCheck } from './acceptance.js'

const pass = { decision: 'pass', reason: '看起来没问题' }

test('a red contract check turns a PASS into a platform rejection', () => {
  const hit = acceptanceCheck({
    judgment: pass,
    pending: {
      acceptance: [
        { id: 'slug', command: 'node check.mjs', status: 'failed', exit: 1, output: '你好，世界 → 你好-世界' },
        { id: 'run', command: 'npm test', status: 'passed', exit: 0, output: '' },
      ],
    },
  })
  assert.equal(hit.replace.decision, 'reject')
  assert.equal(hit.replace.platformRejected, 'acceptance')
  assert.match(hit.replace.reason, /node check\.mjs/)
  assert.match(hit.replace.reason, /你好-世界/)
  assert.match(hit.replace.reason, /重新验它绑不绑这次改动/)
})

test('a check the platform could not run stops the round instead of blaming the delivery', () => {
  // 平台自己的执行端口没起来：不是交付的问题，催验收员或执行官返工都改不好它。
  const hit = acceptanceCheck({
    judgment: pass,
    pending: {
      acceptance: [
        { id: 'run', command: 'npm test', status: 'error', exit: null, output: '执行端口不可用：base 403' },
        { id: 'lint', command: 'npm run lint', status: 'unsupported', exit: null, output: '' },
      ],
    },
  })
  assert.equal(hit.replace, undefined)
  assert.match(hit.platformFault, /平台没能跑/)
  assert.match(hit.platformFault, /执行端口不可用/)
})

test('a real red still outranks an unrun check', () => {
  const hit = acceptanceCheck({
    judgment: pass,
    pending: {
      acceptance: [
        { id: 'run', command: 'npm test', status: 'error', exit: null, output: '执行端口不可用' },
        { id: 'slug', command: 'node check.mjs', status: 'failed', exit: 1, output: '' },
      ],
    },
  })
  assert.equal(hit.replace.decision, 'reject')
  assert.equal(hit.replace.platformRejected, 'acceptance')
})

test('all green, a rejection, or no contract checks leave the judgment alone', () => {
  assert.equal(acceptanceCheck({
    judgment: pass,
    pending: { acceptance: [{ id: 'run', command: 'npm test', status: 'passed', exit: 0, output: '' }] },
  }), null)
  assert.equal(acceptanceCheck({
    judgment: { decision: 'reject', reason: '不对' },
    pending: { acceptance: [{ id: 'run', command: 'npm test', status: 'failed', exit: 1, output: '' }] },
  }), null)
  assert.equal(acceptanceCheck({ judgment: pass, pending: {} }), null)
})

test('a check that also passed before the change does not count as a check', () => {
  assert.equal(acceptanceCheck({
    judgment: pass,
    pending: { acceptance: [{ id: 'weak', command: 'test -f a', status: 'passed', exit: 0, vacuous: true }] },
  }), null)
})

test('a check that survives a broken implementation does not count as a check', () => {
  assert.equal(acceptanceCheck({
    judgment: pass,
    pending: { acceptance: [{ id: 'weak', command: 'npm test', status: 'passed', exit: 0, mutation: 'survived' }] },
  }), null)
})

test('a red check still flips a PASS even if the mutation run could not kill it', () => {
  const hit = acceptanceCheck({
    judgment: pass,
    pending: { acceptance: [{ id: 'red', command: 'npm test', status: 'failed', exit: 1, mutation: 'survived' }] },
  })
  assert.equal(hit.replace.platformRejected, 'acceptance')
})

test('a vacuous check cannot hide a red one', () => {
  const hit = acceptanceCheck({
    judgment: pass,
    pending: {
      acceptance: [
        { id: 'weak', command: 'test -f a', status: 'passed', exit: 0, vacuous: true },
        { id: 'real', command: 'node check.mjs', status: 'failed', exit: 1, output: 'wrong' },
      ],
    },
  })
  assert.equal(hit.replace.platformRejected, 'acceptance')
  assert.match(hit.replace.reason, /node check\.mjs/)
})

test('a vacuous check that fails on the delivery still blocks a PASS', () => {
  // 执行官写的检查常带新测试，起点上也是绿的；它在交付上没跑绿，就是这一步没做到。
  const hit = acceptanceCheck({
    judgment: pass,
    pending: { acceptance: [{ id: 'red', command: 'npm test', status: 'failed', exit: 1, vacuous: true }] },
  })
  assert.equal(hit.replace.platformRejected, 'acceptance')
})

test('a red check with no example problem is still the executor\'s', () => {
  const hit = acceptanceCheck({
    judgment: pass,
    pending: {
      acceptance: [
        { id: 'c1', command: 'node check.mjs', status: 'failed', exit: 1, output: 'boom' },
      ],
    },
  })
  assert.equal(hit.replace.platformRejected, 'acceptance')
  assert.match(hit.replace.reason, /改到检查全绿/)
})

test('contract examples never change the platform verdict; the verifier judges them', () => {
  // 例子是期望不是命令，平台不执行它：检查全绿时平台不改判，例子交给验收员对照。
  const green = {
    id: 'c3',
    command: 'npm test',
    status: 'passed',
    exit: 0,
    examples: [{ input: "node -e \"console.log(slugify('a@b'))\"", expect: 'ab' }],
  }
  assert.equal(acceptanceCheck({ judgment: pass, pending: { acceptance: [green] } }), null)
  // 检查本身跑红仍是执行官的事；例子怎么判不影响这条机械事实。
  const hit = acceptanceCheck({
    judgment: pass,
    pending: { acceptance: [{ ...green, status: 'failed', exit: 1, output: 'boom' }] },
  })
  assert.equal(hit.replace.platformRejected, 'acceptance')
})
