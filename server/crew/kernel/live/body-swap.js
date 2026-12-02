import { isExecutor } from '../../room-members.js'
import { fail, ok } from '../../result.js'
import { APPROVAL_STATE, PAUSE_REASON, ROOM_STATE } from '../../../../shared/states.js'
import { roomModeOfRoom } from '../../rooms/kinds.js'
import { resolveRoomType } from '../../rooms/kinds.js'
import { availableEngines, engineBlockCopy, engineBlockReason, resolveEngine } from '../../../../shared/engine-readiness.js'
import { engineFitReason } from '../../../../shared/engine-fit.js'
import { bodyChangeBlocker } from '../../body-change.js'
import { normalizeBodySpec } from '../../body-spec.js'
import { mergeRoleSkills } from '../../../../shared/role-toolbox.js'
import { grantBrowserToAll } from '../../room-access.js'
import { isBrowserGrant } from '../../../../shared/room-access.js'
import { plainRuntimeError } from '../../base-error.js'
import { independenceOf } from '../../independence.js'
import { roomToolsFor } from '../../gate/tool.js'
import { instancesAtNeed } from '../../instances.js'
import { turnLeaseFor } from '../../turn-lease.js'
import { roomPolicyOf } from '../../../../shared/room-policy.js'
import { DESKTOP_MCP_SERVER_NAME } from '../../../../shared/desktop-mcp.js'

const labelOf = (instances, engineId) => {
  const instance = instances.find(item => item.id === engineId)
  return instance?.name ?? engineId
}

