import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { bundleHtml, remoteResourceRefsOf } from './html-bundle.js'

test('local css, images and scripts are inlined; remote and missing paths stay out', () => {
  const root = mkdtempSync(join(tmpdir(), 'lodge-bundle-'))
  try {
    mkdirSync(join(root, 'assets'), { recursive: true })
    writeFileSync(join(root, 'assets', 'bg.png'), Buffer.from([1, 2, 3]))
    writeFileSync(join(root, 'assets', 'photo.jpg'), Buffer.from([4, 5, 6]))
    writeFileSync(join(root, 'assets', 'app.js'), 'console.log("ok")')
    writeFileSync(join(root, 'assets', 'app.mjs'), 'export const ok = true')
    writeFileSync(join(root, 'assets', 'style.css'), '.a{background:url(bg.png)}')
    writeFileSync(join(root, 'index.html'), [
      '<html><head>',
      '<link rel="stylesheet" href="assets/style.css">',
      '<link rel="stylesheet" href="https://example.com/x.css">',
      '</head><body>',
      '<img src="assets/photo.jpg">',
      '<img src="../outside.png">',
      '<script src="assets/app.js"></script>',
      '<script type="module" src="assets/app.mjs"></script>',
      '</body></html>',
    ].join('\n'))
    const bundled = bundleHtml({ file: join(root, 'index.html'), root })
    assert.match(bundled.html, /data:image\/png;base64/)
    assert.match(bundled.html, /data:image\/jpeg;base64/)
    assert.match(bundled.html, /console\.log\("ok"\)/)
    assert.equal(bundled.html.includes('href="assets/style.css"'), false)
    assert.match(bundled.html, /https:\/\/example\.com\/x\.css/)
    assert.match(bundled.html, /\.\.\/outside\.png/)
    assert.ok(bundled.assets >= 4)
    // module 脚本有相对 import，内联会断：保持原样，并记进 missing 让预览说明缺口。
    assert.match(bundled.html, /type="module" src="assets\/app\.mjs"/)
    assert.ok(bundled.missing.includes('assets/app.mjs'))
    assert.ok(bundled.missing.includes('https://example.com/x.css'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a file outside the workspace is never read', () => {
  const root = mkdtempSync(join(tmpdir(), 'lodge-bundle-'))
  const outside = mkdtempSync(join(tmpdir(), 'lodge-bundle-outside-'))
  try {
    writeFileSync(join(outside, 'secret.png'), Buffer.from([9, 9, 9]))
    writeFileSync(join(root, 'index.html'), `<img src="${join(outside, 'secret.png')}">`)
    const bundled = bundleHtml({ file: join(root, 'index.html'), root })
    assert.equal(bundled.html.includes('data:image/png'), false)
    assert.equal(bundled.assets, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test('remote resources are found, local links and inline data are not', () => {
  const html = [
    '<link rel="stylesheet" href="https://cdn.example.com/app.css">',
    '<link rel="stylesheet" href="style.css">',
    '<script src="//cdn.example.com/app.js"></script>',
    '<script src="app.js"></script>',
    '<img src="https://cdn.example.com/bird.png" srcset="https://cdn.example.com/bird@2x.png 2x">',
    '<img src="data:image/png;base64,AAAA">',
    '<a href="https://example.com/docs">文档</a>',
    '<div style="background:url(https://cdn.example.com/bg.png)"></div>',
    '<style>@font-face{src:url("https://fonts.example.com/x.woff2")}</style>',
  ].join('\n')
  assert.deepEqual(remoteResourceRefsOf(html), [
    'https://cdn.example.com/app.css',
    '//cdn.example.com/app.js',
    'https://cdn.example.com/bird.png',
    'https://cdn.example.com/bird@2x.png',
    'https://cdn.example.com/bg.png',
    'https://fonts.example.com/x.woff2',
  ])
})
