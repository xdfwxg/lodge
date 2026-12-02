import assert from 'node:assert/strict'
import test from 'node:test'
import { copyIssueOf } from './product-copy.js'
import { denialTextOf } from './denial-copy.js'

test('a denial reads as a plain sentence about what was tried', () => {
  const read = denialTextOf({ operation: 'file-read-data', target: '/Users/x/.ssh/id_ed25519' })
  assert.equal(read, '被运行限制挡住：试过读 /Users/x/.ssh/id_ed25519')
  assert.equal(denialTextOf({ operation: 'file-write-data', target: '/tmp/x' }), '被运行限制挡住：试过写 /tmp/x')
  assert.equal(denialTextOf({ operation: 'network-outbound', target: '1.2.3.4:443' }), '被运行限制挡住：试过连到 1.2.3.4:443')
  assert.equal(denialTextOf({ operation: 'network-bind', target: '' }), '被运行限制挡住：试过监听')
  assert.equal(denialTextOf({ operation: 'process-exec', target: '/bin/foo' }), '被运行限制挡住：试过启动 /bin/foo')
  // 认不出的操作也还是说人话，不露原始枚举。
  assert.equal(denialTextOf({ operation: 'sysctl-read' }), '被运行限制挡住')
  assert.equal(copyIssueOf(read), null)
  assert.equal(copyIssueOf(denialTextOf({ operation: 'sysctl-read' })), null)
})

test('a network denial names a port or a host, never the raw remote form', () => {
  // Seatbelt 的原始目标长这样；用户不该看到 `remote:*:64504`。
  assert.equal(denialTextOf({ operation: 'network-outbound', target: 'remote:*:64504' }), '被运行限制挡住：试过连到端口 64504')
  assert.equal(denialTextOf({ operation: 'network-outbound', target: 'remote:localhost:8080' }), '被运行限制挡住：试过连到本机端口 8080')
  assert.equal(denialTextOf({ operation: 'network-outbound', target: 'remote:127.0.0.1:53' }), '被运行限制挡住：试过连到本机端口 53')
  assert.equal(denialTextOf({ operation: 'network-outbound', target: 'remote:example.com:443' }), '被运行限制挡住：试过连到 example.com:443')
  assert.equal(denialTextOf({ operation: 'network-outbound', target: '' }), '被运行限制挡住：试过连网')
})
