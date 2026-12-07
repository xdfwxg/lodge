import { createElement as h, useEffect, useState } from 'react'
import { timeOf } from '../../view-format.js'
import { runMetricsOf, stepTimeTextOf, toolLabelOf } from '../run-metrics.js'

const KIND_LABEL = { read: '读', write: '写', exec: '跑', gate: '判' }

const elapsedOf = (from, now) => {
  if (!Number.isFinite(from)) return ''
  const seconds = Math.max(0, Math.floor((now - from) / 1000))
  if (seconds < 3) return ''
  const minutes = Math.floor(seconds / 60)
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`
}

const uniqueTargetsOf = (activities, action) => new Set(
  activities
    .filter(activity => activity.meta?.action === action)
    .map(activity => String(activity.meta?.target ?? '').trim())
    .filter(Boolean),
)

const diffStatOf = diff => {
  let add = 0
  let del = 0
  for (const line of String(diff ?? '').split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) add += 1
    if (line.startsWith('-') && !line.startsWith('---')) del += 1
  }
  return { add, del }
}

// 一次工具调用不是一条发言；连着的几次调用收成时间线里的一行，收起时也能看到刚做了什么。
// 折起来是“执行官 · 跑了 5 条命令，改了 3 个文件 +22 −4”，展开才是每一步。
export function ProcessGroup({ room, activities, member, isLatest = false, onForgetMemory = null, showMember = true }) {
  const [now, setNow] = useState(Date.now())
  const metricsOf = isLatest ? runMetricsOf(room, now) : null
  const last = activities[activities.length - 1] ?? null
  // 这位成员此刻还在不在做，只问服务端的投影；卡住、交回、丢掉的派工都不算在跑，
  // 否则上一次工具活动会把计时器永远留着。
  const work = room?.workState
  const workingMemberId = work?.phase === 'acting'
    ? work.acting?.memberId
    : work?.phase === 'waiting' ? work.waitingOn?.memberId : null
  const open = isLatest && typeof workingMemberId === 'string' && workingMemberId === last?.authorId
  const live = isLatest && room?.state === 'active' && room?.needsYou == null && (open || Date.now() - (last?.ts ?? 0) < 5 * 60_000)
  // 这一步的耗时要在房间里有人、没人时都往前走：慢是事实，不能只在成员有活动时计时。
  const ticking = isLatest && room?.state === 'active'
  useEffect(() => {
    if (!ticking) return undefined
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [ticking])
  const labels = activities.map(toolLabelOf)
  const commands = activities.filter(activity => activity.meta?.action === 'exec').length
  const writes = uniqueTargetsOf(activities, 'write').size || activities.filter(activity => activity.meta?.action === 'write').length
  const reads = uniqueTargetsOf(activities, 'read').size || activities.filter(activity => activity.meta?.action === 'read').length
  const gates = activities.filter(activity => activity.meta?.action === 'gate').length
  const allMessages = Array.isArray(room?.messages) ? room.messages : []
  const lastIndex = allMessages.findIndex(message => message.id === last?.id)
  const evidence = lastIndex < 0
    ? null
    : allMessages.slice(lastIndex + 1).find(message => (
      message.kind === 'evidence' &&
      message.authorId === member?.id &&
      typeof message.meta?.diff === 'string'
    ))
  const diff = evidence === null || evidence === undefined ? { add: 0, del: 0 } : diffStatOf(evidence.meta.diff)
  const parts = []
  if (commands > 0) parts.push(`跑了 ${commands} 条命令`)
  if (writes > 0) parts.push(`改了 ${writes} 个文件`)
  if (commands === 0 && writes === 0 && reads > 0) parts.push(`读了 ${reads} 个文件`)
  // 判定也是这一步做过的操作：有命令或改动时不能把它从摘要里吞掉，否则数字和展开行对不上。
  if (gates > 0) parts.push(`提交了 ${gates} 次判定`)
  const what = parts.length > 0
    ? parts.join('，')
    : labels.length === 1 ? labels[0] : `${labels.length} 次操作 · ${labels[labels.length - 1]}`
  const doneElapsed = live ? '' : elapsedOf(activities[0]?.ts, last?.ts)
  const elapsed = live ? elapsedOf(last?.ts, now) : (doneElapsed === '' ? '' : `用时 ${doneElapsed}`)
  const metrics = isLatest && metricsOf !== null
    ? [
      stepTimeTextOf(metricsOf.stepElapsedMs),
      metricsOf.usage,
      metricsOf.reworks > 0 ? `重做 ${metricsOf.reworks} 次` : '',
      metricsOf.human > 0 ? `你介入 ${metricsOf.human} 次` : '',
      metricsOf.memoryCount > 0 ? `参考 ${metricsOf.memoryCount} 条记忆` : '',
    ].filter(Boolean).join(' · ')
    : ''
  return h('details', { className: 'crew-fold crew-process' },
    h('summary', null,
      live ? h('span', { className: 'crew-process-live', 'aria-hidden': true }) : null,
      h('span', { className: 'crew-process-summary' },
        showMember ? `${member?.name ?? '成员'} · ${what}` : what,
        diff.add > 0 || diff.del > 0
          ? h('span', { className: 'crew-process-diff' },
            diff.add > 0 ? h('span', { className: 'crew-process-diff-add' }, `+${diff.add}`) : null,
            diff.del > 0 ? h('span', { className: 'crew-process-diff-del' }, `−${diff.del}`) : null)
          : null,
        elapsed === '' ? null : ` · ${elapsed}`),
      h('span', { className: 'crew-process-chevron', 'aria-hidden': 'true' }, '›')),
    h('div', { className: 'crew-process-body' },
      h('table', { className: 'crew-tool-table' },
        h('caption', null, '这一步做过的操作'),
        h('colgroup', null,
          h('col', { className: 'crew-tool-col-kind' }),
          h('col', { className: 'crew-tool-col-label' }),
          h('col', { className: 'crew-tool-col-time' }),
          h('col', { className: 'crew-tool-col-state' })),
        h('tbody', null, activities.map(activity => {
          // 只有提交失败才是“这一步出了事”；命令返回非零是探索的一部分，不当红色失败。
          const failed = activity.meta?.ok === false && activity.meta?.action === 'gate'
          const note = activity.meta?.ok === false && !failed ? '命令返回非零；探索里的正常失败' : ''
          return h('tr', {
            key: activity.id,
            className: 'crew-tool-row',
            'data-ok': failed ? 'false' : 'true',
          },
        h('td', { className: 'crew-tool-cell-kind' },
          h('span', { className: 'crew-tool-kind', 'data-kind': String(activity.meta?.action ?? ''), 'aria-hidden': 'true' }, KIND_LABEL[String(activity.meta?.action ?? '')] ?? '·')),
        h('td', { className: 'crew-tool-cell-label' },
          h('span', { className: 'crew-tool-label', title: toolLabelOf(activity) }, toolLabelOf(activity))),
        h('td', { className: 'crew-tool-cell-time' },
          h('span', { className: 'crew-tool-time' }, timeOf(activity.ts))),
        h('td', { className: 'crew-tool-cell-state' },
          h('span', {
            className: 'crew-tool-state',
            'data-ok': failed ? 'false' : 'true',
            title: note === '' ? undefined : note,
          }, failed ? '失败' : '')))
        }))),
      metrics === '' ? null : h('p', { className: 'crew-process-meta' }, metrics),
      metricsOf !== null && metricsOf.memoryCount > 0 && onForgetMemory !== null
        ? h('button', { type: 'button', className: 'crew-link', onClick: () => { void onForgetMemory() } }, '本次不用工作区记忆')
        : null))
}
