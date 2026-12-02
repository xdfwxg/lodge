import assert from 'node:assert/strict'
import test from 'node:test'
import { ROOM_POLICY_DEFAULTS } from './room-policy.js'
import {
  DEFAULT_TRUST_LEVEL,
  TRUST_LEVELS,
  levelOfPolicy,
  policyOfLevel,
  trustLevelNameOf,
  trustLevelOf,
} from './trust-level.js'

test('each level is one of the policies the old settings could already express', () => {
  assert.deepEqual(TRUST_LEVELS.map(level => level.id), ['careful', 'standard', 'free'])
  assert.deepEqual(policyOfLevel('standard'), ROOM_POLICY_DEFAULTS, '标准就是原来的默认')
  for (const level of TRUST_LEVELS) {
    assert.deepEqual(Object.keys(level.policy).sort(), Object.keys(ROOM_POLICY_DEFAULTS).sort())
    assert.ok(level.hint.trim() !== '')
  }
  // 默认等级就是产品默认：不改任何东西时和以前一样。
  assert.deepEqual(policyOfLevel(DEFAULT_TRUST_LEVEL), ROOM_POLICY_DEFAULTS)
})

test('a policy reads back as its level only when every key agrees', () => {
  for (const level of TRUST_LEVELS) {
    assert.equal(levelOfPolicy(policyOfLevel(level.id)), level.id)
  }
  assert.equal(levelOfPolicy({ files: 'direct', network: 'model', external: 'ask' }), null, '混合组合不算任何等级')
  assert.equal(levelOfPolicy(null), null)
  assert.equal(levelOfPolicy({}), null)
  assert.equal(trustLevelNameOf({ files: 'direct', network: 'model', external: 'ask' }), '自定义')
  assert.equal(trustLevelNameOf(policyOfLevel('free')), '放手')
  assert.equal(trustLevelOf('nope'), null)
})

test('a level hands out a fresh policy so callers cannot mutate the table', () => {
  const policy = policyOfLevel('careful')
  policy.files = 'direct'
  assert.equal(policyOfLevel('careful').files, 'confirm')
})
