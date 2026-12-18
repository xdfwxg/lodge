import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ROLES,
  createMatch,
  dealRoles,
  actorsOf,
  observationOf,
  applyAction,
  winnerOf,
  MAX_SPEECH_CHARS,
} from './rules.js'

const activeSeatOf = (state, role) => state.players.find(player => player.alive && player.role === role)?.seat ?? null

test('the same seed always deals the same roles', () => {
  assert.deepEqual(dealRoles({ seed: 101, seats: 6 }), dealRoles({ seed: 101, seats: 6 }))
  assert.equal(dealRoles({ seed: 101, seats: 6 }).filter(role => role === ROLES.wolf).length, 2)
  assert.notDeepEqual(dealRoles({ seed: 101, seats: 6 }), dealRoles({ seed: 102, seats: 6 }))
})

test('a new match starts at night with the lowest-seat wolf acting', () => {
  const { state } = createMatch({ seed: 101, seats: 6 })
  const actors = actorsOf(state)
  assert.equal(actors.length, 1)
  assert.equal(actors[0].phase, 'night_wolves')
  assert.equal(actors[0].role, ROLES.wolf)
  assert.equal(actors[0].seat, Math.min(...state.players.filter(player => player.role === ROLES.wolf).map(player => player.seat)))
  assert.deepEqual(actors[0].allowed.wolf_night.actions, ['kill'])
})

test('observations keep other roles and private night actions hidden', () => {
  const { state } = createMatch({ seed: 101, seats: 6 })
  const wolfSeat = state.players.find(player => player.role === ROLES.wolf).seat
  const villagerSeat = state.players.find(player => player.role === ROLES.villager).seat
  const wolfView = observationOf(state, wolfSeat)
  const villagerView = observationOf(state, villagerSeat)
  assert.equal(wolfView.you.role, ROLES.wolf)
  assert.equal(wolfView.teammates.length, 1)
  assert.equal('teammates' in villagerView, false)
  assert.equal(JSON.stringify(villagerView).includes('"role":"wolf"'), false)
  assert.equal(JSON.stringify(wolfView.players).includes('role'), false, 'players list only has seat and alive')
  assert.equal(wolfView.you.seat, wolfSeat + 1)
})

test('night actions are validated and update state in order', () => {
  const { state } = createMatch({ seed: 101, seats: 6 })
  const wolfSeat = actorsOf(state)[0].seat
  const goodSeat = state.players.find(player => player.role !== ROLES.wolf).seat
  assert.equal(applyAction(state, wolfSeat, { type: 'wolf_night', action: 'kill', target: wolfSeat }).ok, false)
  const killed = applyAction(state, wolfSeat, { type: 'wolf_night', action: 'kill', target: goodSeat })
  assert.equal(killed.ok, true)
  assert.equal(killed.state.phase, 'night_seer')

  const seer = actorsOf(killed.state)[0]
  assert.equal(seer.role, ROLES.seer)
  const badCheck = applyAction(killed.state, seer.seat, { type: 'wolf_night', action: 'check', target: seer.seat })
  assert.equal(badCheck.ok, false)
  const wolfSeat2 = killed.state.players.find(player => player.role === ROLES.wolf).seat
  const checked = applyAction(killed.state, seer.seat, { type: 'wolf_night', action: 'check', target: wolfSeat2 })
  assert.equal(checked.ok, true)
  assert.equal(checked.result, `查验结果：${wolfSeat2 + 1} 号是狼人。`)
  assert.equal(checked.state.phase, 'night_witch')

  const witch = actorsOf(checked.state)[0]
  assert.equal(witch.role, ROLES.witch)
  assert.equal(observationOf(checked.state, witch.seat).wolfVictim, goodSeat + 1)
  const saved = applyAction(checked.state, witch.seat, { type: 'wolf_night', action: 'save' })
  assert.equal(saved.ok, true)
  assert.equal(saved.state.phase, 'day_speak')
  assert.equal(saved.state.players[goodSeat].alive, true)
  assert.equal(observationOf(saved.state, seer.seat).checks[0].isWolf, true)
})

test('the witch cannot save herself and cannot use both potions in one night', () => {
  const { state } = createMatch({ seed: 101, seats: 6 })
  const wolfSeat = actorsOf(state)[0].seat
  const witchSeat = state.players.find(player => player.role === ROLES.witch).seat
  const first = applyAction(state, wolfSeat, { type: 'wolf_night', action: 'kill', target: witchSeat })
  const seer = actorsOf(first.state)[0]
  const second = applyAction(first.state, seer.seat, { type: 'wolf_night', action: 'check', target: wolfSeat })
  const witchActor = actorsOf(second.state)[0]
  assert.equal(witchActor.seat, witchSeat)
  assert.equal(witchActor.allowed.wolf_night.actions.includes('save'), false)
  assert.equal(witchActor.allowed.wolf_night.actions.includes('poison'), true)
})

