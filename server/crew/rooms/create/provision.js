import { asksBeforeExternalAction, engineReady } from '../../../../shared/engine-readiness.js'
import { engineFitsRoom } from '../../../../shared/engine-fit.js'
import { ROOM_CHAT_BULLETIN, roomChatName } from '../../room-chat.js'
import { createBodyFactory } from '../../body.js'
import { instancesAtNeed } from '../../instances.js'
import { roomBulletin, roomModeForType } from '../kinds.js'
import { roleKindOf } from '../../roster.js'
import { approvalOf } from '../../../../shared/room-policy.js'
import { independenceOf } from '../../independence.js'
import { DESKTOP_MCP_SERVER_NAME } from '../../../../shared/desktop-mcp.js'
import { desktopGrant } from '../../../desktop-mcp.js'

// 这一轮带图时，先让还没声明图片能力的引擎真的看一张图，再选人。
// 结果缓存在基座引擎事实里；同一版二进制不会每间房都重跑。
export const probeVisionForGoal = async ({ engine, instances, goal }) => {
  if (typeof goal !== 'string' || !/<attached-image\b/.test(goal) || typeof engine?.probeVision !== 'function') {
    return instances
  }
  const candidates = instances.filter(item => item?.available === true
    && engineReady(item, { requireActing: true })
    && item.capabilities?.images !== true
    && item.capabilities?.imagesChecked !== true)
  if (candidates.length === 0) return instances
  await Promise.allSettled(candidates.map(item => engine.probeVision(item.id)))
  return instancesAtNeed(engine)
}

// 验收员先要眼睛：有声明能看图的实例就先选它，其中再优先不同厂商；
// 没有能看图的，才退回跨厂商独立复核。两者只能保一个时，先保有眼睛。
export const pickVerifierEngine = (instances, workerKinds, policy = null) => {
  // 只有能动手、交得回、且确认只连模型的引擎才进候选；装了但没登录/没模型的不算。
  const available = (instances ?? []).filter(item => item?.available === true
    && engineReady(item, { requireActing: true })
    && engineFitsRoom(item, policy, { role: 'verifier' }))
  const vision = available.filter(item => item?.capabilities?.images === true)
  const chosen = vision.find(item => !workerKinds.has(item.engine)) ??
    vision[0] ??
    available.find(item => !workerKinds.has(item.engine)) ??
    null
  return chosen?.id ?? null
}

// 对齐只属于工作室：聊天室一轮里成员要能互相点名，主持也要在群里选人。
// 把“对齐”套到聊天室会让基座群只剩规划师，主持的话被默认应答者接走，选班底会卡住。
export const chatMemberRefs = ({ align, modeId, leadRef, memberRefs, extraRefs = [] }) => (
  align === true && modeId === 'studio' ? [leadRef] : [...memberRefs, ...extraRefs]
)

