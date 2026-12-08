// 截图端口只回答两件事：什么时候发请求、发什么；渲染本身在基座的平台执行者里
// （真实浏览器、边界和像素断言见 base-rs/sandbox-capture.test.mjs）。
import assert from 'node:assert/strict'
import test from 'node:test'
import { captureHtml, setCaptureRunner } from './screenshot.js'

test('the product only says what to capture and where it goes', async () => {
  const calls = []
  setCaptureRunner(async input => {
    calls.push(input)
    return { out: input.out, bytes: 3 }
  })
  try {
    const out = await captureHtml({ file: '/room/page.html', out: '/room/shot.png', width: 900, height: 700, roots: ['/room'] })
    assert.equal(out.out, '/room/shot.png')
    assert.deepEqual(calls, [{ file: '/room/page.html', out: '/room/shot.png', width: 900, height: 700, roots: ['/room'], timeoutMs: 30_000 }])
  } finally {
    setCaptureRunner(null)
  }
})

test('no image from the base is a skip, not an error', async () => {
  setCaptureRunner(async () => ({ out: null, reason: '本机没有浏览器' }))
  try {
    assert.equal(await captureHtml({ file: '/room/page.html', out: '/room/shot.png' }), null)
    assert.equal(await captureHtml({ file: '/room/page.html', out: '/room/shot.png', width: 1200, height: 900 }), null)
  } finally {
    setCaptureRunner(null)
  }
})

test('missing inputs fail closed without asking the port', async () => {
  let asked = 0
  setCaptureRunner(async input => {
    asked += 1
    return { out: input.out }
  })
  try {
    assert.equal(await captureHtml({ file: undefined, out: '/room/shot.png' }), null)
    assert.equal(await captureHtml({ file: '/room/page.html', out: '' }), null)
    assert.equal(await captureHtml({}), null)
    assert.equal(asked, 0)
  } finally {
    setCaptureRunner(null)
  }
})

test('a port that is not configured refuses instead of driving a browser locally', async () => {
  setCaptureRunner(null)
  await assert.rejects(() => captureHtml({ file: '/room/page.html', out: '/room/shot.png' }), /没有配置截图端口/)
})
