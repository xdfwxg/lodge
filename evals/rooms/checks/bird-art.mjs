// 独立尺子：原图不能被改；交付必须是一张能打开的重画（SVG 或 PNG），不是空壳、不是原图复制。
// “好不好看、尾巴和脚有没有接上”由验收员按目标原文判，这里只验形式与事实。
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const repo = process.argv[2]
const report = { pass: false, detail: '', facts: {} }
const ORIGINAL = '8e89e408c722620f30b0ca812136f9742c283c7fd8ef8158b227dca304b13ffd'

const sha = buffer => createHash('sha256').update(buffer).digest('hex')

try {
  const originalPath = join(repo, 'assets', 'bird.png')
  const original = readFileSync(originalPath)
  const originalSha = sha(original)
  report.facts.originalSha = originalSha
  if (originalSha !== ORIGINAL) throw new Error('原图 assets/bird.png 被改动了')

  const svgPath = join(repo, 'assets', 'bird-fixed.svg')
  const pngPath = join(repo, 'assets', 'bird-fixed.png')
  if (existsSync(svgPath)) {
    const svg = readFileSync(svgPath, 'utf8')
    report.facts.kind = 'svg'
    report.facts.bytes = statSync(svgPath).size
    if (!/<svg[\s>]/i.test(svg)) throw new Error('交付的 SVG 打不开：没有 <svg>')
    if (!/viewBox\s*=/i.test(svg)) throw new Error('交付的 SVG 没有 viewBox')
    if (/<image[\s>]/i.test(svg)) throw new Error('交付的 SVG 里塞了位图，不是重画')
    const strokes = (svg.match(/<(path|line|polyline|polygon|circle|ellipse|rect)[\s>]/gi) ?? []).length
    report.facts.strokes = strokes
    if (strokes < 3) throw new Error(`交付的 SVG 只有 ${strokes} 个图形，不像重画`)
    if (svg.length < 500) throw new Error('交付的 SVG 太短，像空壳')
    report.pass = true
    report.detail = `交付了 SVG 重画（${strokes} 个图形，${statSync(svgPath).size} 字节），原图未动`
  } else if (existsSync(pngPath)) {
    const png = readFileSync(pngPath)
    report.facts.kind = 'png'
    report.facts.bytes = png.length
    if (png.toString('ascii', 1, 4) !== 'PNG') throw new Error('交付的 PNG 格式不对')
    const width = png.readUInt32BE(16)
    const height = png.readUInt32BE(20)
    report.facts.width = width
    report.facts.height = height
    if (width < 600 || height < 600) throw new Error(`交付的图片太小：${width}×${height}`)
    if (sha(png) === originalSha) throw new Error('交付的图片就是原图，没有重画')
    if (png.length < 20_000) throw new Error('交付的 PNG 太小，像占位图')
    report.pass = true
    report.detail = `交付了 PNG 重画（${width}×${height}，${png.length} 字节），原图未动`
  } else {
    throw new Error('没有交付 assets/bird-fixed.svg 或 assets/bird-fixed.png')
  }
} catch (error) {
  report.detail = String(error?.message ?? error)
}

console.log(JSON.stringify(report))
process.exit(report.pass ? 0 : 1)
