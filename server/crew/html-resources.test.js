import assert from 'node:assert/strict'
import test from 'node:test'
import { remoteResourceRefsOf } from './html-resources.js'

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
