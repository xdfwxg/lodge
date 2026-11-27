import * as log from './log.js'
import { bodyIssueOf } from './body-check.js'
import { instancesAtNeed } from './instances.js'
import { ensureGateServer, roomToolsFor } from './gate/tool.js'
import { executionProfileFor, nativeToolsFor, supportsToolScoping, toolScopeFor, workCopyFor } from './tool-scope.js'
import { mergeRoleSkills } from '../../shared/role-toolbox.js'
import { TURN_BUDGET } from '../../shared/turn-budget.js'
import { approvalOf, networkModeOf } from '../../shared/room-policy.js'

// 身体工厂：只负责让一具基座身体上线、进入共享房间、退役。
// 成员身份、权限、交接、房间状态都不在这里；建房、换身体、添加成员共用这一条路。
export const createBodyFactory = ({ engine }) => {
  // 身体工厂读实例只有一种用途：现在要给谁装身体。没检查过的引擎在这一刻检查一次。
  const instances = async () => {
    try {
      return await instancesAtNeed(engine)
    } catch {
      return []
    }
  }

  const healthOf = (engineId, list, member = null) => bodyIssueOf(list.find(item => item.id === engineId), member)

  const incarnate = async ({ member, config, thread }) => {
    const spec = config.spec ?? {}
    const policy = config.policy ?? null
    const skills = mergeRoleSkills(
      member.roleKind === 'participant' ? 'participant' : member.role,
      Array.isArray(spec.skills) ? spec.skills : [],
    )
    const mcp = Array.isArray(spec.mcp) ? spec.mcp : []
    const bodySpec = {
      prompt: typeof spec.prompt === 'string' ? spec.prompt : '',
      skills,
      mcp,
    }
    let roomTools = roomToolsFor(member)
    if (roomTools.length > 0) {
      try {
        // 返回 false 表示 runtime 没有 MCP 能力：工具没挂上，判定只能走文本降级。
        const registered = await ensureGateServer(engine)
        if (registered !== true) roomTools = []
      } catch (error) {
        log.warn(`[lodge] 判定工具没能注册，先用文本判定：${error?.message ?? error}`)
        roomTools = []
      }
    }
    const memberRef = await engine.createMemberBot({
      name: member.name,
      soul: config.soul,
      description: member.station,
      approval: policy === null
        ? member.approval
        : (supportsToolScoping(config.engine) ? approvalOf(policy) : 'ask'),
      cwd: typeof thread.cwd === 'string' ? thread.cwd : '',
      mcp,
      autoMcpServers: mcp.filter(grant => grant?.approval === 'auto' && typeof grant?.server === 'string').map(grant => grant.server),
      roomTools,
      toolScope: toolScopeFor(member),
      // 平台自己的判定工具：免审批，也不该被当成外部工具。
      contractTools: ['mcp__lodge_gate__'],
      nativeTools: nativeToolsFor(member),
      // 副本能不能写，由成员权限直接声明；基座不再从工具名单里猜。
      workCopy: workCopyFor(member),
      budget: TURN_BUDGET,
      profile: executionProfileFor(member, config.engine),
      limits: { fileBytes: TURN_BUDGET.fileBytes, processes: TURN_BUDGET.processes },
      network: policy === null ? 'proxy' : networkModeOf(policy),
      engine: config.engine,
      model: config.model,
    })
    try {
      if (skills.length > 0) {
        try {
          await engine.setBotSkills(memberRef.id, skills)
        } catch (error) {
          throw new Error(`技能没挂上（${member.name}）：${error?.message ?? error}`)
        }
      }
      const baseRoom = await engine.createRoom({
        name: thread.name,
        goal: thread.goal,
        bulletin: thread.bulletin,
        members: [memberRef.id],
        cwd: thread.cwd,
        leadId: memberRef.id,
        followMentions: false,
      })
        return {
        memberRef,
        baseRoom,
        body: {
          kind: 'base',
          ref: memberRef.id,
          name: memberRef.name,
          roomRef: baseRoom.id,
          sessionRef: baseRoom.sessionRef,
          engine: memberRef.engine,
          ...(memberRef.model === undefined ? {} : { model: memberRef.model }),
          spec: bodySpec,
          // 判定工具是否真的挂上，决定复核时能不能只认工具提交；注册失败时这里为空。
          ...(roomTools.length === 0 ? {} : { roomTools: [...roomTools] }),
        },
      }
    } catch (error) {
      try { await engine.deleteMemberBot(memberRef.id) } catch {}
      throw error
    }
  }

  // 主持人只占一个基座席位，不占成员位置；房间权限只作用于成员，主持人没有工具。
  // 创建和退役都留在身体适配层。
  const createHost = async ({ name, soul, description, approval, mcp = [] }) => engine.createMemberBot({
    name,
    soul,
    description,
    approval,
    mcp,
    roomTools: [],
    toolScope: toolScopeFor({ roleKind: 'participant' }),
    profile: 'strict',
    limits: { fileBytes: TURN_BUDGET.fileBytes, processes: TURN_BUDGET.processes },
    network: 'proxy',
  })

  const retireHost = async (ref, { strict = false } = {}) => {
    if (typeof ref === 'string' && ref !== '') await engine.deleteMemberBot(ref, { strict })
  }

  // 共享基座房间的成员是整体替换；房间和主持人的基座地址留在这一层，不往业务层漏。
  const join = async ({ room, refs = [] }) => {
    const sharedRoomId = room?.chatRoom?.id
    if (typeof sharedRoomId !== 'string' || sharedRoomId === '') return false
    const allRefs = [...refs]
    if (typeof room?.chatHost?.memberRef === 'string' && room.chatHost.memberRef !== '') allRefs.push(room.chatHost.memberRef)
    await engine.updateRoomMembers(sharedRoomId, [...new Set(allRefs.filter(ref => typeof ref === 'string' && ref !== ''))])
    return true
  }

  const retire = async (body, { strict = false } = {}) => {
    if (typeof body?.roomRef === 'string' && body.roomRef !== '') {
      await engine.deleteRoom(body.roomRef, { strict })
    }
    if (typeof body?.ref === 'string' && body.ref !== '') {
      await engine.deleteMemberBot(body.ref, { strict })
    }
  }

  return { instances, healthOf, incarnate, createHost, retireHost, join, retire }
}
