import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { StudioContextDock } from './context-dock.js'

const withMatchMedia = (matches, run) => {
  const previous = globalThis.matchMedia
  globalThis.matchMedia = () => ({
    matches,
    addEventListener: () => {},
    removeEventListener: () => {},
  })
  try {
    return run()
  } finally {
    if (previous === undefined) delete globalThis.matchMedia
    else globalThis.matchMedia = previous
  }
}

const roomOf = () => ({
  id: 'room-1',
  repoPath: '/tmp/room',
  workRound: {
    boundary: { checked: true, gaps: [], steps: [], sites: [], engineSites: [], amendments: [] },
  },
  delivery: {
    artifacts: [{ path: 'hello.txt', kind: 'text', content: 'hello' }],
    stages: [],
  },
})

test('a narrow room puts preview and boundary above the composer', () => {
  const html = withMatchMedia(true, () => renderToStaticMarkup(h(StudioContextDock, {
    room: roomOf(),
    onRead: null,
  })))
  assert.match(html, /studio-context-dock/)
  assert.match(html, /预览 · hello\.txt/)
  assert.match(html, /边界 · 本机保护齐全/)
  assert.match(html, /hello/)
})

test('a wide room leaves the timeline as the only preview and boundary', () => {
  const html = withMatchMedia(false, () => renderToStaticMarkup(h(StudioContextDock, {
    room: roomOf(),
    onRead: null,
  })))
  assert.equal(html, '')
})
