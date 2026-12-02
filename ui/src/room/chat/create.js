import { createElement as h } from 'react'
import { EngineLogin } from '../../engine-login.js'
import { engineReadiness } from '../../../../shared/engine-readiness.js'

export const buildChatRequest = ({
  goal,
  name,
  repoPath,
  receipt,
  sourceRoomId,
  sourceName,
}) => ({
  name,
  roomType: 'chat',
  repoPath,
  ...(receipt === null || receipt === undefined ? {} : { receipt }),
  ...(typeof sourceRoomId === 'string' && sourceRoomId !== '' ? { sourceRoomId } : {}),
  ...(typeof sourceName === 'string' && sourceName !== '' ? { sourceName } : {}),
  goal,
})

export function ChatPrimaryFields({
  engines = [],
  loginBusyId = '',
  loginNote = '',
  onLogin = null,
  onRefresh = null,
}) {
  const readiness = engineReadiness(engines)
  if (readiness.canStart) return null
  return h('div', { className: 'crew-field' },
    readiness.installed.length === 0
      ? h('p', { className: 'crew-field-hint', role: 'status' }, '先安装一个 Agent，再点“刷新”。')
      : null,
    h(EngineLogin, {
      readiness,
      busyId: loginBusyId,
      note: loginNote,
      onLogin,
      onRefresh,
    }))
}

