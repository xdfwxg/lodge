import { DEFAULT_STUDIO_ROSTER } from '../../../../shared/studio-roster.js'
import { normalizeMembers } from '../member-options.js'
import { ROOM_POLICY_DEFAULTS } from '../../../../shared/room-policy.js'

export const DEFAULT_STUDIO_MEMBERS = normalizeMembers(DEFAULT_STUDIO_ROSTER)

export const buildStudioRequest = ({
  name,
  repoPath,
  handoffBrief,
  handoffBriefReviewed = false,
  sourceRoomId,
  sourceName,
}) => ({
  name,
  roomType: 'studio',
  repoPath,
  // 建房默认标准策略；要改权限去房间菜单的高级设置。
  policy: { ...ROOM_POLICY_DEFAULTS },
  ...(handoffBrief === null || handoffBrief === undefined ? {} : { handoffBrief }),
  ...(handoffBriefReviewed ? { handoffBriefReviewed: true } : {}),
  ...(typeof sourceRoomId === 'string' && sourceRoomId !== '' ? { sourceRoomId } : {}),
  ...(typeof sourceName === 'string' && sourceName !== '' ? { sourceName } : {}),
})
