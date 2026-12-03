import assert from 'node:assert/strict'
import test from 'node:test'
import { isTempDeleteApproval } from './approvals.mjs'

const approval = over => ({
  state: 'pending',
  kind: 'delete',
  target: '/tmp/cleanbase',
  command: 'rm -rf /tmp/cleanbase && mkdir -p /tmp/cleanbase',
  ...over,
})

test('a delete confined to /tmp is the eval room’s own cleanup', () => {
  assert.equal(isTempDeleteApproval(approval()), true)
})

test('a delete that touches anything outside /tmp stays for a person', () => {
  assert.equal(isTempDeleteApproval(approval({ command: 'rm -rf /tmp/cleanbase /Users/me/notes' })), false)
  assert.equal(isTempDeleteApproval(approval({ target: '/Users/me/notes' })), false)
  assert.equal(isTempDeleteApproval(approval({ target: '/tmp' })), false)
  assert.equal(isTempDeleteApproval(approval({ command: 'rm -rf /tmp/../etc' })), false)
})

test('a mktemp -d directory deleted in the same command is the eval room’s own cleanup', () => {
  const command = [
    'cd /Users/me/CrewWorktrees/room/worker',
    'TMP=$(mktemp -d) && rsync -a ./ "$TMP/"',
    'cd "$TMP" && node test.mjs',
    'rm -rf "$TMP"',
  ].join(' && ')
  assert.equal(isTempDeleteApproval(approval({ target: '', command })), true)
})

test('a variable delete is only allowed when the variable came from mktemp -d', () => {
  assert.equal(isTempDeleteApproval(approval({
    target: '',
    command: 'TMP=/Users/me/notes && rm -rf "$TMP"',
  })), false)
  assert.equal(isTempDeleteApproval(approval({
    target: '',
    command: 'TMP=$(mktemp -d) && rm -rf /Users/me/notes',
  })), false)
  assert.equal(isTempDeleteApproval(approval({
    target: '',
    command: 'rm -rf "$(pwd)/build"',
  })), false)
})

test('a temp variable overwritten with a real path is not auto-approved', () => {
  assert.equal(isTempDeleteApproval(approval({
    target: '',
    command: 'TMP=$(mktemp -d) && TMP=/Users/me/notes && rm -rf "$TMP"',
  })), false)
  assert.equal(isTempDeleteApproval(approval({
    target: '',
    command: 'TMP=/Users/me/notes && rm -rf "$TMP" && TMP=$(mktemp -d)',
  })), false)
  assert.equal(isTempDeleteApproval(approval({
    target: '',
    command: 'TMP=$(mktemp -d) && rm -rf "$TMP"',
  })), true)
})

test('other actions are never auto-approved', () => {
  assert.equal(isTempDeleteApproval(approval({ kind: 'write' })), false)
  assert.equal(isTempDeleteApproval(approval({ state: 'allowed' })), false)
  assert.equal(isTempDeleteApproval(approval({ command: '' })), false)
})
