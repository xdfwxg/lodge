// 平台登记的渲染执行者：真实浏览器在基座边界里截一张图。
// 验证：图真的出来了；页面读不到 file://；页面里的远程资源一个也发不出去；根外路径被拒。
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import http from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = dirname(fileURLToPath(import.meta.url))
const bin = process.env.LODGE_BASE_RS_BIN ?? join(dir, 'target', 'debug', process.platform === 'win32' ? 'lodge-base-slice.exe' : 'lodge-base-slice')
const port = 22300 + Math.floor(Math.random() * 300)
const baseUrl = `http://127.0.0.1:${port}`
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const CHROME = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].find(path => existsSync(path))
const sips = '/usr/bin/sips'

if (CHROME === undefined) {
  console.log('sandbox capture: skipped (no browser)')
  process.exit(0)
}

const root = mkdtempSync(join(tmpdir(), 'lodge-shot-root-'))
const dataDir = mkdtempSync(join(tmpdir(), 'lodge-shot-data-'))
const outside = mkdtempSync(join(homedir(), '.lodge-shot-outside-'))
const page = body => `<!doctype html><html><head><meta charset="utf-8"><style>
  html, body { margin: 0; width: 100%; height: 100%; }
  body { background: #ffffff; color: #111111; font: 28px -apple-system, sans-serif; }
</style></head><body>${body}</body></html>`

const child = spawn(bin, ['--port', String(port), '--db', join(dataDir, 'base.db')], {
  stdio: ['ignore', 'inherit', 'inherit'],
  env: { ...process.env, LODGE_WORK_ROOTS: root },
})

const waitFor = async (check, label, tries = 100) => {
  for (let i = 0; i < tries; i += 1) {
    if (await check()) return
    await sleep(100)
  }
  throw new Error(`timeout: ${label}`)
}

const capture = async (body, { timeoutMs = 60_000 } = {}) => {
  const response = await fetch(`${baseUrl}/api/sandbox/capture`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  return { status: response.status, payload: await response.json() }
}

// 截图里有没有那块标记色（样图是粉红）：直接读像素，不靠“看起来像”。
const hasRed = file => {
  const bmp = `${file}.bmp`
  execFileSync(sips, ['-s', 'format', 'bmp', file, '--out', bmp], { timeout: 10_000 })
  const bytes = readFileSync(bmp)
  if (bytes[0] !== 0x42 || bytes[1] !== 0x4d) return false
  const offset = bytes.readUInt32LE(10)
  const step = Math.max(3, bytes.readUInt16LE(28) / 8)
  for (let index = offset; index + 2 < bytes.length; index += step) {
    if (bytes[index + 2] > 200 && bytes[index + 1] < 200 && bytes[index] < 200) return true
  }
  return false
}

const red = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC',
  'base64',
)

