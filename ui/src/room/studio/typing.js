import { stepHeadingAt } from '../../../../shared/step-label.js'

const ACTIONS = {
  lead: '正在安排',
  planner: '正在安排',
  worker: '正在执行',
  executor: '正在执行',
  verifier: '正在复核',
}

const VERBS = { read: '查看', write: '写文件', exec: '运行命令', gate: '提交判定' }

const actionOf = member => ACTIONS[member?.roleKind ?? member?.role] ?? '正在处理'

const clip = (text, max = 28) => (text.length > max ? `${text.slice(0, max)}…` : text)

const elapsedOf = ts => {
  if (!Number.isFinite(ts)) return ''
  const seconds = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (seconds < 3) return ''
  const minutes = Math.floor(seconds / 60)
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`
}

// 工具名只说“在用什么”，工具在做什么（命令、文件）才是用户想知道的那一句。
const doingOf = message => {
  const meta = message?.meta ?? {}
  const action = String(meta.action ?? '')
  const verb = VERBS[action] ?? '处理'
  // 判定工具名是内部实现，用户只需要知道“在提交判定”。
  if (action === 'gate') return verb
  const raw = String(meta.target ?? meta.detail ?? message?.text ?? '').trim()
  const what = raw.split('\n')[0].trim()
  // 进行中的命令已经有输出：把最后一行带出来，用户看得到“它在打什么”。
  const tail = String(meta.output ?? '').trim().split('\n').map(line => line.trim()).filter(Boolean).at(-1) ?? ''
  const live = tail === '' ? '' : ` · ${clip(tail, 32)}`
  // heredoc 的开头（<<'EOF'）不是用户想读的动作；说“在跑命令”就够了。
  if (what === '' || (verb === '运行命令' && what.includes('<<'))) return `${verb}${live}`
  return `${verb} ${clip(what, 40)}${live}`
}

const stepOf = stages => {
  const index = stages.findIndex(stage => stage.state === 'active')
  return index < 0 ? '' : stepHeadingAt(stages, index, { maxTitle: 28 })
}

// 房间里这一行只补“还在做、哪一步、跑了多久”：谁在做已经由上方的说话人和过程组说清。
// 动作词（正在执行/正在安排/正在复核）和名字一样是归属，不再重复；实在没有别的可说时才兜底。
// 基座的 working 在长时间工具执行时可能为 false；这时用房间自己的活动和未结束的交接补一条心跳，
// 让用户始终看得到“还在跑、跑到哪一步”，而不是一片安静。
export const studioTyping = (room, members = []) => {
  if (room?.state !== 'active' || room?.needsYou !== null && room?.needsYou !== undefined) return null
  const stages = Array.isArray(room.stages) ? room.stages : []
  const step = stepOf(stages)
  const messages = Array.isArray(room.messages) ? room.messages : []
  const activity = [...messages].reverse().find(message => message.kind === 'activity' && message.authorId !== 'system')
  // 谁在做只读服务端的 workState：正在跑的回合，或一件还在等着的交接。
  // 卡住的交接不算“在做”——否则被丢掉的派工会一直显示“正在执行”。
  const work = room.workState
  const acting = typeof work?.acting?.memberId === 'string' ? work.acting.memberId : ''
  const waiting = work?.phase === 'waiting' && typeof work?.waitingOn?.memberId === 'string'
    ? work.waitingOn.memberId
    : ''
  const busy = Array.isArray(room.busyMembers) ? room.busyMembers : []
  const active = [...new Set([acting, waiting, ...busy].filter(id => typeof id === 'string' && id !== ''))]
  if (active.length > 0) {
    const people = active.map(id => members.find(member => member.id === id) ?? { id })
    const actions = new Set(people.map(actionOf))
    const action = actions.size === 1 ? [...actions][0] : '正在一起处理'
    const current = activity !== undefined && active.includes(activity.authorId) ? activity : null
    const doing = current === null ? '' : doingOf(current)
    const elapsed = current === null ? '' : elapsedOf(current.ts)
    const detail = [step, doing, elapsed].filter(Boolean).join(' · ')
    return {
      label: people.map(person => person.name ?? person.id).join('、'),
      action,
      // 已经等了多久、在跑什么：岛上的那一行用短版（studioLiveLine），房间里的那一行只留这些事实。
      ...(doing === '' ? {} : { doing }),
      ...(elapsed === '' ? {} : { elapsed }),
      detail: detail === '' ? action : detail,
    }
  }

  // 用户刚说完、还没有人接话：至少告诉用户“已经收到，正在处理”。
  const last = messages.at(-1)
  if (last !== undefined && last.authorId === 'you') {
    const lead = members.find(member => member.role === 'lead' || member.roleKind === 'planner') ?? null
    const elapsed = elapsedOf(last.ts)
    const detail = [step, elapsed].filter(Boolean).join(' · ')
    return {
      label: lead?.name ?? '规划师',
      action: '正在处理',
      ...(elapsed === '' ? {} : { elapsed }),
      detail: detail === '' ? '正在处理' : detail,
    }
  }
  return null
}

// 岛上那一行：谁、等了多久、在做什么。步骤在岛上另有一行，这里不再重复。
// 时长排在动作前面：岛上的胶囊放不下整行时会省略尾端，时间不能是被省掉的那一段。
export const studioLiveLine = (room, members = []) => {
  const typing = studioTyping(room, members)
  if (typing === null) return ''
  return [typing.label, typing.elapsed, typing.doing ?? typing.action].filter(Boolean).join(' · ')
}
