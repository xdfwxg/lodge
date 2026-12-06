import { stripAttachmentTags } from '../../../shared/attachments.js'
import { fail, ok } from '../result.js'
import { normalizePlan, startInitialStage, studioConstraints, workspaceOf } from '../rooms/studio/runtime/facade.js'
import { buildStages } from '../room-types/studio.js'
import { ROOM_STATE } from '../../../shared/states.js'
import { isExecutor } from '../room-members.js'
import { buildRound, composeRoundView, shortTitleOf } from './record.js'


const workerOf = room => (room.members ?? []).find(isExecutor) ?? null
const verifiersOf = room => (room.members ?? []).filter(member => member.role === 'verifier' || member.roleKind === 'verifier')

// 跨轮沿用目标只认这间房已有的 goal：body 从 HTTP 进来时，不能让一个 id 把轮次挂到别人的目标上。
export const inheritedGoalId = ({ store, roomId, requested }) => {
  const id = typeof requested === 'string' ? requested.trim() : ''
  if (id === '') return null
  const goal = store?.goals?.readGoal?.(id, roomId) ?? null
  return goal === null ? null : id
}

export const startRound = async ({ store, live, emit, room, body, roomFiles, startMessage = null }) => {
  if (room === null || room.roomType !== 'studio') return fail('invalid', '只有工作室能开一轮')
  if (room.state === ROOM_STATE.paused || room.state === ROOM_STATE.stopped) return fail('conflict', '先让工作室继续，再开新一轮')
  if (typeof room.activeRoundId === 'string' && room.activeRoundId !== '') {
    return fail('conflict', '这一轮还没结束；先停下或作废这一轮')
  }
  const goal = typeof body?.goal === 'string' ? body.goal.trim() : ''
  if (goal === '' || goal.length > 2000) return fail('invalid', '目标不能为空，且不超过 2000 字')
  const planned = normalizePlan({ body: { ...body, roomType: 'studio' } })
  if (planned.error !== undefined) return fail('invalid', planned.error)

  const lead = (room.members ?? []).find(member => member.role === 'lead' || member.roleKind === 'planner') ?? null
  const worker = workerOf(room)
  if (lead === null || worker === null) return fail('invalid', '工作室缺少规划师或执行官')

  const cleanGoal = stripAttachmentTags(goal).trim() || '这一轮'
  const title = shortTitleOf(cleanGoal)
  const built = buildStages({ title, plan: planned.plan, align: false })
  // 这一轮的起点：HEAD + 已有的脏改动。它和轮次一起写，证据/判定都引用它。
  let baseline = null
  try {
    const provider = workspaceOf(room)
    const head = typeof room.repoPath === 'string' && room.repoPath !== ''
      ? (provider.head?.({ path: room.repoPath }) ?? room.workspaceHead ?? room.startHead ?? null)
      : (room.workspaceHead ?? room.startHead ?? null)
    const changes = typeof room.repoPath === 'string' && room.repoPath !== ''
      ? await provider.changes?.({ path: room.repoPath })
      : null
    baseline = {
      head,
      dirtyFiles: Array.isArray(changes?.files) ? changes.files.slice(0, 200) : [],
      dirtyStatus: String(changes?.status ?? '').slice(0, 4000),
      capturedAt: Date.now(),
    }
  } catch {}
  const inheritedGoal = inheritedGoalId({ store, roomId: room.id, requested: body?.goalId })
  const round = buildRound({
    room: baseline === null ? room : { ...room, baseline },
    goal,
    name: title,
    goalId: inheritedGoal,
    // 承诺自己开的轮次：到点跑完就交付，不停在人的确认上。
    autoDeliver: body?.autoDeliver === true,
    projectId: typeof body?.projectId === 'string' && body.projectId !== '' ? body.projectId : (room.defaultProjectId ?? null),
    ordinal: store.nextWorkRoundOrdinal(room.id),
    inputs: body?.inputs ?? null,
    plan: planned.plan,
    stages: built.stages,
    orchestration: room.orchestration ?? null,
    constraints: studioConstraints({
      plan: planned.plan,
      verifiers: verifiersOf(room),
      independence: room.independence,
    }),
    decisions: Array.isArray(body?.decisions)
      ? body.decisions
      : Array.isArray(body?.plan?.answers)
        ? body.plan.answers.map(answer => ({
          question: answer.question,
          chosen: answer.answer,
          at: Date.now(),
        }))
        : [],
    budgetMicroUsd: Number(body?.budgetMicroUsd),
    budgetTokens: Number(body?.budgetTokens),
    origin: {
      sourceRoomId: typeof body?.sourceRoomId === 'string' ? body.sourceRoomId : room.sourceRoomId ?? null,
      sourceName: typeof body?.sourceName === 'string' ? body.sourceName : room.sourceName ?? null,
    },
  })

  const opened = store.startWorkRound?.({ roomId: room.id, round, message: startMessage }) ?? null
  if (opened === null) return fail('conflict', '这一轮还没结束；先停下或作废这一轮')
  const updated = opened.room
  const activeRound = opened.round ?? round
  if (baseline !== null) {
    try {
      store.appendFacts?.({
        roomId: room.id,
        roundId: activeRound.id,
        actor: 'platform',
        facts: [{ type: 'baseline', idempotencyKey: `baseline:${activeRound.id}`, payload: baseline }],
      })
    } catch {}
  }

  const view = composeRoundView(updated, activeRound)
  for (const message of built.messages ?? []) {
    store.appendMessage(room.id, { kind: 'system', text: message })
  }
  roomFiles.writeGoal(view)
  emit?.('room', store.readRoom(room.id) ?? view)

  if (room.live === true) {
    try {
      live.detach?.(room.id)
      await live.attach(view, { resume: false })
    } catch (error) {
      store.appendMessage(room.id, {
        kind: 'system',
        text: `新一轮没能重新连上成员：${error?.message ?? error}`,
      })
    }
  }
  await startInitialStage({
    store,
    live,
    room: view,
    plan: planned.plan,
    align: false,
    workers: [worker, ...(room.members ?? []).filter(member => member !== worker && isExecutor(member))],
    lead,
    worker,
    roster: room.members ?? [],
    goal,
    continued: inheritedGoal !== null,
  })
  return ok({ room: store.readRoom(room.id) ?? updated, round: activeRound })
}
