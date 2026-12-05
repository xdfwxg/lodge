import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MentionText } from './primitives.js'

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
