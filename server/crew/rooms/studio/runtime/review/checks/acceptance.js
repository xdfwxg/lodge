import { sanitizeUntrusted } from '../../../../../../../shared/untrusted-text.js'
import { CHECK_RED, CHECK_UNRUN } from '../../../acceptance/proofs.js'

const LABELS = {
  failed: '没跑绿',
  timeout: '超时',
  error: '没能执行',
  missing: '没有执行',
  unsupported: '这台机器上跑不了',
}

const outputLine = value => {
  const text = typeof value === 'string' ? value.trim() : ''
  return text === '' ? '' : `\n  ${sanitizeUntrusted(text.slice(-600), 600).replace(/\n/g, '\n  ')}`
}

// 执行官交回的验收检查由平台在交付副本里跑过。它是这一轮的硬标准：
// 任何一条没跑绿，验收员说通过也不算数——改判退回，把命令和输出交给执行官。
// 契约给的例子平台不执行：它们由验收员对照交付的实际输出判，不在这里改判。
export const acceptanceCheck = ({ pending, judgment }) => {
  if (judgment.decision !== 'pass') return null
  const results = Array.isArray(pending?.acceptance) ? pending.acceptance : []
  // 跑红永远算数：执行官自己交的检查在交付上没跑绿，就是这一步没做到。
  // “改动前也绿、实现退回还绿”只排除**通过**的检查：它们证明不了什么，留给验收员亲手核对。
  const red = results.filter(CHECK_RED)
  if (red.length === 0) {
    // 一条都没跑起来：平台自己的执行端口出了问题，不是交付的问题。
    // 这时不能判红、也不能让谁返工——如实停下，等人把执行端口修好再复核。
    const unrun = results.filter(CHECK_UNRUN)
    if (unrun.length === 0) return null
    return {
      platformFault: [
        '平台没能跑这次交付的检查，判定没有形成：',
        ...unrun.slice(0, 3).map(item => `- ${sanitizeUntrusted(item.command ?? '', 300)}：${LABELS[item.status] ?? '没能执行'}${outputLine(item.output)}`),
        '这不是交付的问题，这一轮先停下；执行端口恢复后重新复核。',
      ].join('\n'),
    }
  }
  const lines = red.slice(0, 4).map(item => {
    const label = LABELS[item.status] ?? String(item.status ?? 'unknown')
    const exit = Number.isInteger(item.exit) ? `（退出码 ${item.exit}）` : ''
    return `- ${sanitizeUntrusted(item.command ?? '', 300)}：${label}${exit}${outputLine(item.output)}`
  })
  const more = red.length > lines.length ? `\n- 还有 ${red.length - lines.length} 条没列出来。` : ''
  return {
    replace: {
      ...judgment,
      decision: 'reject',
      reason: [
        '平台在交付上跑出来的结果和契约对不上，这一步不能算通过：',
        ...lines,
        more,
        '把实现改到检查全绿，再重新复核。如果这条命令本身写错了（跑不起来、选项不存在、输出根本不是它打印的），先把命令改对——命令在起点和交付上都跑不起来的，说明不了实现对不对。检查可以改，但不能改成迁就实现；平台会重新验它绑不绑这次改动。',
        '如果契约给的例子和实现不一致，交规划师决定改实现还是改例子；例子由验收员对照实际输出判。',
      ].filter(Boolean).join('\n'),
      platformRejected: 'acceptance',
    },
  }
}
