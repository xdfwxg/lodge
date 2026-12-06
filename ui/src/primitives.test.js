import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CodePanel, FilePathText, MarkdownText, MentionText } from './primitives.js'

test('a member name with a space is still one mention pill', () => {
  const html = renderToStaticMarkup(createElement(MentionText, {
    text: '@Claude Code 第 2 步「写 hello.txt」交给你。',
    mentions: ['Claude Code', '验收员'],
  }))
  assert.match(html, /class="crew-mention"[^>]*>@Claude Code</)
  assert.match(html, /第 2 步「写 hello.txt」交给你。/)
})

test('an unknown mention stays plain text', () => {
  const html = renderToStaticMarkup(createElement(MentionText, {
    text: '@不存在的成员 看一下',
    mentions: ['Claude Code'],
  }))
  assert.doesNotMatch(html, /crew-mention/)
  assert.match(html, /@不存在的成员 看一下/)
})

test('a file path in inline code becomes a button, a command does not', () => {
  const html = renderToStaticMarkup(createElement(MarkdownText, {
    text: '改了 `hello.txt`，命令是 `npm test`。',
    labels: {},
    fileRoot: '/work/room',
    onOpenFile: () => {},
  }))
  assert.match(html, /<button[^>]*class="md-file-link"[^>]*>hello\.txt<\/button>/)
  assert.doesNotMatch(html, /md-file-link[^>]*>npm test/)
})

test('a path inside a fenced block is code, not a link', () => {
  const html = renderToStaticMarkup(createElement(MarkdownText, {
    text: '```\nhello.txt\n```',
    labels: {},
    fileRoot: '/work/room',
    onOpenFile: () => {},
  }))
  assert.doesNotMatch(html, /md-file-link/)
  assert.match(html, /<pre/)
})

test('a fenced block has a language header and a copy action', () => {
  const html = renderToStaticMarkup(createElement(MarkdownText, {
    text: '```js\nconst a = 1\n```',
    labels: { code: { copyLabel: '复制', copiedLabel: '已复制' } },
  }))
  assert.match(html, /class="code-panel-head"/)
  assert.match(html, /class="code-panel-label"[^>]*>js</)
  assert.match(html, /class="code-panel-copy"[^>]*>复制</)
  assert.match(html, /const a = 1/)
})

test('a plain code panel has the same header and copy action', () => {
  const html = renderToStaticMarkup(createElement(CodePanel, {
    label: '命令',
    text: 'npm test',
    wrap: true,
    copyAriaLabel: '复制命令',
  }))
  assert.match(html, /class="code-panel-head"/)
  assert.match(html, /class="code-panel-label"[^>]*>命令</)
  assert.match(html, /aria-label="复制命令"/)
  assert.match(html, /npm test/)
})

test('a relative path needs the room folder; an absolute path does not', () => {
  const html = renderToStaticMarkup(createElement(MarkdownText, {
    text: '看 `src/app.js` 和 `/tmp/app.js`。',
    labels: {},
    onOpenFile: () => {},
  }))
  assert.doesNotMatch(html, /md-file-link[^>]*>src\/app\.js/)
  assert.match(html, /md-file-link[^>]*>\/tmp\/app\.js/)
})

test('plain text turns a file path into a button and leaves commands and domains alone', () => {
  const html = renderToStaticMarkup(createElement(FilePathText, {
    text: '亲手读了 /Users/me/work/hello.txt：cat 输出 hello；npm test 和 example.com 不动。',
    fileRoot: '/work/room',
    onOpenFile: () => {},
  }))
  assert.match(html, /md-file-link[^>]*>\/Users\/me\/work\/hello\.txt<\/button>：/)
  assert.match(html, /npm test 和 example\.com 不动/)
})
