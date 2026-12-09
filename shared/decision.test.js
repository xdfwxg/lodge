import assert from 'node:assert/strict'
import test from 'node:test'
import { answerDecision, normalizeAskDecision } from './decision.js'

const input = {
  question: '走哪条路？',
  options: [
    { id: 'keep-local', title: '保留本地', effect: '不覆盖刚改的内容' },
    { id: 'take-remote', title: '用远端', effect: '当前页回到远端版本' },
  ],
  recommended: 'keep-local',
  reversible: true,
}

test('a decision needs 2–3 options and a recommendation inside them', () => {
  const ok = normalizeAskDecision({ id: 'd1', input })
  assert.equal(ok.decision.status, 'open')
  assert.equal(ok.decision.options.length, 2)
  assert.equal(normalizeAskDecision({ input: { ...input, options: [input.options[0]] } }).error, '决策卡要 2–3 个选项。')
  assert.equal(normalizeAskDecision({ input: { ...input, recommended: 'missing' } }).error, '推荐项必须是其中一个选项 id。')
  assert.equal(normalizeAskDecision({ input: { ...input, options: [{ id: 'A', title: 'A', effect: 'x' }, input.options[1]] } }).error, '选项 id 只能用小写字母、数字和 -：A')
  // default / other / cancel 是回答通道，不能做成卡上的选项。
  assert.equal(normalizeAskDecision({ input: { ...input, options: [{ id: 'default', title: '默认', effect: 'x' }, input.options[1]] } }).error, '选项 id 不能用保留字：default')
})

test('a card says whether it can be changed later', () => {
  const at = 1_000
  const reversible = normalizeAskDecision({ input, at }).decision
  assert.equal(reversible.reversible, true)
  assert.equal(reversible.defaultAt, at + 2 * 60_000)
  assert.equal(reversible.deadline, reversible.defaultAt)
  // 不可逆的卡没有默认时刻：一直等人。
  const fixed = normalizeAskDecision({ input: { ...input, reversible: false }, at }).decision
  assert.equal(fixed.reversible, false)
  assert.equal(fixed.defaultAt, null)
  assert.equal(fixed.deadline, null)
  // 没写分类的卡会让房间无声停住，业务和工具都不收。
  assert.equal(normalizeAskDecision({ input: { ...input, reversible: undefined } }).error, '决策卡要标明这条选择能不能事后改（reversible: true / false）。')
})

test('the user picks an option, the recommendation, or cancels', () => {
  const open = normalizeAskDecision({ id: 'd1', input }).decision
  assert.equal(answerDecision(open, 'take-remote').decision.answer.optionId, 'take-remote')
  assert.equal(answerDecision(open, 'take-remote').decision.answer.source, 'user')
  const byDefault = answerDecision(open, 'default').decision
  assert.equal(byDefault.answer.optionId, 'keep-local')
  // 默认不是用户选的：账本要分得清是谁拍的板。
  assert.equal(byDefault.answer.source, 'default')
  assert.equal(answerDecision(open, 'cancel').decision.status, 'cancelled')
  assert.equal(answerDecision(open, 'missing').error, '这个选项不在决策卡里。')
})

test('the user can write their own direction instead of picking one', () => {
  const open = normalizeAskDecision({ id: 'd1', input }).decision
  assert.equal(answerDecision(open, 'other', Date.now(), '   ').error, '先写一句你想怎么做。')
  const answered = answerDecision(open, 'other', Date.now(), ' 先做拼音，中文保留兜底 ').decision
  assert.equal(answered.status, 'answered')
  assert.equal(answered.answer.optionId, 'other')
  assert.equal(answered.answer.text, '先做拼音，中文保留兜底')
})