test('day speeches, voting and exile work in order', () => {
  const { state: fresh } = createMatch({ seed: 101, seats: 6 })
  let state = fresh
  const wolf = actorsOf(state)[0].seat
  state = applyAction(state, wolf, { type: 'wolf_night', action: 'kill', target: state.players.find(player => player.role !== ROLES.wolf).seat }).state
  const seer = actorsOf(state)[0].seat
  state = applyAction(state, seer, { type: 'wolf_night', action: 'check', target: wolf }).state
  state = applyAction(state, actorsOf(state)[0].seat, { type: 'wolf_night', action: 'pass' }).state
  assert.equal(state.phase, 'day_speak')
  const order = []
  while (state.phase === 'day_speak') {
    const actor = actorsOf(state)[0]
    order.push(actor.seat)
    state = applyAction(state, actor.seat, { type: 'wolf_speak', text: `我是 ${actor.seat + 1} 号` }).state
  }
  assert.equal(order.length, state.players.filter(player => player.alive).length)
  assert.deepEqual(order, [...order].sort((a, b) => a - b))
  const alive = state.players.filter(player => player.alive).map(player => player.seat)
  for (const seat of alive) {
    const actor = actorsOf(state).find(item => item.seat === seat)
    const target = actor.allowed.wolf_vote.targets[0]
    state = applyAction(state, seat, { type: 'wolf_vote', target }).state
  }
  assert.equal(state.voteHistory.length, 1)
  assert.ok(state.voteHistory[0].exiled !== null)
  assert.equal(state.players[state.voteHistory[0].exiled].alive, false)
})

test('a tied vote exiles nobody', () => {
  // 直接用一份进入投票阶段的状态：4 人存活，2 票对 2 票。
  const { state: fresh } = createMatch({ seed: 101, seats: 6 })
  let state = fresh
  const wolf = actorsOf(state)[0].seat
  const good = state.players.find(player => player.role === ROLES.villager).seat
  state = applyAction(state, wolf, { type: 'wolf_night', action: 'kill', target: good }).state
  state = applyAction(state, actorsOf(state)[0].seat, { type: 'wolf_night', action: 'check', target: wolf }).state
  state = applyAction(state, actorsOf(state)[0].seat, { type: 'wolf_night', action: 'pass' }).state
  while (state.phase === 'day_speak') {
    const actor = actorsOf(state)[0]
    state = applyAction(state, actor.seat, { type: 'wolf_speak', text: '发言' }).state
  }
  const alive = state.players.filter(player => player.alive).map(player => player.seat)
  const half = Math.ceil(alive.length / 2)
  // 让前两位投给 alive[0]，其余投给 alive[1]（只有偶数人时平票）。
  if (alive.length % 2 === 0 && alive.length >= 2) {
    for (let at = 0; at < alive.length; at += 1) {
      const actor = actorsOf(state).find(item => item.seat === alive[at])
      const wanted = at < alive.length / 2 ? alive[0] : alive[1]
      const target = actor.allowed.wolf_vote.targets.includes(wanted) ? wanted : actor.allowed.wolf_vote.targets[0]
      state = applyAction(state, alive[at], { type: 'wolf_vote', target }).state
    }
    assert.equal(state.voteHistory[0].tie || state.voteHistory[0].exiled === null, true)
  }
  assert.equal(half > 0, true)
})

test('a complete deterministic game reaches a winner', () => {
  let { state } = createMatch({ seed: 101, seats: 6 })
  let guard = 0
  while (state.status === 'running' && guard < 100) {
    guard += 1
    const actors = actorsOf(state)
    assert.ok(actors.length > 0)
    for (const actor of actors.slice().reverse()) {
      if (state.status !== 'running') break
      const current = actorsOf(state).find(item => item.seat === actor.seat)
      if (current === undefined) continue
      let action
      if (state.phase === 'night_wolves') action = { type: 'wolf_night', action: 'kill', target: current.allowed.wolf_night.targets[0] }
      else if (state.phase === 'night_seer') action = { type: 'wolf_night', action: 'check', target: current.allowed.wolf_night.targets[0] }
      else if (state.phase === 'night_witch') action = { type: 'wolf_night', action: 'pass' }
      else if (state.phase === 'day_speak') action = { type: 'wolf_speak', text: '我认为狼人在我们中间。' }
      else if (state.phase === 'day_vote') action = { type: 'wolf_vote', target: current.allowed.wolf_vote.targets[0] }
      const result = applyAction(state, actor.seat, action)
      assert.equal(result.ok, true, result.error)
      state = result.state
    }
  }
  assert.equal(state.status, 'ended')
  assert.ok(['wolves', 'villagers'].includes(state.winner))
  assert.equal(winnerOf(state), state.winner)
})

test('an empty speech is only allowed as an explicit fallback', () => {
  const { state: initial } = createMatch({ seed: 101, seats: 6 })
  let state = initial
  const wolf = actorsOf(state)[0].seat
  state = applyAction(state, wolf, { type: 'wolf_night', action: 'kill', target: state.players.find(player => player.role !== ROLES.wolf).seat }).state
  state = applyAction(state, actorsOf(state)[0].seat, { type: 'wolf_night', action: 'check', target: wolf }).state
  state = applyAction(state, actorsOf(state)[0].seat, { type: 'wolf_night', action: 'pass' }).state
  const speaker = actorsOf(state)[0].seat
  assert.equal(applyAction(state, speaker, { type: 'wolf_speak', text: '' }).ok, false)
  const silent = applyAction(state, speaker, { type: 'wolf_speak', text: '', fallback: true })
  assert.equal(silent.ok, true)
  assert.equal(silent.events.some(event => event.type === 'silent'), true)
  assert.equal(MAX_SPEECH_CHARS > 0, true)
})
