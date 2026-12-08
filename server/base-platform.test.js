// 平台执行者的 HTTP 边界：受控 git 的同步桥和截图渲染都只经过 server/base.js。
// 假基座跑在独立进程里：同步桥会堵住同一进程的事件循环（真实基座本来就是另一个进程）。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createBaseClient } from './base.js'

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-platform-base.mjs')

const startFake = () => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [fixture], { stdio: ['ignore', 'pipe', 'inherit'] })
  let text = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    text += chunk
    const line = text.split('\n')[0]
    if (/^\d+$/.test(line) && resolve !== null) {
      resolve({
        client: createBaseClient({ baseUrl: `http://127.0.0.1:${line}` }),
        close: () => new Promise(resolveClose => {
          child.once('exit', () => resolveClose())
          child.kill()
        }),
      })
      resolve = null
    }
  })
  child.once('error', reject)
})

const withFake = run => new Promise((resolve, reject) => {
  startFake().then(async fake => {
    try {
      await run(fake.client)
      resolve()
    } catch (error) {
      reject(error)
    } finally {
      await fake.close()
    }
  }, reject)
})

test('the sync git bridge posts the declaration and returns the base result', () => withFake(client => {
  const result = client.runGitSync({
    work: '/tmp/room',
    args: ['status', '--porcelain'],
    roots: ['/tmp/room', '/tmp/source'],
    timeoutMs: 20_000,
  })
  assert.equal(result.code, 0)
  assert.equal(result.stdout, 'ok\n')
  assert.deepEqual(result.echo, {
    work: '/tmp/room',
    args: ['status', '--porcelain'],
    roots: ['/tmp/room', '/tmp/source'],
    timeoutMs: 20_000,
  })
}))

test('a refused git call keeps the base status and reason', () => withFake(client => {
  assert.throws(
    () => client.runGitSync({ work: '/etc', args: ['status'] }),
    error => error?.status === 403 && /工作目录不在声明范围内/.test(String(error?.message ?? '')),
  )
}))

test('a missing base fails the sync call instead of running git locally', () => {
  const client = createBaseClient({ baseUrl: 'http://127.0.0.1:9' })
  assert.throws(() => client.runGitSync({ work: '/tmp/room', args: ['status'] }), /base 同步请求失败/)
})

test('the capture call goes to the platform renderer', () => withFake(async client => {
  const result = await client.capture({ file: '/room/page.html', out: '/room/shot.png', width: 900, height: 700, roots: ['/room'] })
  assert.equal(result.out, '/room/shot.png')
  assert.equal(result.bytes, 4)
  assert.deepEqual(result.echo, {
    file: '/room/page.html',
    out: '/room/shot.png',
    width: 900,
    height: 700,
    timeoutMs: 120_000,
    roots: ['/room'],
  })
}))

test('no browser is reported as no image, not as an error', () => withFake(async client => {
  assert.deepEqual(
    await client.capture({ file: '/room/blank.html', out: '/room/shot.png' }),
    { out: null, reason: '本机没有浏览器' },
  )
}))

test('an SVG preview without the workspace renderer skips instead of spawning the base binary', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lodge-no-render-'))
  try {
    const client = createBaseClient({ baseUrl: 'http://127.0.0.1:9' })
    assert.equal(await client.renderSvg({ root, file: join(root, 'a.svg'), out: join(root, 'a.png') }), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