export const createProvisioner = ({ engine }) => {
  const bodies = createBodyFactory({ engine })
  const created = []
  const createdRooms = []
  let cleanupExtra = null

  const provision = async ({ roster, short, title, goal, handoffBrief = null, workspaces, roomType = 'studio', align = false, policy = null, desktop = false }) => {
    const mode = roomModeForType(roomType)
    // 建房是真实需要：先检查一次，才谈谁能在这一回合干活。
    let instances = await instancesAtNeed(engine)
    instances = await probeVisionForGoal({ engine, instances, goal })
    const engineKind = id => instances.find(item => item.id === id)?.engine ?? id
    // “会不会先问你外部动作”是驱动的一项能力，不是能不能进房间的门票；
    // 进工作室看的是能动手 + 交得回（requireActing）。原生审批通道与网关审批
    // 都算“会先问”，判断只走 shared/engine-readiness.js 那一份。
    const approvalGateOf = id => {
      const instance = instances.find(item => item.id === id)
      return instance === undefined ? undefined : asksBeforeExternalAction(instance)
    }
    const kindOf = member => member.roleKind ?? roleKindOf(member.role)
    // 工人先建，验收员才有事实可依；没有显式引擎时优先选不同厂商。
    const ordered = [...roster].sort((a, b) => (kindOf(a) === 'verifier' ? 1 : 0) - (kindOf(b) === 'verifier' ? 1 : 0))
    // 默认编制里写的是历史厂商名；真正用谁由这台机器决定：选第一台能动手、交得回的引擎。
    const defaultEngine = instances.find(item => engineReady(item, { requireActing: true }))
    const defaultOf = id => instances.find(item => item.id === id)
    for (const member of ordered) {
      let requestedEngine = member.engineExplicit === true ? member.engine : (defaultEngine?.id ?? member.engine)
      if (kindOf(member) === 'verifier' && member.engineExplicit !== true) {
        const workerKinds = new Set(created
          .filter(({ member: item }) => kindOf(item) === 'executor')
          .map(({ body }) => engineKind(body.engine)))
        const candidateId = pickVerifierEngine(instances, workerKinds, policy)
        if (candidateId !== null) requestedEngine = candidateId
      }
      // 模型是引擎自己的事：成员只声明引擎，模型取这台引擎自己的默认值。
      const mcp = [...(Array.isArray(member.mcp) ? member.mcp : [])]
      if (desktop === true && kindOf(member) === 'executor' && !mcp.some(grant => grant?.server === DESKTOP_MCP_SERVER_NAME)) {
        mcp.push(desktopGrant())
      }
      const incarnation = await bodies.incarnate({
        member,
        config: {
          engine: requestedEngine,
          // 基座声明的工具面粒度，跟着这一回合的租约走。
          scope: instances.find(item => item.id === requestedEngine)?.capabilities?.scope,
          // 引擎自己的控制面：随租约放行，也写进边界卡。
          controlHosts: instances.find(item => item.id === requestedEngine)?.capabilities?.controlHosts ?? [],
          soul: mode.memberSoul?.(member) ?? member.prompt,
          ...(policy === null ? {} : { policy }),
          spec: {
            prompt: mode.memberPrompt?.(member) ?? '',
            skills: member.skills ?? [],
            mcp,
          },
        },
        thread: {
          name: `${title} · ${member.name}`,
          goal,
          bulletin: roomBulletin(goal, handoffBrief),
          cwd: workspaces.members[member.id].path,
        },
      })
      // 身体声明它自己能做什么；这是声明，不是验证过的能力。
      const instance = instances.find(item => item.id === incarnation.body.engine)
      const body = instance === undefined
        ? incarnation.body
        : {
          ...incarnation.body,
          capabilities: {
            images: instance.capabilities?.images === true,
            scope: instance.capabilities?.scope,
            tools: {
              read: member.permissions?.read === true,
              write: member.permissions?.write === true,
              exec: member.permissions?.exec === true,
            },
          },
        }
      created.push({ member, memberRef: incarnation.memberRef, body })
    }
    // 身体体检：只读基座表示的可用性，建房前就把没装好或没登录的身体拦下来。
    const bodyIssues = created.map(({ member, body }) => ({
      member,
      issue: bodies.healthOf(body.engine, instances, member),
    }))
    const engineFallbacks = Object.fromEntries(created
      .filter(({ memberRef }) => memberRef.fallback === true)
      .map(({ member, memberRef }) => [member.id, { requested: memberRef.requestedEngine, actual: memberRef.engine, reason: memberRef.reason }]))
    const leadMember = created.find(({ member }) => kindOf(member) === 'planner') ?? created[0]
    const extra = await mode.provisionExtra?.({ host: bodies, short, workspaces, leadMember }) ?? null
    cleanupExtra = extra?.cleanup ?? null
    const extraMembers = extra?.members ?? []
    // 先对齐的工作室只让规划师进基座群聊：对齐回合不会被 @ 叫起别人；派活前再放回全员。
    const chatMembers = chatMemberRefs({
      align,
      modeId: mode.id,
      leadRef: leadMember.memberRef.id,
      memberRefs: created.map(({ memberRef }) => memberRef.id),
      extraRefs: extraMembers,
    })
    const chatRoom = await engine.createRoom({
      name: roomChatName(title),
      goal,
      bulletin: ROOM_CHAT_BULLETIN,
      members: chatMembers,
      cwd: workspaces.roomPath ?? workspaces.members[leadMember.member.id].path,
      leadId: extra?.leadId ?? leadMember.memberRef.id,
      responder: { kind: 'mentions' },
      // 两种房间都由系统点名；成员回复里的 @ 不决定下一棒。
      followMentions: false,
    })
    createdRooms.push(chatRoom)
    const chatHost = extra?.chatHost ?? null

    const independence = independenceOf({
      members: created.map(({ member, body }) => ({
        id: member.id,
        role: member.role,
        roleKind: kindOf(member),
        body,
      })),
      instances,
    })
    const approvalGates = Object.fromEntries(created.map(({ member, body }) => [member.id, approvalGateOf(body.engine)]))
    // 引擎这一版有没有工具面；没有工具的驱动不需要审批卡，也做不了要动手的活。
    const toolGates = Object.fromEntries(created.map(({ member, body }) => [
      member.id,
      instances.find(item => item.id === body.engine)?.capabilities?.tools !== false,
    ]))
    const byId = new Map(created.map(item => [item.member.id, item]))
    const members = roster.map(member => {
      const { body } = byId.get(member.id)
      return {
        id: member.id,
        name: member.name,
        title: member.title,
        role: member.role,
        roleKind: member.roleKind ?? kindOf(member),
        roleProfile: member.roleProfile,
        ...(member.isHost === true ? { isHost: true } : {}),
        station: member.station,
        permissions: member.permissions,
        writeScope: member.writeScope,
        toolSurface: member.toolSurface,
        approval: policy === null ? member.approval : approvalOf(policy),
        ...(member.voice === undefined || member.voice === '' ? {} : { voice: member.voice }),
        ...(member.personality === undefined || member.personality === '' ? {} : { personality: member.personality }),
        ...(member.stance === undefined || member.stance === '' ? {} : { stance: member.stance }),
        body,
      }
    })
    return {
      members,
      approvalGates,
      toolGates,
      engineFallbacks,
      independence,
      chatRoom,
      chatHost,
      bodyIssues,
    }
  }

  const cleanup = async () => {
    for (const { body } of created) await bodies.retire(body)
    for (const room of createdRooms) await engine.deleteRoom?.(room.id)
    if (cleanupExtra !== null) await cleanupExtra()
  }

  return { provision, cleanup }
}
