import assert from 'node:assert/strict'
import test from 'node:test'
import { deadLetterOf } from './dead-letter.js'

test('a dead delivery names the member and why it stopped', () => {
  const room = { members: [{ id: 'm1', name: '阿明' }] }
  const notice = deadLetterOf({
    store: { readRoom: () => room },
    roomId: 'r1',
    kind: 'member.deliver',
    payload: { memberId: 'm1' },
    lastError: '成员还在忙',
    attempts: 60,
  })
  assert.match(notice.text, /把一条消息送到阿明/)
  assert.match(notice.text, /原因：成员还在忙/)
  assert.match(notice.text, /可以再发一次，或先停下/)
  assert.deepEqual(notice.meta, {
    kind: 'dead_letter',
    workKind: 'member.deliver',
    target: 'm1',
    lastError: '成员还在忙',
    action: '再发一次',
    attempts: 60,
  })
})

test('a dead item with no known kind still says what happened', () => {
  const notice = deadLetterOf({ roomId: 'r1', kind: 'something.new', payload: '{}', lastError: '' })
  assert.equal(notice.text, '有件事一直没做成：完成一件还没做完的事。待处理。')
  assert.equal(notice.meta.target, '')
  assert.equal(notice.meta.action, undefined)
})

test('a secret in the failure reason is redacted before it reaches the room', () => {
  const notice = deadLetterOf({
    roomId: 'r1',
    kind: 'email.send',
    payload: {},
    lastError: 'smtp password=topsecret failed',
  })
  assert.equal(notice.text.includes('topsecret'), false)
})
