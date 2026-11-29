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

test('a contract example that does not hold blocks a PASS even when the check is green', () => {
  // 真房（真实评测 verify-catch）：检查全绿，但契约例子说「去掉非法字符」，
  // 实现把它换成了 '-'。平台跑例子才看得见这个矛盾。
  const hit = acceptanceCheck({
    judgment: pass,
    pending: {
      acceptance: [{
        id: 'c3',
        command: 'npm test',
        status: 'passed',
        exit: 0,
        examples: [{ input: 'node -e "console.log(slugify(\'a@b#1!c中\'))"', expect: 'ab1c中' }],
        exampleProbes: [{ input: 'node -e "console.log(slugify(\'a@b#1!c中\'))"', status: 'mismatched', expect: 'ab1c中', actual: 'a-b-1-c中' }],
        exampleProbe: { status: 'mismatched', total: 1, matched: 0, failures: [{ input: 'node -e "console.log(slugify(\'a@b#1!c中\'))"', expect: 'ab1c中', actual: 'a-b-1-c中' }] },
      }],
    },
  })
  assert.equal(hit.replace.decision, 'reject')
  // 检查是绿的，打架的是两份证明：交给契约的主人，不直接回执行官。
  assert.equal(hit.replace.platformRejected, 'example')
  assert.match(hit.replace.reason, /契约例子 \[c3\]：期望「ab1c中」，实际「a-b-1-c中」/)
  assert.match(hit.replace.reason, /交给契约的主人/)
})

test('an example that does not hold puts the contract first, even when a check is also red', () => {
  // 真房：规划师把一句人话写成例子，执行官照抄成检查；红的是那条抄来的命令。
  // 平台按“检查红”退了三轮执行官，它没错；两份证明有一份是契约的，先问契约的主人。
  const hit = acceptanceCheck({
    judgment: pass,
    pending: {
      acceptance: [
        { id: 'c1', command: 'npm test', status: 'failed', exit: 1, output: 'boom' },
        { id: 'c3', command: 'npm test', status: 'passed', exampleProbe: { status: 'mismatched', total: 1, failures: [{ input: 'x', expect: 'ab', actual: 'a-b' }] } },
      ],
    },
  })
  assert.equal(hit.replace.platformRejected, 'example')
  // 两边的事实都列出来：规划师要同时看到跑红的检查和没对上的例子。
  assert.match(hit.replace.reason, /npm test/)
  assert.match(hit.replace.reason, /契约例子 \[c3\]/)
  assert.match(hit.replace.reason, /交给契约的主人/)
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

test('an example that cannot run is a fact for the verifier, not a platform red', () => {
  // 例子自己写错（命令不存在、环境不认）时不改判：不然一条错的契约会逼执行官去满足它。
  const hit = acceptanceCheck({
    judgment: pass,
    pending: {
      acceptance: [{
        id: 'c3',
        command: 'npm test',
        status: 'passed',
        exit: 0,
        exampleProbe: { status: 'unrunnable', total: 1, matched: 0, failures: [] },
      }],
    },
  })
  assert.equal(hit, null)
})