export const createBodySwap = ({ store, engine, emit }) => {
  const swap = async (room, body = {}) => {
    const memberId = typeof body.memberId === 'string' ? body.memberId : ''
    const member = (room.members ?? []).find(item => item.id === memberId)
    if (member === undefined || typeof member.body?.ref !== 'string' || member.body.ref === '') {
      return fail('invalid', '没有这个成员')
    }
    const blocked = bodyChangeBlocker(room, '调整成员')
    if (blocked !== null) return fail('conflict', blocked)
    if ((room.approvals ?? []).some(item => item.state === APPROVAL_STATE.pending && item.memberId === memberId)) {
      return fail('conflict', '先处理掉待确认的操作，再调整。')
    }
    const engineId = typeof body.engine === 'string' ? body.engine.trim() : ''
    if (engineId === '') return fail('invalid', '先选一个 Agent')
    let instances = []
    try {
      // 换身体是真实需要：要换到的那台引擎没检查过就先检查一次。
      instances = await instancesAtNeed(engine)
    } catch {
      instances = []
    }
    const hasSpec = member.body?.spec !== undefined && member.body?.spec !== null
    const providedSpec = body.prompt !== undefined || body.skills !== undefined || body.mcp !== undefined
    if (!hasSpec && !providedSpec) {
      return fail('invalid', '先补上行为说明、技能和工具连接，再保存。')
    }
    const currentSpec = member.body?.spec ?? {}
    const current = {
      prompt: typeof currentSpec.prompt === 'string' ? currentSpec.prompt : '',
      skills: Array.isArray(currentSpec.skills) ? currentSpec.skills : [],
      mcp: Array.isArray(currentSpec.mcp) ? currentSpec.mcp : [],
    }
    const { spec, error: specError } = normalizeBodySpec({
      input: { prompt: body.prompt, skills: body.skills, mcp: body.mcp },
      fallback: current,
    })
    if (specError !== undefined) return fail('invalid', specError)
    spec.skills = mergeRoleSkills(
      member.roleKind === 'participant' ? 'participant' : member.role,
      spec.skills,
    )
    spec.mcp = grantBrowserToAll([{ mcp: spec.mcp }])[0].mcp
    const writes = member.permissions?.write === true || member.permissions?.exec === true
    const desktopRoom = room.workspace?.capabilities?.desktop === true
    const allowedExtra = grant => desktopRoom && isExecutor(member) && grant?.server === DESKTOP_MCP_SERVER_NAME
    if ((member.role === 'lead' || member.role === 'verifier' || writes) && spec.mcp.some(grant => !isBrowserGrant(grant) && !allowedExtra(grant))) {
      return fail('invalid', '有写或执行权的成员只能用只读浏览器，不能挂其他外部工具。')
    }
    let instance = resolveEngine(instances, engineId)
    // 第一次真的要用一台还没接的引擎：先登记，再按登记后的事实判断。
    if (instance !== undefined && (instance.state === 'unsupported' || instance.state === 'unknown')
      && typeof engine?.ensureEngine === 'function') {
      const ensured = await engine.ensureEngine(instance.id)
      if (ensured.error !== undefined) {
        return fail('invalid', `${ensured.error}；这台机器上能用的是 ${availableEngines(instances)}`)
      }
      instances = await engine.instances()
      instance = resolveEngine(instances, ensured.instance.id)
    }
    const policy = room.policy === undefined ? null : roomPolicyOf(room)
    const fitIssue = engineFitReason(instance, policy, { role: member.role === 'verifier' ? 'verifier' : '' })
    if (fitIssue !== '') return fail('invalid', fitIssue)
    const requiresGate = resolveRoomType(room.roomType)?.readOnly !== true && member.permissions?.exec === true
    const issue = engineBlockReason(instance, { requireActing: requiresGate })
    if (issue !== '') {
      return fail('invalid', engineBlockCopy(issue, { available: availableEngines(instances) }))
    }
    if (engineId === member.body.engine && JSON.stringify(spec) === JSON.stringify(current)) {
      return fail('invalid', '还没有改动')
    }

    const oldBody = { ...member.body }
    // 换身体只换引擎：模型是引擎自己的身体，产品不知道也不记录。
    const nextBody = { ...oldBody, engine: instance.id }
    // 换身体是成员自己的事：平台不拿“换完还独不独立”拦住它。
    // 独不独立是复核那一刻要记录的事实，写进交付卡；它不决定能不能换。
    const nextMembers = (room.members ?? []).map(item => item.id === memberId
      ? { ...item, body: nextBody }
      : item)
    const nextIndependence = independenceOf({ members: nextMembers, instances })
    // store 更新后同一个房间对象会被就地改写：先记下换之前的事实。
    const wasIndependent = room.independence === 'vendor'
    const soul = roomModeOfRoom(room)?.memberSoul?.({
      ...member,
      prompt: spec.prompt,
      skills: spec.skills,
      mcp: spec.mcp,
    }) ?? spec.prompt
    try {
      // 换的是同一具身体：在同一个成员线程上换模型和设定，历史不重开。
      await engine.patchMemberBot(member.body.ref, {
        soul,
        description: member.station,
        // 换身体换的是同一份授权对象：工具面、副本、MCP、预算、档位一起换。
        lease: turnLeaseFor({
          member,
          scope: instance.capabilities?.scope,
          policy,
          grants: spec.mcp,
          roomTools: roomToolsFor(member),
          room,
          // 换到哪具身体，就带上哪具身体自己的控制面。
          engineSites: Array.isArray(instance.capabilities?.controlHosts) ? instance.capabilities.controlHosts : [],
        }),
        // 只点名引擎：模型由基座交给引擎自己决定。
        engine: instance.id,
      })
      // 没有技能可改时不去碰基座的技能库；聊天室成员本来就不挂工具。
      if (JSON.stringify(spec.skills) !== JSON.stringify(current.skills)) {
        await engine.setBotSkills(member.body.ref, spec.skills)
      }
      const updated = store.updateRoom(room.id, current => {
        const target = (current.members ?? []).find(item => item.id === memberId)
        if (target === undefined) return null
        target.body = {
          ...nextBody,
          // 换身体也换基座声明的工具面粒度。
          capabilities: { ...(oldBody.capabilities ?? {}), scope: instance.capabilities?.scope },
          // 控制面跟着身体走；没有就删掉旧的一行。
          ...(Array.isArray(instance.capabilities?.controlHosts) && instance.capabilities.controlHosts.length > 0
            ? { controlHosts: [...instance.capabilities.controlHosts] }
            : { controlHosts: undefined }),
          spec,
          ...(roomToolsFor(member).length === 0 ? {} : { roomTools: [...roomToolsFor(member)] }),
        }
        current.independence = independenceOf({ members: current.members, instances })
        if (current.pauseReason === PAUSE_REASON.member_error && current.memberError?.memberId === memberId) {
          current.state = ROOM_STATE.active
          current.pauseReason = null
          current.idle = false
          delete current.memberError
        }
        return {
          events: [{
            type: 'member.body.swapped',
            payload: {
              memberId,
              from: { ref: oldBody.ref, engine: oldBody.engine },
              to: { ref: oldBody.ref, engine: instance.id },
            },
          }],
        }
      })
      if (updated === null) throw new Error('房间状态已经变化，成员设置没有写入')
      store.appendMessage(room.id, {
        kind: 'system',
        text: `${member.name}调整好了：${labelOf(instances, oldBody.engine)} → ${labelOf(instances, instance.id)}。历史不变，接着做。`,
      })
      // 换完不再独立就如实说：这是交付卡上的一条事实，不是一次拒绝。
      if (wasIndependent && nextIndependence !== 'vendor') {
        store.appendMessage(room.id, {
          kind: 'system',
          text: `现在执行和复核都跑在 ${labelOf(instances, instance.id)} 上；交付卡会按这个事实标注，不再写独立复核。`,
        })
      }
      emit('room', store.readRoom(room.id) ?? updated)
      return ok({ room: updated, memberId })
    } catch (error) {
      return fail('conflict', `没能保存：${plainRuntimeError(error)}`)
    }
  }

  return { swap }
}
