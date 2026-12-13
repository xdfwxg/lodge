import { MAX_EXAMPLE_FIELD, ambiguousExampleOf, ambiguousExampleText } from '../../../../shared/contract.js'

// 契约修改：把一条要求改成检查证明（带例子）或人工判断。
export const amendAcceptance = ({ args }) => {
  const outcomeId = String(args.outcomeId ?? '').trim().slice(0, 40)
  if (outcomeId === '') return { ok: false, text: '缺少 outcomeId：要改契约里的哪条要求。' }
  if (args.kind === 'evidence') {
    // 一组例子：老的单条写法也认，归一化后一律是数组。
    const raw = Array.isArray(args.examples)
      ? args.examples
      : (args.input === undefined && args.expect === undefined ? [] : [{ input: args.input, expect: args.expect }])
    // 存的必须是那条要原样跑的命令：截断后平台跑的是另一条命令，会判出假的“没做到”。
    for (const item of raw) {
      for (const field of ['input', 'expect']) {
        const value = typeof item?.[field] === 'string' ? item[field].trim() : ''
        if (value.length > MAX_EXAMPLE_FIELD) {
          return { ok: false, text: `例子的 ${field} 太长（${value.length} 字，上限 ${MAX_EXAMPLE_FIELD}）：把长命令写进仓库里的脚本，例子只调用它。` }
        }
      }
    }
    const examples = raw
      .map(item => ({ input: String(item?.input ?? '').trim().slice(0, 200), expect: String(item?.expect ?? '').trim().slice(0, 200) }))
      .filter(item => item.input !== '' && item.expect !== '')
      .slice(0, 4)
    if (examples.length === 0) return { ok: false, text: 'kind=evidence 要给例子：examples 里每项写 input 和 expect。' }
    const ambiguous = examples.map(ambiguousExampleOf).find(hit => hit !== null)
    if (ambiguous !== undefined && ambiguous !== null) return { ok: false, text: ambiguousExampleText(ambiguous) }
    return {
      ok: true,
      text: `已收到契约修改：[${outcomeId}] 改为要检查证明（${examples.length} 个例子）`,
      structured: { ok: true, kind: 'contract', outcomeId },
    }
  }
  if (args.kind === 'judgment') {
    const why = String(args.why ?? '').trim().slice(0, 300)
    if (why === '') return { ok: false, text: 'kind=judgment 需要写清 why。' }
    return {
      ok: true,
      text: `已收到契约修改：[${outcomeId}] 改为人工判断`,
      structured: { ok: true, kind: 'contract', outcomeId },
    }
  }
  return { ok: false, text: 'kind 只能是 evidence 或 judgment。' }
}
