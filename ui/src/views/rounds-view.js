import { createElement as h, useEffect } from 'react'
import { RoundList } from './round-list.js'

// 工作室自己的历史：只列轮次，不引入项目分组。
export function RoomRoundsView({ room, onClose, onOpenRound }) {
  const rounds = room.rounds ?? []
  const currentGoalId = room.goalState?.id ?? room.workRound?.goalId ?? null
  // 从“这件事之前做过 N 次”打开时，直接落在当前目标上，不让人再从最早一轮翻到底。
  useEffect(() => {
    const node = typeof document === 'undefined' ? null : document.querySelector('.crew-project-phases [data-current="true"]')
    node?.scrollIntoView?.({ block: 'center' })
  }, [])
  return h('main', { className: 'dsb-main crew-project' },
    h('div', { className: 'crew-project-inner' },
      h('button', { type: 'button', className: 'crew-link crew-project-back', onClick: onClose }, '← 回到工作室'),
      h('h1', { className: 'crew-project-title' }, '历史'),
      h('p', { className: 'crew-project-count' }, rounds.length === 0 ? '还没有轮次' : `${rounds.length} 轮`),
      rounds.length === 0
        ? h('p', { className: 'crew-field-hint' }, '在工作室里说一句要做什么，就会开出第一轮。')
        : h(RoundList, { rounds, onOpenRound, currentGoalId })))
}