try {
  await waitFor(async () => {
    try {
      return (await fetch(`${baseUrl}/api/health`)).ok
    } catch {
      return false
    }
  }, 'health')

  // 1. 一张真图：PNG 签名、尺寸和请求的一致。
  const source = join(root, 'page.html')
  const out = join(root, 'shots', 'page.png')
  mkdirSync(join(root, 'shots'), { recursive: true })
  writeFileSync(source, page('<h1 style="margin:24px">发布检查</h1><div style="height:120px;background:#1a6b3c;margin:24px"></div>'))
  const shot = await capture({ file: source, out, width: 900, height: 700 })
  assert.equal(shot.status, 200)
  assert.equal(shot.payload.out, out, JSON.stringify(shot.payload))
  const bytes = readFileSync(out)
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (existsSync(sips)) {
    const size = execFileSync(sips, ['-g', 'pixelWidth', '-g', 'pixelHeight', out], { encoding: 'utf8' })
    assert.match(size, /pixelWidth: 900/)
    assert.match(size, /pixelHeight: 700/)
  }

  // 2. 页面读不到 file://：同一张图换成 file:// 是白的，内联成 data: 才渲染出来。
  if (existsSync(sips)) {
    const secretDir = join(root, 'secret')
    mkdirSync(secretDir, { recursive: true })
    const secret = join(secretDir, 'secret.png')
    writeFileSync(secret, red)
    const escape = join(root, 'escape.html')
    writeFileSync(escape, page(`<img src="file://${secret}" style="width:600px;height:400px">`))
    const escapeOut = join(root, 'shots', 'escape.png')
    const escaped = await capture({ file: escape, out: escapeOut, width: 600, height: 400 })
    assert.equal(escaped.payload.out, escapeOut, escaped.payload.reason)
    assert.equal(hasRed(escapeOut), false, 'a file:// image must not load')
    const inline = join(root, 'inline.html')
    writeFileSync(inline, page(`<img src="data:image/png;base64,${red.toString('base64')}" style="width:600px;height:400px">`))
    const inlineOut = join(root, 'shots', 'inline.png')
    const inlined = await capture({ file: inline, out: inlineOut, width: 600, height: 400 })
    assert.equal(inlined.payload.out, inlineOut, inlined.payload.reason)
    assert.equal(hasRed(inlineOut), true, 'a data: image still renders')
  }

  // 3. 渲染器是 agent 内容的执行点：页面里的远程资源不能被它抓出去。
  const hits = []
  const server = http.createServer((request, response) => {
    hits.push(request.url)
    response.end('ok')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const netSource = join(root, 'net.html')
    writeFileSync(netSource, page(`<img src="http://127.0.0.1:${server.address().port}/pixel">`))
    const netOut = join(root, 'shots', 'net.png')
    const net = await capture({ file: netSource, out: netOut, width: 600, height: 400 })
    assert.equal(net.payload.out, netOut, net.payload.reason)
    await sleep(800)
    assert.deepEqual(hits, [], 'nothing may leave through the renderer')
  } finally {
    server.close()
  }

  // 4. 根外路径被拒：页面和输出目录都不行。
  const outsidePage = join(root, 'outside.html')
  writeFileSync(outsidePage, page('x'))
  const outsideOut = await capture({ file: outsidePage, out: join(outside, 'x.png') })
  assert.equal(outsideOut.status, 403)
  // 页面在根外
  const outsideFile = join(outside, 'page.html')
  writeFileSync(outsideFile, page('x'))
  const outsideSource = await capture({ file: outsideFile, out: join(root, 'shots', 'x.png') })
  assert.equal(outsideSource.status, 403)

  // 5. 超过 8 MB 的页面不截：如实回“没有图”，不拼一条超长命令。
  const huge = join(root, 'huge.html')
  writeFileSync(huge, page('x'.repeat(8 * 1024 * 1024 + 10)))
  const skipped = await capture({ file: huge, out: join(root, 'shots', 'huge.png') })
  assert.equal(skipped.status, 200)
  assert.equal(skipped.payload.out, null)
  assert.match(String(skipped.payload.reason ?? ''), /超过/)

  // 6. 设计稿导出：逻辑视口 × 倍率是输出像素；裁剪在输出像素坐标里；事实一起回。
  const design = join(root, 'design.html')
  writeFileSync(design, page('<div style="width:300px;height:120px;background:#3366ff"></div>'))
  const scaledOut = join(root, 'shots', 'design@2x.png')
  const scaled = await capture({ file: design, out: scaledOut, width: 300, height: 120, scale: 2 })
  assert.equal(scaled.status, 200, scaled.payload.reason)
  assert.equal(scaled.payload.width, 600)
  assert.equal(scaled.payload.height, 240)
  assert.equal(scaled.payload.scale, 2)
  assert.match(scaled.payload.sha256, /^[0-9a-f]{64}$/)
  // 字体环境指纹和 SVG 渲染共用同一份算法：HTML 截图也要能回答“当时有哪些字体”。
  assert.match(scaled.payload.fonts?.sha256 ?? '', /^[0-9a-f]{64}$/)
  assert.ok(Number(scaled.payload.fonts?.faces) > 0)
  const clipped = await capture({
    file: design,
    out: join(root, 'shots', 'design-clip.png'),
    width: 300,
    height: 120,
    scale: 2,
    clip: [10, 20, 60, 40],
  })
  assert.equal(clipped.status, 200, clipped.payload.reason)
  assert.equal(clipped.payload.width, 60)
  assert.equal(clipped.payload.height, 40)
  const badBackground = await capture({
    file: design,
    out: join(root, 'shots', 'bad-bg.png'),
    background: 'not-a-color',
  })
  assert.equal(badBackground.status, 400)

  // 7. 预览内联和页底都在基座：本地 CSS/图片进页面，页底不靠产品改文件。
  const previewDir = join(root, 'preview')
  mkdirSync(join(previewDir, 'assets'), { recursive: true })
  writeFileSync(join(previewDir, 'assets', 'theme.css'), 'html,body{margin:0;background:#e0218a}')
  const previewSource = join(previewDir, 'page.html')
  writeFileSync(previewSource, '<!doctype html><html><head><link rel="stylesheet" href="assets/theme.css"></head><body><div style="height:120px"></div></body></html>')
  const previewOut = join(root, 'shots', 'preview.png')
  const previewed = await capture({ file: previewSource, out: previewOut, width: 300, height: 200, bundle: true, roots: [previewDir] })
  assert.equal(previewed.status, 200, previewed.payload.reason)
  assert.equal(previewed.payload.out, previewOut)
  assert.ok(previewed.payload.bundle?.assets >= 1)
  if (existsSync(sips)) assert.equal(hasRed(previewOut), true, 'local css must be inlined')

  // 页底：首屏是白色，页底那块红色只有把 body 上移后才看得到。
  const tall = join(previewDir, 'tall.html')
  writeFileSync(tall, page('<div style="height:1600px"></div><div style="height:120px;background:#e0218a"></div>'))
  const topOut = join(root, 'shots', 'tall-top.png')
  const bottomOut = join(root, 'shots', 'tall-bottom.png')
  const topShot = await capture({ file: tall, out: topOut, width: 400, height: 300, bundle: true, roots: [previewDir] })
  const bottomShot = await capture({ file: tall, out: bottomOut, width: 400, height: 300, bundle: true, view: 'bottom', roots: [previewDir] })
  assert.equal(topShot.payload.out, topOut, topShot.payload.reason)
  assert.equal(bottomShot.payload.out, bottomOut, bottomShot.payload.reason)
  if (existsSync(sips)) {
    assert.equal(hasRed(topOut), false, 'the first screen stays at the top')
    assert.equal(hasRed(bottomOut), true, 'the bottom view shows the page end')
  }

  console.log('base-rs sandbox capture: ok')
} finally {
  child.kill('SIGTERM')
  rmSync(root, { recursive: true, force: true })
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
}
