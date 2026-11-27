// 发现只读记录：列表不执行用户的程序；检查按需跑，并且会验证驱动依赖的参数。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBaseClient } from '../server/base.js'

const dir = dirname(fileURLToPath(import.meta.url))
const bin = process.env.LODGE_BASE_RS_BIN ?? join(dir, 'target', 'debug', process.platform === 'win32' ? 'lodge-base-slice.exe' : 'lodge-base-slice')
const fakePi = join(dir, 'fake-pi.mjs')
const fakeClaude = join(dir, 'fake-claude.mjs')
const fakeCodex = join(dir, 'fake-codex.mjs')
const port = 21900 + Math.floor(Math.random() * 300)
const baseUrl = `http://127.0.0.1:${port}`
const dataDir = mkdtempSync(join(tmpdir(), 'lodge-base-discovery-'))

// 一个“老版本”的 pi：版本能报，缺 --extension。探针必须如实说驱动不了。
const oldPi = join(dataDir, 'old-pi')
writeFileSync(oldPi, [
  '#!/bin/sh',
  'case "$1" in',
  '  --version) echo "old-pi 0.0.1" ;;',
  '  --help) echo "usage: pi --mode rpc --no-session" ;;',
  '  *) exit 1 ;;',
  'esac',
  '',
].join('\n'))
chmodSync(oldPi, 0o755)

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const waitFor = async (check, label, tries = 100) => {
  for (let i = 0; i < tries; i += 1) {
    if (await check()) return
    await sleep(100)
  }
  throw new Error(`timeout: ${label}`)
}

const child = spawn(bin, ['--port', String(port), '--db', join(dataDir, 'base.db')], {
  env: {
    ...process.env,
    LODGE_PI_BIN: fakePi,
    LODGE_CLAUDE_BIN: fakeClaude,
    LODGE_CODEX_BIN: fakeCodex,
    LODGE_SANDBOX: 'off',
  },
  stdio: ['ignore', 'inherit', 'inherit'],
})

const post = (path, body) => fetch(`${baseUrl}${path}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body ?? {}),
}).then(response => response.json())

try {
  await waitFor(async () => {
    try {
      return (await fetch(`${baseUrl}/api/health`)).ok
    } catch {
      return false
    }
  }, 'health')

  const client = createBaseClient({ baseUrl })

  // 列表：找到命令，但没检查过就说不知道，能力面留空。
  const listed = (await client.instances()).instances
  const piBefore = listed.find(item => item.instanceId === 'pi')
  assert.equal(piBefore.snapshot.state, 'unknown')
  assert.deepEqual(piBefore.capabilities, {}, '没检查过不声明能力')
  assert.match(piBefore.snapshot.reason, /还没有检查/)

  // 检查：三个假引擎都声明了驱动依赖的参数，检查后可用。
  const probed = (await post('/api/instances/probe', { kinds: ['pi', 'claude', 'codex'] })).instances
  for (const kind of ['pi', 'claude', 'codex']) {
    const instance = probed.find(item => item.instanceId === kind)
    assert.equal(instance.snapshot.state, 'available', `${kind} is available after a check`)
    assert.ok(instance.binary, `${kind} reports where it was found`)
  }
  assert.equal(probed.find(item => item.instanceId === 'pi').snapshot.authenticated, true, 'pi login is probed')
  assert.equal(probed.find(item => item.instanceId === 'pi').capabilities.scope, 'exact')

  // 记录复用：再读列表不再执行程序，状态保持不变。
  const listedAgain = (await client.instances()).instances
  assert.equal(listedAgain.find(item => item.instanceId === 'pi').snapshot.state, 'available')
  assert.ok(listedAgain.find(item => item.instanceId === 'pi').snapshot.checkedAt > 0, '记录带检查时间')

  // 一台驱动不了的引擎：帮助里没有依赖的参数，就不能说可用。
  child.kill('SIGTERM')
  await new Promise(resolve => child.on('exit', resolve))
  const oldPort = port + 400
  const oldChild = spawn(bin, ['--port', String(oldPort), '--db', join(dataDir, 'old.db')], {
    env: { ...process.env, LODGE_PI_BIN: oldPi, LODGE_SANDBOX: 'off' },
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  try {
    await waitFor(async () => {
      try {
        return (await fetch(`http://127.0.0.1:${oldPort}/api/health`)).ok
      } catch {
        return false
      }
    }, 'old health')
    const probedOld = await fetch(`http://127.0.0.1:${oldPort}/api/instances/probe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kinds: ['pi'] }),
    }).then(response => response.json())
    const old = probedOld.instances.find(item => item.instanceId === 'pi')
    assert.equal(old.snapshot.state, 'unavailable', '缺参数的版本驱动不了')
    assert.match(old.snapshot.reason, /缺 --/, '说清缺的是哪个参数')
    assert.deepEqual(old.capabilities, {}, '不可用就不声明能力')
  } finally {
    oldChild.kill('SIGKILL')
  }
} finally {
  child.kill('SIGKILL')
  rmSync(dataDir, { recursive: true, force: true })
}
