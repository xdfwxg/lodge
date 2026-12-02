import { sanitizeUntrusted } from '../../../../../../../shared/untrusted-text.js'
import { CHECK_RED, CHECK_UNRUN, EXAMPLE_RED, proofRedOf } from '../../../acceptance/proofs.js'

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
// 契约自己给的例子也是同一档：平台原样跑过这个输入，输出和要求的不一样就是没做到。
export const acceptanceCheck = ({ pending, judgment }) => {
  if (judgment.decision !== 'pass') return null
  const results = Array.isArray(pending?.acceptance) ? pending.acceptance : []
  // 跑红永远算数：执行官自己交的检查在交付上没跑绿，就是这一步没做到。
  // “改动前也绿、实现退回还绿”只排除**通过**的检查：它们证明不了什么，留给验收员亲手核对。
  // 红只有两种：检查没跑绿（执行官）；检查全绿、契约例子没对上（两份证明打架，规划师）。
  const redItems = results.filter(proofRedOf)
  if (redItems.length === 0) {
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
  // 谁的错只看一件事：契约自己的例子在交付上成不成立。
  // 例子跑不上（哪怕执行官选的检查也同时跑红）→ 契约先被怀疑，交契约的主人（规划师）判；
  // 它手里有平台的实测输出，能说“例子写错了”或者“实现没做到”（后者再派回执行官）。
  // 只有检查红、例子成立 → 执行官。
  // 真房：规划师把一句人话写成例子，执行官照抄成检查，红的是那条抄来的命令——
  // 平台把执行官退了三轮，它没错。两份证明有一份是契约的，就先问契约的主人。
  const exampleRed = redItems.some(EXAMPLE_RED)
  const owner = exampleRed ? 'example' : 'acceptance'
  const red = redItems.filter(CHECK_RED)
  // 例子没对上的条目都列出来，不管它的检查红没红：规划师要看到契约自己的那份观察。
  const redExamples = redItems.filter(EXAMPLE_RED)
  const lines = red.slice(0, 4).map(item => {
    const label = LABELS[item.status] ?? String(item.status ?? 'unknown')
    const exit = Number.isInteger(item.exit) ? `（退出码 ${item.exit}）` : ''
    return `- ${sanitizeUntrusted(item.command ?? '', 300)}：${label}${exit}${outputLine(item.output)}`
  })
  // 一组例子里没对上的那几条逐条列出来：输入、期望、实际，执行官照着就能复现。
  const exampleLines = redExamples.flatMap(item => {
    const failures = Array.isArray(item.exampleProbe?.failures) ? item.exampleProbe.failures : []
    return failures.slice(0, 3).map(failure => (
      `- 契约例子 [${sanitizeUntrusted(item.id ?? '', 40)}]：期望「${sanitizeUntrusted(failure.expect ?? '', 200)}」，实际「${sanitizeUntrusted(failure.actual ?? '', 200)}」（输入：${sanitizeUntrusted(failure.input ?? '', 200)}）`
    ))
  }).slice(0, 6)
  const totalProblems = red.length + redExamples.reduce(
    (sum, item) => sum + Math.max(1, Array.isArray(item.exampleProbe?.failures) ? item.exampleProbe.failures.length : 0),
    0,
  )
  const shown = lines.length + exampleLines.length
  const more = totalProblems > shown ? `\n- 还有 ${totalProblems - shown} 条没列出来。` : ''
  return {
    replace: {
      ...judgment,
      decision: 'reject',
      reason: [
        '平台在交付上跑出来的结果和契约对不上，这一步不能算通过：',
        ...lines,
        ...exampleLines,
        more,
        owner === 'example'
          ? '契约自己的例子在交付上跑不上——两份证明有一份是契约的，平台先把这一步交给契约的主人：例子写错了就照实改，实现没做到就退回执行官。'
          : '把实现改到检查全绿、例子也成立，再重新复核。如果这条命令本身写错了（跑不起来、选项不存在、输出根本不是它打印的），先把命令改对——命令在起点和交付上都跑不起来的，说明不了实现对不对。检查可以改，但不能改成迁就实现；平台会重新验它绑不绑这次改动。',
        ...(owner === 'example'
          ? []
          : ['如果确认是契约的例子本身写错了，如实说明，不要改例子——契约的修改由规划师决定。']),
      ].filter(Boolean).join('\n'),
      platformRejected: owner,
    },
  }
}
