// 基座报错的措辞是基座的事，状态码是协议事实。
// 真实现场：清空基座后它用中文回 404，房间认不出“这位主持已经不在了”，一直留着旧群 id。
import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { createBaseClient } from './base.js'

const listen = server => new Promise(resolve => {
  server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`))
})

test('a base error carries its status, whatever language the body is in', async () => {
  const server = http.createServer((request, response) => {
    response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
    response.end('{"error":"没有这个成员"}')
  })
  const baseUrl = await listen(server)
  try {
    const client = createBaseClient({ baseUrl })
    await assert.rejects(client.instances(), error => {
      assert.equal(error.status, 404)
      assert.match(error.message, /没有这个成员/)
      return true
    })
  } finally {
    server.close()
  }
})

test('a failed request keeps its own status instead of collapsing to one code', async () => {
  const server = http.createServer((request, response) => {
    response.writeHead(503, { 'content-type': 'application/json; charset=utf-8' })
    response.end('{"error":"暂时没有准备好"}')
  })
  const baseUrl = await listen(server)
  try {
    const client = createBaseClient({ baseUrl })
    await assert.rejects(client.instances(), error => {
      assert.equal(error.status, 503)
      return true
    })
  } finally {
    server.close()
  }
})
