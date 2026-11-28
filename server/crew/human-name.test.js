import assert from 'node:assert/strict'
import test from 'node:test'
import { humanLabelOf, humanNameOf, setCurrentHumanName } from './human-name.js'
import { DEFAULT_HUMAN_NAME } from '../../shared/human-profile.js'

test('the global profile is the only source of the user name', () => {
  setCurrentHumanName('小千')
  assert.equal(humanNameOf(), '小千')
  assert.equal(humanLabelOf(), '小千')
  // 没设名字就是产品默认的那个人，不存在“空名字”状态。
  setCurrentHumanName('')
  assert.equal(humanNameOf(), DEFAULT_HUMAN_NAME)
  assert.equal(humanLabelOf(), DEFAULT_HUMAN_NAME)
  assert.equal(humanLabelOf('你'), DEFAULT_HUMAN_NAME)
})

test('names are cleaned and capped like message labels', () => {
  setCurrentHumanName('  千寻  ')
  assert.equal(humanNameOf(), '千寻')
  setCurrentHumanName('一'.repeat(30))
  assert.equal(humanNameOf().length, 20)
  setCurrentHumanName('')
})
