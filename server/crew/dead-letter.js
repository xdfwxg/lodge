// 死信不是“某个后台动作”：说清是哪件事、给谁、为什么没成，人才知道该重试还是停下。
import { memberDisplayName } from './members/labels.js'
import { redactSecrets } from '../../shared/secrets.js'

const PHRASE = {
  'member.deliver': target => target === '' ? '把一条消息送到成员' : `把一条消息送到${target}`,
  'member.resend': target => target === '' ? '把一条消息送到成员' : `把一条消息送到${target}`,
  'chat.resend': () => '把一条消息送回聊天室',
  'studio.dispatch': target => target === '' ? '把这一步交给执行官' : `把这一步交给${target}`,
  'studio.review': target => target === '' ? '请验收员看结果' : `请${target}看结果`,
  approval: () => '处理一件等你确认的事',
  'chat.round': () => '接着这轮讨论',
  'promise.tick': () => '处理一条提醒',
  'email.send': () => '发一封邮件',
  'round-work': () => '接着做这一轮',
}

// 同一句话要给一个能做的动作，而不是只有“失败了”。
const ACTION = {
  'member.deliver': '再发一次',
  'member.resend': '再发一次',
  'chat.resend': '再发一次',
  'studio.dispatch': '让它接着做',
  'studio.review': '再叫一次',
  approval: '重新发起',
  'chat.round': '让它接着做',
  'promise.tick': '再设一次提醒',
  'email.send': '再发一次',
  'round-work': '让它接着做',
}

const payloadOf = payload => {
  if (typeof payload !== 'string') return payload ?? {}
  try {
    return JSON.parse(payload)
  } catch {
    return {}
  }
}

const targetOf = payload => {
  for (const key of ['memberId', 'toMemberId', 'worker', 'verifier', 'member']) {
    const value = payload?.[key]
    if (typeof value === 'string' && value !== '') return value
  }
  return ''
}

export const deadLetterOf = ({ store, roomId, kind, payload, lastError, attempts } = {}) => {
  const data = payloadOf(payload)
  const room = typeof store?.readRoom === 'function' ? store.readRoom(roomId) : null
  const targetId = targetOf(data)
  const target = targetId === '' ? '' : memberDisplayName(room, targetId)
  const phrase = PHRASE[kind]
  const what = phrase === undefined ? '完成一件还没做完的事' : phrase(target)
  const reason = typeof lastError === 'string' ? redactSecrets(lastError).trim().slice(0, 300) : ''
  const action = ACTION[kind] ?? ''
  const next = action === '' ? '待处理。' : `可以${action}，或先停下。`
  const text = `有件事一直没做成：${what}。${reason === '' ? '' : `原因：${reason}。`}${next}`
  return {
    text,
    meta: {
      kind: 'dead_letter',
      workKind: typeof kind === 'string' ? kind : '',
      target: targetId,
      lastError: reason,
      ...(action === '' ? {} : { action }),
      ...(Number.isFinite(attempts) ? { attempts } : {}),
    },
  }
}
