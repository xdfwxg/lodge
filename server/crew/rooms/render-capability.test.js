import assert from 'node:assert/strict'
import test from 'node:test'
import { refreshRenderCapability, renderFactsOf } from './render-capability.js'

test('render facts only keep the three booleans, and nothing when the base cannot render', () => {
  assert.deepEqual(renderFactsOf({ svg: true, html: false, raster: true }), { svg: true, html: false, raster: true })
  assert.equal(renderFactsOf({ svg: false, html: false, raster: false }), null)
  assert.equal(renderFactsOf(null), undefined)
  assert.equal(renderFactsOf(undefined), undefined)
})

test('a changed capability is written once; an unchanged or unreadable one is left alone', () => {
  const writes = []
  const store = {
    updateRoom: (id, mutate) => {
      const room = writes.at(-1)?.room ?? current
      const draft = { ...room }
      mutate(draft)
      writes.push({ id, room: draft })
      return draft
    },
  }
  let current = { id: 'room-c', render: { svg: true, html: false, raster: true } }

  // 一样：不写。
  const same = refreshRenderCapability({ store, room: current, info: { svg: true, html: false, raster: true } })
  assert.equal(same, current)
  assert.equal(writes.length, 0)

  // 基座后来有了浏览器：写回。
  current = refreshRenderCapability({ store, room: current, info: { svg: true, html: true, raster: true } })
  assert.deepEqual(current.render, { svg: true, html: true, raster: true })
  assert.equal(writes.length, 1)

  // 基座暂时连不上：保留旧事实。
  current = refreshRenderCapability({ store, room: current, info: null })
  assert.deepEqual(current.render, { svg: true, html: true, raster: true })
  assert.equal(writes.length, 1)

  // 基座什么都不能渲染了：清掉，提示词不再承诺。
  current = refreshRenderCapability({ store, room: current, info: { svg: false, html: false, raster: false } })
  assert.equal(current.render, null)
  assert.equal(writes.length, 2)
})
