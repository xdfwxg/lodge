// 基座自带的渲染能力：真 SVG → PNG；尺寸、倍率、背景、裁剪和事实都对。
// 还要证明它在成员沙箱里能跑（路径读得到、系统字体读得到），否则引擎拿不到这个能力。
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = dirname(fileURLToPath(import.meta.url))
const exe = process.platform === 'win32' ? '.exe' : ''
const baseBin = process.env.LODGE_BASE_RS_BIN ?? join(dir, 'target', 'debug', `lodge-base-slice${exe}`)
const renderBin = join(dirname(baseBin), `lodge-render${exe}`)
const port = 22700 + Math.floor(Math.random() * 300)
const baseUrl = `http://127.0.0.1:${port}`
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const root = mkdtempSync(join(tmpdir(), 'lodge-render-root-'))
const dataDir = mkdtempSync(join(tmpdir(), 'lodge-render-data-'))
const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="0 0 120 80">
  <rect width="120" height="80" fill="#ffffff"/>
  <circle cx="30" cy="40" r="20" fill="#ff0000"/>
  <text x="70" y="45" font-family="-apple-system, sans-serif" font-size="18" fill="#111111">Hi</text>
</svg>`
mkdirSync(join(root, 'art'), { recursive: true })
mkdirSync(join(root, 'out'), { recursive: true })
writeFileSync(join(root, 'art', 'bird.svg'), svg)
writeFileSync(join(root, 'art', 'blue.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="#0000ff"/></svg>')

const run = (args, options = {}) => execFileSync(renderBin, args, {
  encoding: 'utf8',
  timeout: 60_000,
  ...options,
})

const pngSize = file => {
  const bytes = readFileSync(file)
  assert.equal(bytes.subarray(1, 4).toString(), 'PNG')
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

const redAt = (file, x, y) => {
  const bmp = `${file}.bmp`
  execFileSync('/usr/bin/sips', ['-s', 'format', 'bmp', file, '--out', bmp], { timeout: 20_000 })
  const bytes = readFileSync(bmp)
  const offset = bytes.readUInt32LE(10)
  const width = bytes.readInt32LE(18)
  const rawHeight = bytes.readInt32LE(22)
  const height = Math.abs(rawHeight)
  // sips 写出的是 top-down BMP（高度为负），行序和坐标一致；正高度才是从下往上。
  const row = rawHeight < 0 ? y : height - 1 - y
  const bytesPerPixel = Math.max(3, Math.floor(bytes.readUInt16LE(28) / 8))
  const at = offset + (row * width + x) * bytesPerPixel
  return { b: bytes[at], g: bytes[at + 1], r: bytes[at + 2] }
}

const facts = JSON.parse(run([
  join(root, 'art', 'bird.svg'),
  join(root, 'out', 'bird@2x.png'),
  '--width', '120',
  '--scale', '2',
  '--background', '#ffffff',
  '--json',
]))
assert.equal(facts.ok, true)
assert.equal(facts.width, 240)
assert.equal(facts.height, 160)
assert.equal(facts.scale, 2)
assert.equal(facts.format, 'png')
assert.match(facts.sha256, /^[0-9a-f]{64}$/)
assert.equal(facts.renderer, 'resvg 0.50')
assert.ok(facts.fonts.faces > 0, 'system fonts are loaded')
assert.deepEqual(pngSize(join(root, 'out', 'bird@2x.png')), { width: 240, height: 160 })
const circle = redAt(join(root, 'out', 'bird@2x.png'), 60, 80)
assert.ok(circle.r > 200 && circle.g < 80 && circle.b < 80, `circle should be red: ${JSON.stringify(circle)}`)

// 裁剪是最终画布上的像素坐标：输出只看这一块。
const clipped = JSON.parse(run([
  join(root, 'art', 'bird.svg'),
  join(root, 'out', 'circle.png'),
  '--width', '120',
  '--scale', '2',
  '--clip', '20,40,60,60',
  '--json',
]))
assert.equal(clipped.width, 60)
assert.equal(clipped.height, 60)
assert.deepEqual(pngSize(join(root, 'out', 'circle.png')), { width: 60, height: 60 })

// 比较两张图：同尺寸给出 changed / ratio / 差异图；同一张图必须是 0。
const blue = JSON.parse(run([
  join(root, 'art', 'blue.svg'),
  join(root, 'out', 'blue.png'),
  '--width', '120',
  '--scale', '2',
  '--json',
]))
assert.equal(blue.ok, true)
const same = JSON.parse(run([
  'compare',
  join(root, 'out', 'bird@2x.png'),
  join(root, 'out', 'bird@2x.png'),
  '--json',
]))
assert.equal(same.changed, 0)
assert.equal(same.ratio, 0)
const different = JSON.parse(run([
  'compare',
  join(root, 'out', 'bird@2x.png'),
  join(root, 'out', 'blue.png'),
  '--out', join(root, 'out', 'diff.png'),
  '--json',
]))
assert.equal(different.width, 240)
assert.equal(different.height, 160)
assert.ok(different.changed > 0)
assert.ok(different.ratio > 0)
assert.match(different.sha256, /^[0-9a-f]{64}$/)
assert.equal(existsSync(join(root, 'out', 'diff.png')), true)

// 透明设计稿用棋盘格预览：两块底纹像素不同，且不透明。
writeFileSync(join(root, 'art', 'dot.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><circle cx="24" cy="24" r="10" fill="#3366ff"/></svg>')
const checker = JSON.parse(run([
  join(root, 'art', 'dot.svg'),
  join(root, 'out', 'checker.png'),
  '--width', '48',
  '--background', 'checker',
  '--json',
]))
assert.equal(checker.background, 'checker')
const first = redAt(join(root, 'out', 'checker.png'), 0, 0)
const second = redAt(join(root, 'out', 'checker.png'), 12, 0)
assert.notDeepEqual(first, second)
assert.ok(first.r > 200 && second.r > 200)

// 解析不了要明确失败，不产出空图。
let failed = false
try {
  execFileSync(renderBin, [join(root, 'art', 'broken.svg'), join(root, 'out', 'x.png')], { encoding: 'utf8', stdio: 'pipe' })
} catch (error) {
  failed = true
  assert.notEqual(error.status, 0)
  assert.match(String(error.stderr), /SVG 解析不了|读不到输入/)
}
assert.equal(failed, true)

const child = spawn(baseBin, ['--port', String(port), '--db', join(dataDir, 'base.db')], {
  stdio: ['ignore', 'inherit', 'inherit'],
  env: { ...process.env, LODGE_WORK_ROOTS: root },
})

const waitFor = async (check, label, tries = 100) => {
  for (let index = 0; index < tries; index += 1) {
    if (await check()) return
    await sleep(100)
  }
  throw new Error(`timeout: ${label}`)
}

try {
  await waitFor(async () => {
    try {
      const response = await fetch(`${baseUrl}/api/health`)
      return response.ok
    } catch {
      return false
    }
  }, 'base health')
  const health = await (await fetch(`${baseUrl}/api/health`)).json()
  assert.equal(health.render.svg, true)
  assert.equal(typeof health.render.html, 'boolean')
  assert.equal(health.render.raster, true)
  assert.equal(health.render.renderer, 'resvg 0.50')
  assert.equal(health.render.bin, renderBin)
  assert.equal(existsSync(health.render.bin), true)

  // 成员沙箱里执行：二进制在成员工作区里（产品建房时放进去），系统字体也能读到。
  mkdirSync(join(root, '.lodge', 'bin'), { recursive: true })
  copyFileSync(renderBin, join(root, '.lodge', 'bin', `lodge-render${exe}`))
  const sandbox = await (await fetch(`${baseUrl}/api/sandbox/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      work: root,
      command: `.lodge/bin/lodge-render${exe} art/bird.svg out/in-sandbox.png --width 60 --json`,
      roots: [root],
      timeoutMs: 60_000,
    }),
  })).json()
  assert.equal(sandbox.code, 0)
  const inSandbox = JSON.parse(String(sandbox.stdout).trim())
  assert.equal(inSandbox.ok, true)
  assert.equal(inSandbox.width, 60)
  assert.ok(inSandbox.fonts.faces > 0, 'sandboxed render can read system fonts')
  assert.deepEqual(pngSize(join(root, 'out', 'in-sandbox.png')), { width: 60, height: 40 })
  console.log('render capability: ok')
} finally {
  child.kill('SIGTERM')
  await sleep(200)
  rmSync(root, { recursive: true, force: true })
  rmSync(dataDir, { recursive: true, force: true })
}
