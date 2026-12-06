import { createElement as h, useEffect, useState } from 'react'
import { goalIdOf } from '../../../shared/goal.js'
import { RoundList, goalGroupsOfQuery } from './round-list.js'

const SEARCH_MIN_ROUNDS = 6

// 工作室自己的历史：只列轮次，不引入项目分组。
export function RoomRoundsView({ room, onClose, onOpenRound }) {
  const rounds = room.rounds ?? []
  const currentGoalId = goalIdOf(room)
  const [query, setQuery] = useState('')
  const showSearch = rounds.length >= SEARCH_MIN_ROUNDS
  const matched = showSearch && query.trim() !== '' ? goalGroupsOfQuery(rounds, query) : null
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
      showSearch
        ? h('div', { className: 'crew-project-search' },
          h('input', {
            type: 'search',
            className: 'crew-side-search-input',
            placeholder: '搜目标或轮次',
            'aria-label': '搜索历史',
            value: query,
            onChange: event => setQuery(event.target.value),
            onKeyDown: event => {
              if (event.key !== 'Escape' || query === '') return
              event.preventDefault()
              setQuery('')
            },
          }))
        : null,
      rounds.length === 0
        ? h('p', { className: 'crew-field-hint' }, '在工作室里说一句要做什么，就会开出第一轮。')
        : matched !== null && matched.length === 0
          ? h('p', { className: 'crew-field-hint' }, '没有匹配的目标，换个词试试。')
          : h(RoundList, { rounds, onOpenRound, currentGoalId, query })))
}
