import { reproBundleOf } from '../../../../shared/repro-bundle.js'

// 复现包是一个能带走的 JSON：边界指纹、机器检查、输出哈希、重跑命令。
// 内容只来自交付里已有的事实，界面不重算。
export const reproBundleText = (room, delivery) => {
  const bundle = reproBundleOf({ room, delivery })
  return bundle === null ? '' : `${JSON.stringify(bundle, null, 2)}\n`
}

export const downloadReproBundle = (room, delivery) => {
  const text = reproBundleText(room, delivery)
  if (text === '') return false
  if (typeof document === 'undefined' || typeof URL === 'undefined') return false
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  const safe = String(delivery?.name ?? room?.name ?? 'room')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .slice(0, 60)
  anchor.href = url
  anchor.download = `${safe}-复现包.json`
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
  return true
}
