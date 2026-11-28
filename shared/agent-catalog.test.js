// 两张“已知 Agent”名单必须对得上：基座扫 PATH 用一张，设置里给安装指引用另一张。
// 名字漂移会让“装上之后就认得”变成空话，所以在这里对齐，而不是靠记性。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { AGENT_CATALOG, missingAgentsOf } from './agent-catalog.js'

const discovery = readFileSync(new URL('../base-rs/src/discovery.rs', import.meta.url), 'utf8')
const start = discovery.indexOf('KNOWN_AGENTS')
const block = start < 0 ? '' : discovery.slice(start, discovery.indexOf('];', start) + 2)
const known = [...block.matchAll(/\("([^"]+)",\s*"([^"]+)",\s*"([^"]+)"\)/g)]
  .map(match => ({ id: match[1], name: match[2], binary: match[3] }))

test('the install catalog covers exactly the agents the base can scan', () => {
  assert.ok(known.length > 0, '基座的已知名单要能读出来')
  assert.deepEqual(
    AGENT_CATALOG.map(item => item.id).sort(),
    known.map(item => item.id).sort(),
    '安装指引与基座扫描名单必须是同一批 id',
  )
})

test('every entry says where to read the official install steps', () => {
  for (const item of AGENT_CATALOG) {
    assert.match(item.docs, /^https:\/\//, `${item.id} 要有官方文档`)
    assert.ok(typeof item.name === 'string' && item.name !== '', `${item.id} 要有名字`)
    if (item.install !== undefined) assert.ok(item.install.trim() !== '', `${item.id} 的命令不能是空串`)
  }
})

test('installed engines are not offered for install again', () => {
  const missing = missingAgentsOf([{ id: 'pi' }, { id: 'gemini' }])
  assert.deepEqual(missing.map(item => item.id), ['opencode', 'cursor-agent', 'aider'])
  assert.deepEqual(missingAgentsOf([]).length, AGENT_CATALOG.length)
})
