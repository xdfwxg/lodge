import { createElement as h, useEffect, useState } from 'react'
import { Markdown } from '../../message-cards.js'
import { CodePanel } from '../../primitives.js'
import { artifactKindOf } from '../../../../shared/artifact.js'

export const kindOf = artifact => artifact?.kind ?? artifactKindOf(artifact?.path)

// 结果卡和窄屏预览读同一份“先看哪个产物、正文从哪来”的规则。
const primaryArtifactOf = delivery => {
  const artifacts = Array.isArray(delivery?.artifacts) ? delivery.artifacts : []
  return artifacts.find(artifact => artifact.role === 'render') ??
    artifacts.find(artifact => kindOf(artifact) !== 'file') ??
    artifacts[0] ??
    null
}

export function DeliveryPreview({ kind, content, image, alt }) {
  if (image !== null) {
    return h('div', { className: 'studio-delivery-preview studio-delivery-preview-image' },
      h('img', { className: 'studio-delivery-image', src: image, alt }))
  }
  if (content === '') return null
  const code = kind !== 'document'
  return h('div', {
    className: code ? 'studio-delivery-preview studio-delivery-preview-code' : 'studio-delivery-preview',
    role: 'region',
    tabIndex: 0,
    'aria-label': '交付结果预览',
  },
  code
    ? h(CodePanel, {
      label: '文本',
      text: content,
      wrap: true,
      bodyClassName: 'studio-delivery-text',
      copyAriaLabel: '复制文本',
    })
    : h(Markdown, { text: content }))
}

// 同一个产物在结果卡和窄屏预览里只取一次：两处同时挂载时共用同一个请求。
// 只留最近 20 个，长会话不会把每次交付的正文都攒在内存里。
const READ_CACHE = new Map()
const READ_LIMIT = 20
// 同一条路径在返工后会换内容：版本进键，旧交付的缓存不能盖住新交付。
const readOnce = (roomId, path, version, onRead) => {
  const key = `${roomId}\u0000${version}\u0000${path}`
  if (!READ_CACHE.has(key)) {
    if (READ_CACHE.size >= READ_LIMIT) READ_CACHE.delete(READ_CACHE.keys().next().value)
    const promise = Promise.resolve(onRead(roomId, path))
    READ_CACHE.set(key, promise)
    promise.catch(() => READ_CACHE.delete(key))
  }
  return READ_CACHE.get(key)
}

export function usePrimaryPreview(delivery, onRead) {
  const artifact = primaryArtifactOf(delivery)
  const kind = artifact === null ? null : kindOf(artifact)
  const embedded = typeof artifact?.content === 'string' ? artifact.content : ''
  const version = `${delivery?.completedAt ?? ''}\u0000${delivery?.commit ?? ''}`
  const [loaded, setLoaded] = useState(null)
  useEffect(() => {
    setLoaded(null)
    if (artifact === null || kind === 'file' || embedded !== '' || typeof onRead !== 'function') return undefined
    let active = true
    void readOnce(delivery?.roomId, artifact.path, version, onRead)
      .then(result => {
        if (active && (typeof result?.text === 'string' || typeof result?.base64 === 'string')) setLoaded(result)
      })
      .catch(() => {})
    return () => { active = false }
  }, [delivery?.roomId, version, artifact?.path, kind, embedded, onRead])
  const content = kind === 'document' || kind === 'text'
    ? (embedded !== '' ? embedded : (loaded?.text ?? ''))
    : ''
  const image = kind === 'image' && typeof loaded?.base64 === 'string' && loaded.base64 !== ''
    ? `data:${loaded.mime ?? 'application/octet-stream'};base64,${loaded.base64}`
    : null
  return {
    artifact,
    kind,
    content,
    image,
    alt: artifact?.relativePath ?? artifact?.path ?? '',
    hasPreview: content !== '' || image !== null,
  }
}

// 窄屏输入条上方的预览：和结果卡同一份产物、同一份读取缓存，只是位置不同。
export function StudioResultPreview({ delivery, onRead }) {
  const preview = usePrimaryPreview(delivery, onRead)
  if (!preview.hasPreview) {
    return h('p', { className: 'crew-field-hint' }, '结果需要在结果卡里查看。')
  }
  return h(DeliveryPreview, preview)
}
