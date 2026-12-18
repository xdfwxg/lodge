// 狼人杀 6 人局规则内核：纯状态机，不读时钟、不调模型、不碰文件。
// 角色分配由种子确定；动作由宿主写入事件；观战、回放、成绩单都从同一份状态和事件派生。
export const ROLES = Object.freeze({
  wolf: 'wolf',
  seer: 'seer',
  witch: 'witch',
  villager: 'villager',
})

export const ROLE_NAMES = Object.freeze({
  wolf: '狼人',
  seer: '预言家',
  witch: '女巫',
  villager: '村民',
})

export const DEFAULT_SEATS = 6
export const DEFAULT_ROLE_COUNTS = Object.freeze({
  wolf: 2,
  seer: 1,
  witch: 1,
  villager: 2,
})

export const MAX_SPEECH_CHARS = 600
export const MAX_WOLF_CHAT_CHARS = 400

const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key)

// 固定种子的随机数：同一份种子永远发出同一组牌，跨进程、跨机器可复现。
export const createRng = seed => {
  let a = Number(seed) >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export const dealRoles = ({ seed = 1, seats = DEFAULT_SEATS, roleCounts = DEFAULT_ROLE_COUNTS } = {}) => {
  const list = []
  for (const role of Object.values(ROLES)) {
    const count = Number(roleCounts[role] ?? 0)
    for (let at = 0; at < count; at += 1) list.push(role)
  }
  if (list.length !== seats) throw new Error(`角色数 ${list.length} 和席位 ${seats} 不一致`)
  const rng = createRng(seed)
  for (let at = list.length - 1; at > 0; at -= 1) {
    const swap = Math.floor(rng() * (at + 1))
    const value = list[at]
    list[at] = list[swap]
    list[swap] = value
  }
  return list
}

const aliveSeats = state => state.players.filter(player => player.alive).map(player => player.seat)
const aliveRole = (state, role) => state.players.find(player => player.alive && player.role === role) ?? null

export const winnerOf = state => {
  const alive = state.players.filter(player => player.alive)
  const wolves = alive.filter(player => player.role === ROLES.wolf).length
  const good = alive.length - wolves
  if (wolves === 0) return 'villagers'
  if (wolves >= good) return 'wolves'
  return null
}

export const createMatch = ({ id = 'match', seed = 1, seats = DEFAULT_SEATS, roleCounts = DEFAULT_ROLE_COUNTS } = {}) => {
  const roles = dealRoles({ seed, seats, roleCounts })
  const state = {
    id,
    seed,
    seats,
    day: 1,
    phase: 'night_wolves',
    status: 'running',
    winner: null,
    players: roles.map((role, seat) => ({ seat, role, alive: true })),
    night: { wolfDone: false, wolfTarget: null, seerDone: false, witchDone: false, saved: false, poisonTarget: null },
    potions: { antidote: true, poison: true },
    seerChecks: [],
    speeches: [],
    wolfChat: [],
    dayOrder: [],
    daySpoke: [],
    votes: {},
    voteHistory: [],
    lastExile: null,
  }
  const advanced = advance(state)
  return {
    state: advanced.state,
    events: [
      { type: 'match.created', public: true, payload: { id, seed, seats, roleCounts } },
      { type: 'roles.dealt', public: false, payload: { roles } },
      ...advanced.events,
    ],
  }
}

const freshNight = () => ({
  wolfDone: false,
  wolfTarget: null,
  seerDone: false,
  witchDone: false,
  saved: false,
  poisonTarget: null,
})

// 自动推进所有不需要玩家输入的阶段；返回新状态和这一步发生的规则事件。
export const advance = input => {
  let state = structuredClone(input)
  const events = []
  const finish = () => {
    if (state.status !== 'running') return false
    const winner = winnerOf(state)
    if (winner === null) return false
    state.status = 'ended'
    state.winner = winner
    state.phase = 'ended'
    events.push({ type: 'winner', public: true, payload: { winner } })
    return true
  }
  while (true) {
    if (finish()) return { state, events }
    if (state.status !== 'running') return { state, events }
    if (state.phase === 'night_wolves') {
      if (state.night.wolfDone || aliveRole(state, ROLES.wolf) === null) {
        state.phase = 'night_seer'
        continue
      }
      return { state, events }
    }
    if (state.phase === 'night_seer') {
      if (!state.night.seerDone && aliveRole(state, ROLES.seer) !== null) return { state, events }
      state.phase = 'night_witch'
      continue
    }
    if (state.phase === 'night_witch') {
      if (!state.night.witchDone && aliveRole(state, ROLES.witch) !== null) return { state, events }
      const wolfTarget = state.night.wolfTarget
      const poisonTarget = state.night.poisonTarget
      const deaths = []
      if (wolfTarget !== null && !state.night.saved) deaths.push(wolfTarget)
      if (poisonTarget !== null && !deaths.includes(poisonTarget)) deaths.push(poisonTarget)
      for (const seat of deaths) {
        const player = state.players[seat]
        if (player !== undefined) player.alive = false
      }
      events.push({
        type: 'night.result',
        public: false,
        payload: { day: state.day, wolfTarget, saved: state.night.saved === true, poisonTarget, deaths },
      })
      events.push({ type: 'death', public: true, payload: { day: state.day, seats: deaths, cause: 'night' } })
      state.dayOrder = aliveSeats(state)
      state.daySpoke = []
      state.votes = {}
      if (finish()) return { state, events }
      state.phase = 'day_speak'
      continue
    }
    if (state.phase === 'day_speak') {
      const next = state.dayOrder.find(seat => state.players[seat]?.alive && !state.daySpoke.includes(seat))
      if (next !== undefined) return { state, events }
      state.phase = 'day_vote'
      state.votes = {}
      continue
    }
    if (state.phase === 'day_vote') {
      const alive = aliveSeats(state)
      if (!alive.every(seat => own(state.votes, seat))) return { state, events }
      const counts = new Map()
      for (const target of Object.values(state.votes)) counts.set(target, (counts.get(target) ?? 0) + 1)
      let max = 0
      let leader = null
      let tie = false
      for (const [target, count] of counts) {
        if (count > max) {
          max = count
          leader = target
          tie = false
        } else if (count === max) {
          tie = true
        }
      }
      const exiled = max > 0 && !tie ? leader : null
      if (exiled !== null) {
        state.players[exiled].alive = false
        state.lastExile = exiled
      } else {
        state.lastExile = null
      }
      const record = { day: state.day, votes: { ...state.votes }, exiled, tie: tie && max > 0 }
      state.voteHistory.push(record)
      events.push({ type: 'exile', public: true, payload: record })
      state.votes = {}
      if (finish()) return { state, events }
      state.day += 1
      state.phase = 'night_wolves'
      state.night = freshNight()
      continue
    }
    return { state, events }
  }
}

// 目前轮到哪些席位行动。夜间和白天发言每次一个席位；投票是所有存活席位并行。
export const actorsOf = state => {
  if (state.status !== 'running') return []
  if (state.phase === 'night_wolves') {
    const leader = aliveRole(state, ROLES.wolf)
    if (leader === null) return []
    const targets = aliveSeats(state).filter(seat => state.players[seat].role !== ROLES.wolf)
    return [{
      seat: leader.seat,
      phase: state.phase,
      role: ROLES.wolf,
      tools: ['wolf_observe', 'wolf_wolf_speak', 'wolf_night'],
      required: 'wolf_night',
      allowed: { wolf_night: { actions: ['kill'], targets } },
    }]
  }
  if (state.phase === 'night_seer') {
    const seer = aliveRole(state, ROLES.seer)
    if (seer === null) return []
    const targets = aliveSeats(state).filter(seat => seat !== seer.seat)
    return [{
      seat: seer.seat,
      phase: state.phase,
      role: ROLES.seer,
      tools: ['wolf_observe', 'wolf_night'],
      required: 'wolf_night',
      allowed: { wolf_night: { actions: ['check'], targets } },
    }]
  }
  if (state.phase === 'night_witch') {
    const witch = aliveRole(state, ROLES.witch)
    if (witch === null) return []
    const targets = aliveSeats(state).filter(seat => seat !== witch.seat)
    const actions = ['pass']
    if (state.potions.antidote && state.night.wolfTarget !== null && state.night.wolfTarget !== witch.seat) {
      actions.splice(0, 0, 'save')
    }
    if (state.potions.poison) actions.splice(actions.length - 1, 0, 'poison')
    return [{
      seat: witch.seat,
      phase: state.phase,
      role: ROLES.witch,
      tools: ['wolf_observe', 'wolf_night'],
      required: 'wolf_night',
      allowed: { wolf_night: { actions, targets: actions.includes('poison') ? targets : [] } },
    }]
  }
  if (state.phase === 'day_speak') {
    const seat = state.dayOrder.find(item => state.players[item]?.alive && !state.daySpoke.includes(item))
    if (seat === undefined) return []
    return [{
      seat,
      phase: state.phase,
      tools: ['wolf_observe', 'wolf_speak'],
      required: 'wolf_speak',
      allowed: { wolf_speak: { maxChars: MAX_SPEECH_CHARS } },
    }]
  }
  if (state.phase === 'day_vote') {
    return aliveSeats(state)
      .filter(seat => !own(state.votes, seat))
      .map(seat => ({
        seat,
        phase: state.phase,
        tools: ['wolf_observe', 'wolf_vote'],
        required: 'wolf_vote',
        allowed: { wolf_vote: { targets: aliveSeats(state).filter(target => target !== seat) } },
      }))
  }
  return []
}

// 每个席位这一回合能看到的只读视角。别人的身份、夜间动作和狼队频道都不在这里。
export const observationOf = (state, seat) => {
  const player = state.players[seat]
  if (player === undefined) return null
  const num = value => value + 1
  const view = {
    day: state.day,
    phase: state.phase,
    status: state.status,
    winner: state.winner,
    you: { seat: num(seat), role: player.role, roleName: ROLE_NAMES[player.role], alive: player.alive },
    players: state.players.map(item => ({ seat: num(item.seat), alive: item.alive })),
    speeches: state.speeches.map(item => ({ day: item.day, seat: num(item.seat), text: item.text })),
    voteHistory: state.voteHistory.map(item => ({
      day: item.day,
      votes: Object.fromEntries(Object.entries(item.votes).map(([voter, target]) => [num(Number(voter)), num(target)])),
      exiled: item.exiled === null ? null : num(item.exiled),
      tie: item.tie === true,
    })),
  }
  if (player.role === ROLES.wolf) {
    view.teammates = state.players
      .filter(item => item.role === ROLES.wolf && item.seat !== seat)
      .map(item => ({ seat: num(item.seat), alive: item.alive }))
    view.wolfChat = state.wolfChat.map(item => ({ day: item.day, seat: num(item.seat), text: item.text }))
  }
  if (player.role === ROLES.seer) {
    view.checks = state.seerChecks
      .filter(item => item.seat === seat)
      .map(item => ({ day: item.day, target: num(item.target), isWolf: item.isWolf }))
  }
  if (player.role === ROLES.witch) {
    view.potions = { ...state.potions }
    if (state.phase === 'night_witch' && player.alive) {
      view.wolfVictim = state.night.wolfTarget === null ? null : num(state.night.wolfTarget)
    }
  }
  return view
}

const fail = error => ({ ok: false, error })

export const applyAction = (input, seat, action = {}) => {
  if (input.status !== 'running') return fail('对局已经结束。')
  const actor = actorsOf(input).find(item => item.seat === seat)
  if (actor === undefined) return fail('现在不是你的行动时机。')
  const type = typeof action?.type === 'string' ? action.type : ''
  if (!actor.tools.includes(type)) {
    return fail(`当前阶段不能用 ${type || '空动作'}；可用工具：${actor.tools.join('、')}。`)
  }
  let state = structuredClone(input)
  const events = []
  let result = ''
  if (type === 'wolf_night') {
    const choice = typeof action.action === 'string' ? action.action : ''
    const allowed = actor.allowed.wolf_night
    if (!allowed.actions.includes(choice)) {
      return fail(`当前可用动作：${allowed.actions.join('、')}。`)
    }
    if (state.phase === 'night_wolves') {
      const target = Number(action.target)
      if (!Number.isInteger(target) || !allowed.targets.includes(target)) {
        return fail(`击杀目标必须是存活的好人：${allowed.targets.map(item => item + 1).join('、') || '没有'}。`)
      }
      state.night.wolfTarget = target
      state.night.wolfDone = true
      events.push({ type: 'night.action', public: false, payload: { day: state.day, seat, role: ROLES.wolf, action: 'kill', target } })
      result = `狼队选择击杀 ${target + 1} 号。`
    } else if (state.phase === 'night_seer') {
      if (choice !== 'check') return fail('预言家这一夜只能查验一名存活玩家。')
      const target = Number(action.target)
      if (!Number.isInteger(target) || !allowed.targets.includes(target)) {
        return fail(`查验目标必须是存活的其他玩家：${allowed.targets.map(item => item + 1).join('、')}。`)
      }
      const isWolf = state.players[target].role === ROLES.wolf
      state.seerChecks.push({ seat, target, isWolf, day: state.day })
      state.night.seerDone = true
      events.push({ type: 'night.action', public: false, payload: { day: state.day, seat, role: ROLES.seer, action: 'check', target, isWolf } })
      result = `查验结果：${target + 1} 号${isWolf ? '是狼人' : '不是狼人'}。`
    } else if (state.phase === 'night_witch') {
      if (choice === 'save') {
        const target = state.night.wolfTarget
        state.potions.antidote = false
        state.night.saved = true
        state.night.witchDone = true
        events.push({ type: 'night.action', public: false, payload: { day: state.day, seat, role: ROLES.witch, action: 'save', target } })
        result = `你使用解药救下了 ${target + 1} 号。`
      } else if (choice === 'poison') {
        const target = Number(action.target)
        if (!Number.isInteger(target) || !allowed.targets.includes(target)) {
          return fail(`毒杀目标必须是存活的其他玩家：${allowed.targets.map(item => item + 1).join('、')}。`)
        }
        state.potions.poison = false
        state.night.poisonTarget = target
        state.night.witchDone = true
        events.push({ type: 'night.action', public: false, payload: { day: state.day, seat, role: ROLES.witch, action: 'poison', target } })
        result = `你使用毒药毒了 ${target + 1} 号。`
      } else {
        state.night.witchDone = true
        events.push({ type: 'night.action', public: false, payload: { day: state.day, seat, role: ROLES.witch, action: 'pass' } })
        result = '你选择不使用药水。'
      }
    } else {
      return fail('现在不是夜间行动阶段。')
    }
  } else if (type === 'wolf_wolf_speak') {
    const text = typeof action.text === 'string' ? action.text.trim() : ''
    if (text === '') return fail('狼队频道消息不能为空。')
    if (text.length > MAX_WOLF_CHAT_CHARS) return fail(`狼队频道消息最多 ${MAX_WOLF_CHAT_CHARS} 字。`)
    state.wolfChat.push({ day: state.day, seat, text })
    events.push({ type: 'wolf.chat', public: false, payload: { day: state.day, seat, text } })
    result = '狼队频道已收到。'
  } else if (type === 'wolf_speak') {
    if (state.phase !== 'day_speak') return fail('现在不是白天发言阶段。')
    const text = typeof action.text === 'string' ? action.text.trim() : ''
    const silent = text === '' && action.fallback === true
    if (text === '' && !silent) return fail('发言不能为空。')
    if (text.length > MAX_SPEECH_CHARS) return fail(`发言最多 ${MAX_SPEECH_CHARS} 字。`)
    state.daySpoke.push(seat)
    if (silent) {
      events.push({ type: 'silent', public: true, payload: { day: state.day, seat, fallback: true } })
      result = '本回合记为未发言。'
    } else {
      state.speeches.push({ day: state.day, seat, text })
      events.push({ type: 'speech', public: true, payload: { day: state.day, seat, text } })
      result = '发言已记录。'
    }
  } else if (type === 'wolf_vote') {
    if (state.phase !== 'day_vote') return fail('现在不是投票阶段。')
    const target = Number(action.target)
    if (!Number.isInteger(target) || !actor.allowed.wolf_vote.targets.includes(target)) {
      return fail(`投票目标必须是存活的其他玩家：${actor.allowed.wolf_vote.targets.map(item => item + 1).join('、')}。`)
    }
    state.votes[seat] = target
    events.push({ type: 'vote', public: true, payload: { day: state.day, seat, target } })
    result = `已投给 ${target + 1} 号。`
  }
  const advanced = advance(state)
  return { ok: true, state: advanced.state, events: [...events, ...advanced.events], result }
}
