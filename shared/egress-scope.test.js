import assert from 'node:assert/strict'
import test from 'node:test'
import { STANDARD_SITES, normalizeSites, roomSitesOf, siteOf, sitesOf } from './egress-scope.js'

test('the room level decides whether extra sites exist', () => {
  assert.deepEqual(sitesOf({ network: 'model', files: 'direct', external: 'ask' }), [])
  assert.deepEqual(sitesOf({ network: 'proxy', files: 'direct', external: 'ask' }), [...STANDARD_SITES])
  // 没有 policy 就按默认（标准档）：模型 + 平台维护的开发网站。
  assert.deepEqual(sitesOf(null), [...STANDARD_SITES])
  // 验收员只读仓库、跑已给的检查：哪怕房间允许，也没有额外网站。
  assert.deepEqual(sitesOf({ network: 'proxy' }, { role: 'verifier' }), [])
  assert.deepEqual(sitesOf({ network: 'proxy' }, { role: 'executor' }), [...STANDARD_SITES])
})

test('a room adds hosts on top of its level, and a verifier still gets none', () => {
  const room = { policy: { network: 'proxy' }, egressSites: ['Example.com', 'bad host'] }
  const sites = roomSitesOf(room)
  assert.ok(sites.includes('registry.npmjs.org'))
  assert.ok(sites.includes('example.com'), '人加的网站跟着房间走，规范化后进清单')
  assert.equal(sites.filter(site => site === 'example.com').length, 1)
  // 放松房间边界不改变验收员：它只读仓库、只连模型。
  assert.deepEqual(roomSitesOf(room, { role: 'verifier' }), [])
  // 最稳的房间就算改过也没有开发网站，只有人显式加的那个。
  assert.deepEqual(roomSitesOf({ policy: { network: 'model' }, egressSites: ['docs.example.com'] }), ['docs.example.com'])
})

test('sites are hostnames only, deduped and bounded', () => {
  assert.equal(siteOf(' GitHub.com. '), 'github.com')
  for (const bad of ['https://github.com', 'github.com:443', '*.github.com', 'localhost', '', 'a/b', 'bad host']) {
    assert.equal(siteOf(bad), '', `应当拒绝 ${JSON.stringify(bad)}`)
  }
  assert.deepEqual(normalizeSites(['github.com', 'GitHub.com.', '', 'bad host']), ['github.com'])
  assert.equal(normalizeSites(Array.from({ length: 60 }, (_, index) => `h${index}.test`)).length, 50)
})
