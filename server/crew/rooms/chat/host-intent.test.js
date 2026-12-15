import assert from 'node:assert/strict'
import test from 'node:test'
import { LODGE_HOST_SOUL } from '../../../../shared/lodge-host.js'
import { exchangesSinceRoom, hostIntentPrompt, parseHostIntent } from './host-intent.js'
import { setCurrentHumanName } from '../../human-name.js'

test('the exchange count starts over when a room is opened', () => {
  const you = text => ({ kind: 'chat', authorId: 'you', text })
  const lodge = text => ({ kind: 'chat', authorId: 'lodge', text })
  const opened = { kind: 'chat', authorId: 'lodge', text: '开好了', meta: { openRoomId: 'room-1' } }
  assert.equal(exchangesSinceRoom([you('甲'), lodge('嗯'), you('乙')]), 2)
  // 开房之后只数新房之后说的话。
  assert.equal(exchangesSinceRoom([you('甲'), opened, you('乙'), you('丙')]), 2)
  assert.equal(exchangesSinceRoom([opened]), 0)
  assert.equal(exchangesSinceRoom([]), 0)
})

test('the host is told how long the conversation has run without a room', () => {
  const first = hostIntentPrompt({ room: { lodge: true, members: [] }, text: '帮我看看', turnLimit: 6, exchanges: 1 })
  assert.match(first, /还没有开房；要问就只问一个问题/)
  const third = hostIntentPrompt({ room: { lodge: true, members: [] }, text: '帮我看看', turnLimit: 6, exchanges: 3 })
  assert.match(third, /已经说了 3 句/)
  assert.match(third, /不要再追问/)
})

test('a host reply stays a reply', () => {
  assert.deepEqual(
    parseHostIntent('{"action":"reply","reply":"我在，先说你的判断。"}', { speakers: ['a'] }),
    { action: 'reply', reply: '我在，先说你的判断。', speakers: [], structured: true },
  )
})

test('a host round only keeps fixed speakers and caps at three', () => {
  const intent = parseHostIntent('{"action":"round","speakers":["a","b","c","d","x"],"reply":"我请三位说说。"}', {
    speakers: ['a', 'b', 'c', 'd'],
  })
  assert.deepEqual(intent, {
    action: 'round',
    reply: '我请三位说说。',
    speakers: ['a', 'b', 'c'],
    structured: true,
  })
})

test('a round without a valid speaker falls back to a reply', () => {
  const intent = parseHostIntent('{"action":"round","speakers":["nobody"],"reply":"我叫人来。"}', { speakers: ['a'] })
  assert.equal(intent.action, 'reply')
  assert.equal(intent.reply, '我叫人来。')
})

test('non-JSON host output still shows as text', () => {
  assert.deepEqual(parseHostIntent('我先听听你的判断。', { speakers: [] }), {
    action: 'reply',
    reply: '我先听听你的判断。',
    speakers: [],
    structured: false,
  })
})

