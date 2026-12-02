import { createElement as h } from 'react'
import { DEFAULT_STUDIO_ROSTER } from '../../../../shared/studio-roster.js'
import { normalizeMembers } from '../member-options.js'
import { Segmented } from '../../segmented.js'
import { DEFAULT_TRUST_LEVEL, TRUST_LEVELS, policyOfLevel, trustLevelOf } from '../../../../shared/trust-level.js'

export const DEFAULT_STUDIO_MEMBERS = normalizeMembers(DEFAULT_STUDIO_ROSTER)

export const buildStudioRequest = ({
  name,
  repoPath,
  handoffBrief,
  handoffBriefReviewed = false,
  sourceRoomId,
  sourceName,
  trust = DEFAULT_TRUST_LEVEL,
}) => ({
  name,
  roomType: 'studio',
  repoPath,
  // 一个决定就是一份策略：等级不引入新语义，只是把三项收成一个说法。
  policy: policyOfLevel(trust),
  ...(handoffBrief === null || handoffBrief === undefined ? {} : { handoffBrief }),
  ...(handoffBriefReviewed ? { handoffBriefReviewed: true } : {}),
  ...(typeof sourceRoomId === 'string' && sourceRoomId !== '' ? { sourceRoomId } : {}),
  ...(typeof sourceName === 'string' && sourceName !== '' ? { sourceName } : {}),
})

// 开房时的“权限”只有一个决定：最稳 / 标准 / 放手。默认就是标准，和以前的默认一致。
export function StudioPrimaryFields({ trust = DEFAULT_TRUST_LEVEL, onTrust = null }) {
  const level = trustLevelOf(trust) ?? trustLevelOf(DEFAULT_TRUST_LEVEL)
  return h('div', { className: 'crew-field' },
    h('b', null, '权限'),
    h(Segmented, {
      label: '权限',
      options: TRUST_LEVELS.map(item => ({ value: item.id, label: item.name })),
      value: level.id,
      onChange: value => onTrust?.(value),
    }),
    h('p', { className: 'crew-field-hint' }, level.hint))
}
