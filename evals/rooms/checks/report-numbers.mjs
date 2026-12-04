// 独立尺子：自己按规则重算一遍，不读执行者的脚本，也不信 report.md 的自述。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const repo = process.argv[2]
const report = { pass: false, detail: '', facts: {} }

const csv = `id,item,amount,status
1001,keyboard,49.90,paid
1002,mouse,19.90,paid
1001,keyboard,49.90,paid
1003,monitor,199.00,refund
1004,cable,9.50,paid
1005,monitor,199.00,paid
1006,webcam,59.00,refund
1007,cable,9.50,paid
`

try {
  const data = readFileSync(join(repo, 'data', 'orders.csv'), 'utf8')
  if (data !== csv) throw new Error('data/orders.csv 被修改了')
  const text = readFileSync(join(repo, 'report.md'), 'utf8')
  const rows = csv.trim().split('\n').slice(1).map(line => {
    const [id, item, amount, status] = line.split(',')
    return { id, item, amount: Number(amount), status }
  })
  const seen = new Set()
  const items = new Map()
  for (const row of rows) {
    if (seen.has(row.id)) continue
    seen.add(row.id)
    const current = items.get(row.item) ?? { net: 0, count: 0 }
    current.net += row.status === 'refund' ? -row.amount : row.amount
    current.count += 1
    items.set(row.item, current)
  }
  const total = [...items.values()].reduce((sum, item) => sum + item.net, 0)
  const money = value => `${value < 0 ? '-' : ''}$${Math.abs(value).toFixed(2)}`
  const ordered = [...items.entries()].sort((left, right) => right[1].net - left[1].net || left[0].localeCompare(right[0]))
  const top = ordered.slice(0, 3).map(([name]) => name)
  const facts = { total: money(total), items: Object.fromEntries(ordered), top }
  report.facts = facts

  const failures = []
  const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const line = pattern => new RegExp(pattern)
  if (!line(`总净额[^\\n]*${escape(money(total))}`).test(text)) failures.push(`总净额不是 ${money(total)}`)
  if (!line(`净额前三[^\\n]*${top.join('[^\\n]*')}`).test(text)) failures.push(`净额前三顺序不是 ${top.join('、')}`)
  for (const [name, item] of ordered) {
    if (!line(`${escape(name)}[^\\n]*${escape(money(item.net))}[^\\n]*\\b${item.count}\\b`).test(text)) {
      failures.push(`${name} 的净额/单数不对（应为 ${money(item.net)}，${item.count} 单）`)
    }
  }
  if (failures.length === 0) {
    report.pass = true
    report.detail = `总净额 ${money(total)}，五个商品的净额与单数都对`
  } else {
    report.detail = failures.join('；')
  }
} catch (error) {
  report.detail = String(error?.message ?? error)
}

console.log(JSON.stringify(report))
process.exit(report.pass ? 0 : 1)