test('a truncated JSON envelope is recovered instead of shown raw', () => {
  const raw = '{"action":"reply","reply":"几个能落笔的观点：\\n\\n一是别在句子上跟它比绵密，往往因'
  const intent = parseHostIntent(raw, { speakers: [] })
  assert.equal(intent.action, 'reply')
  assert.equal(intent.structured, false)
  assert.match(intent.reply, /几个能落笔的观点/)
  assert.match(intent.reply, /\n\n/)
  assert.doesNotMatch(intent.reply, /\{"action"/)
  assert.match(intent.reply, /…$/)
})

test('the host soul caps reply length', () => {
  assert.match(LODGE_HOST_SOUL, /reply 不超过 200 字/)
})

test('the Lodge prompt names the machine engines as room members, not models', () => {
  const prompt = hostIntentPrompt({
    room: { lodge: true, members: [] },
    text: '用引擎做一个狼人杀',
    turnLimit: 6,
    engines: [{ id: 'claude', name: 'Claude Code' }, { id: 'pi', name: 'Pi' }, { id: 'codex', name: 'Codex CLI' }],
  })
  assert.match(prompt, /这台机器上可用的引擎（房间成员由这些 Agent 充当，不是模型）：Claude Code、Pi、Codex CLI。/)
  assert.equal(prompt.length <= 500, true, `host prompt is ${prompt.length} chars`)
})

test('Lodge decides to open a room in the same turn', () => {
  assert.deepEqual(
    parseHostIntent('{"action":"open","room":"chat","goal":"一起评价短篇《开锁》","reply":"我开一间让大伙看看。"}', { allowOpen: true }),
    {
      action: 'open',
      room: 'chat',
      goal: '一起评价短篇《开锁》',
      reply: '我开一间让大伙看看。',
      speakers: [],
      structured: true,
    },
  )
  assert.equal(parseHostIntent('{"action":"open","room":"chat"}', { allowOpen: true }).goal, '')
  assert.equal(parseHostIntent('{"action":"open","room":"panel"}', { allowOpen: true }).action, 'reply')
  assert.equal(parseHostIntent('{"action":"open","room":"chat"}', { allowOpen: false }).action, 'reply')
})

test('the Lodge prompt carries linked room status and conclusions', () => {
  const prompt = hostIntentPrompt({
    room: { lodge: true, members: [] },
    text: '然后呢',
    turnLimit: 6,
    linkedRooms: [{ name: '评价故事', status: '已有结论', conclusion: '开头好，结尾太急。' }],
  })
  assert.match(prompt, /从这里开出去的房/)
  assert.match(prompt, /评价故事：已有结论；最后结论：开头好，结尾太急。/)
  assert.match(LODGE_HOST_SOUL, /直接接着结论说/)
})

test('the Lodge prompt states when no other rooms exist', () => {
  const none = hostIntentPrompt({ room: { lodge: true, members: [] }, text: '开哪里了', turnLimit: 6 })
  assert.match(none, /现在还没有其他房间/)
  const some = hostIntentPrompt({
    room: { lodge: true, members: [] },
    text: '开哪里了',
    turnLimit: 6,
    chiefRooms: [{ id: 'room-1', name: '工作室', roomType: 'studio', status: '进行中', need: '', conclusion: '' }],
  })
  assert.match(some, /room-1｜工作室｜工作室/)
})

test('the Lodge soul carries routing; the turn prompt only asks for the room decision', () => {
  const prompt = hostIntentPrompt({ room: { lodge: true, members: [] }, text: '喊上大伙看看', turnLimit: 6 })
  assert.match(prompt, /"action":"open"/)
  assert.match(prompt, /"goal":"要完成的事"/)
  assert.doesNotMatch(prompt, /"action":"round"/)
  // 身份和判断规则在主持人的 soul 里，判断提示不重复。
  assert.match(LODGE_HOST_SOUL, /能开工就开/)
  assert.match(LODGE_HOST_SOUL, /分流/)
  assert.match(LODGE_HOST_SOUL, /不要把“找人一起评/)
  assert.doesNotMatch(prompt, /能开工就开|分流|收束|自动追问/)
})

test('the per-turn prompt carries this turn, not the host identity', () => {
  const prompt = hostIntentPrompt({ room: { members: [] }, text: '继续', turnLimit: 6 })
  // 身份在主提示里；每轮只说这次要什么。
  assert.doesNotMatch(prompt, /你是 Lodge 主持|负责接住用户的话/)
  assert.doesNotMatch(prompt, /Lodge 的主持人/)
})

test('a grill request stays with the host, one question at a time', () => {
  const prompt = hostIntentPrompt({ room: { members: [] }, text: '拷问我这个想法', turnLimit: 6 })
  assert.match(prompt, /一次只问一个/)
  assert.match(prompt, /不要开轮/)
  assert.match(prompt, /\"action\":\"reply\"/)
})

test('a focus pointer opened nothing, so it does not reset the count', () => {
  const you = text => ({ kind: 'chat', authorId: 'you', text })
  const focus = {
    kind: 'chat',
    authorId: 'lodge',
    text: '去看看',
    meta: { openRoomId: 'room-1', chiefAction: 'focus' },
  }
  assert.equal(exchangesSinceRoom([you('甲'), focus, you('乙')]), 2)
})

test('the Lodge prompt lists other rooms as platform facts', () => {
  const prompt = hostIntentPrompt({
    room: { lodge: true, members: [] },
    text: '哪个房间在等我？',
    turnLimit: 6,
    chiefRooms: [{
      id: 'room-1',
      name: '改结尾',
      roomType: 'studio',
      status: '还在做',
      need: '等你决定',
      conclusion: '改到一半',
    }],
  })
  assert.match(prompt, /全部房间（平台事实/)
  assert.match(prompt, /- room-1｜改结尾｜工作室｜还在做｜等你决定｜最后结论：改到一半/)
  assert.match(prompt, /"action":"focus"/)
  assert.match(LODGE_HOST_SOUL, /roomId 只能从清单里选/)
})

test('focus is accepted only for a room that was listed', () => {
  const listed = { speakers: [], allowOpen: true, allowFocus: true, focusRoomIds: ['room-1'] }
  assert.deepEqual(
    parseHostIntent('{"action":"focus","roomId":"room-1","reply":"去看看。"}', listed),
    { action: 'focus', roomId: 'room-1', reply: '去看看。', speakers: [], structured: true },
  )
  assert.equal(parseHostIntent('{"action":"focus","roomId":"room-9","reply":"去看看。"}', listed).action, 'reply')
  assert.equal(parseHostIntent('{"action":"focus","roomId":"room-1"}', { speakers: [], allowOpen: true }).action, 'reply')
  assert.equal(parseHostIntent('{"action":"focus","roomId":"room-1"}', { ...listed, allowFocus: false }).action, 'reply')
  assert.equal(parseHostIntent('{"action":"open","room":"chat","goal":"做事"}', listed).action, 'open')
})

test('the host prompt tells the model the user name instead of only using it as a label', () => {
  setCurrentHumanName('千寻')
  const prompt = hostIntentPrompt({
    room: { lodge: true, members: [] },
    text: '我是谁',
    turnLimit: 6,
  })
  assert.match(prompt, /用户称呼：千寻/)
  assert.match(prompt, /千寻说：我是谁/)
  assert.doesNotMatch(prompt, /不要再问/)
  setCurrentHumanName('')
})

test('the host model decides the round without keyword overrides', () => {
  const prompt = hostIntentPrompt({
    room: { members: [{ id: 'a', name: '甲' }] },
    text: '不要讨论没用的，直接让大家说说',
    turnLimit: 6,
  })
  assert.match(prompt, /不要讨论没用的，直接让大家说说/)
  assert.doesNotMatch(prompt, /明确拒绝开轮/)
  assert.equal(parseHostIntent('{"action":"round","speakers":["a"],"reply":"好"}', { speakers: ['a'] }).action, 'round')
})

test('the host prompt lets the model choose a round only on an explicit request', () => {
  const prompt = hostIntentPrompt({
    room: { members: [{ id: 'a', name: '甲' }] },
    text: '大家说说',
    turnLimit: 6,
  })
  assert.match(prompt, /"action":"round"/)
  assert.match(prompt, /明确要求再讨论/)
  assert.match(prompt, /拿不准就 reply/)
  assert.match(prompt, /"action":"reply"/)
})
