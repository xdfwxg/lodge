import { isExecutor } from '../room-members.js'
import { instancesAtNeed } from '../instances.js'
import { availableEngines, engineBlockCopy, engineBlockReason, engineReady, resolveEngine } from '../../../shared/engine-readiness.js'
import { engineFitReason } from '../../../shared/engine-fit.js'
import { DESKTOP_MCP_SERVER_NAME } from '../../../shared/desktop-mcp.js'
import { desktopGrant } from '../../desktop-mcp.js'
import { supportsToolScoping } from '../tool-scope.js'
import { fail, ok } from '../result.js'
import { systemNotice } from '../notices.js'
import { createBodyFactory } from '../body.js'
import { bodyChangeBlocker } from '../body-change.js'
import { plainRuntimeError } from '../base-error.js'
import { stagesCompletedOf } from '../../../shared/room-status.js'
import { normalizeBodySpec } from '../body-spec.js'
import { independenceOf } from '../independence.js'
import { roomBulletin, roomModeOfRoom } from '../rooms/kinds.js'
import { membersFor } from '../roster.js'
import { grantBrowserToAll, stripBrowser } from '../room-access.js'
import { isBrowserGrant } from '../../../shared/room-access.js'
import { approvalOf, roomPolicyOf } from '../../../shared/room-policy.js'

const ROLE_ALIASES = { worker: 'worker', executor: 'worker', verifier: 'verifier' }
const ROLE_LABEL = { worker: '执行官', verifier: '验收员' }

const uniqueId = (room, role) => {
  const used = new Set((room.members ?? []).map(member => member.id))
  if (!used.has(role)) return role
  let index = 2
  while (used.has(`${role}-${index}`)) index += 1
  return `${role}-${index}`
}

// 添加 Bot 不是新增全局实体：往 room.members 追加一条带 body 的成员。
export const createMemberAdd = ({ store, engine, emit, attachMember, workspace, browserMcp = null, desktopMcp = null }) => {
  const bodies = createBodyFactory({ engine })
  const add = async (room, body = {}, options = {}) => {
    if (roomModeOfRoom(room)?.supportsMemberAdd !== true) return fail('invalid', '这间房不能添加成员')
    if (stagesCompletedOf(room)) {
      return fail('conflict', '房间已经交付，不能再加成员；要改成员，开一间新房')
    }
    const blocked = bodyChangeBlocker(room, '加成员', options)
    if (blocked !== null) return fail('conflict', blocked)
    const role = ROLE_ALIASES[typeof body.role === 'string' ? body.role : '']
    if (role === undefined) return fail('invalid', '只能添加执行官或验收员')
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 32) : ''
    if (name === '') return fail('invalid', '先给成员起个名字')
    if (room.workspace?.capabilities?.desktop === true && role === 'worker'
      && (room.members ?? []).some(isExecutor)) {
      return fail('conflict', '这台电脑一次只能有一位执行官；先移除已有的执行官，再加新的')
    }
    if ((room.members ?? []).some(member => String(member.name ?? '').toLowerCase() === name.toLowerCase())) {
      return fail('invalid', '房间里已经有同名成员')
    }
    let browserReady = true
    if (browserMcp !== null) browserReady = (await browserMcp.ensure?.()) === true
    const provider = workspace.provider(room)
    if (typeof provider.addMember !== 'function') return fail('conflict', '这个工作文件夹还不支持添加成员')

    // 加成员是真实需要：没检查过的引擎先检查一次，再决定谁来干。
    let instances = await instancesAtNeed(engine)
    const requested = typeof body.engine === 'string' ? body.engine.trim() : ''
    let instance = requested !== ''
      ? resolveEngine(instances, requested)
      : instances.find(item => engineReady(item, { requireActing: true }))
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
    // 角色边界和房间等级先于工具面：验收员只连模型，只连模型的房间不放控制面。
    const policy = roomPolicyOf(room)
    const fitIssue = engineFitReason(instance, policy, { role: role === 'verifier' ? 'verifier' : '' })
    if (fitIssue !== '') return fail('invalid', fitIssue)
    // 没有工具面的引擎（claude / codex v1）根本做不了工作室的活：这一条先于审批讲。
    const issue = engineBlockReason(instance, { requireActing: true })
    if (issue !== '') {
      return fail('invalid', engineBlockCopy(issue, { available: availableEngines(instances) }))
    }
    const template = membersFor('delivery-triad').find(member => member.role === role)
    const id = uniqueId(room, role)
    const defaultPrompt = template.prompt
      .replaceAll('你是执行官', `你是${name}`)
      .replaceAll('你是验收员', `你是${name}`)
    const { spec: bodySpec, error: specError } = normalizeBodySpec({
      input: { prompt: body.prompt, skills: body.skills, mcp: body.mcp },
      fallback: { prompt: defaultPrompt, skills: template.skills, mcp: template.mcp },
    })
    if (specError !== undefined) return fail('invalid', specError)
    const mode = roomModeOfRoom(room)
    const spec = {
      ...template,
      id,
      name,
      engine: instance.id,
      prompt: bodySpec.prompt,
      skills: bodySpec.skills,
      mcp: bodySpec.mcp,
      engineExplicit: true,
    }
    const granted = (browserReady ? grantBrowserToAll([spec]) : stripBrowser([spec]))[0]
    spec.mcp = granted.mcp
    if (room.workspace?.capabilities?.desktop === true && role === 'worker' && !spec.mcp.some(grant => grant?.server === DESKTOP_MCP_SERVER_NAME)) {
      // 这间房的工作区是这台电脑：执行官拿到电脑这双手，别的成员不拿。
      const ready = await desktopMcp?.ensure?.()
      if (ready !== true) return fail('invalid', '电脑操作的提供方没有准备好；先检查 LODGE_DESKTOP_MCP_URL')
      spec.mcp = [...spec.mcp, desktopGrant()]
    }
    bodySpec.mcp = spec.mcp
    if (role === 'verifier' && spec.mcp.some(grant => !isBrowserGrant(grant))) {
      return fail('invalid', '验收员只能使用只读浏览器，不能挂其他外部工具。')
    }
    Object.assign(spec, mode.memberRole?.(spec) ?? {})
    const soul = mode.memberSoul?.(spec) ?? bodySpec.prompt

    let memberWorkspace = null
    let incarnation = null
    let sharedUpdated = false
    try {
      memberWorkspace = provider.addMember({ room, member: spec })
      incarnation = await bodies.incarnate({
        member: spec,
        room,
        config: {
          engine: instance.id,
          scope: instance.capabilities?.scope,
          // 引擎自己的控制面：随租约放行，也写进边界卡。
          controlHosts: instance.capabilities?.controlHosts ?? [],
          soul,
          spec: bodySpec,
          ...(policy === null ? {} : { policy }),
        },
        thread: {
          name: `${room.name} · ${name}`,
          goal: room.goal,
          bulletin: roomBulletin(room.goal, room.handoffBrief ?? null),
          cwd: memberWorkspace.path,
        },
      })
      // 能力是基座声明的事实：工具面粒度、能否看图，房间和提示词读同一份。
      incarnation.body = {
        ...incarnation.body,
        capabilities: {
          ...(incarnation.body.capabilities ?? {}),
          images: instance.capabilities?.images === true,
          imagesChecked: instance.capabilities?.imagesChecked === true,
          scope: instance.capabilities?.scope,
        },
      }
      await workspace.writeMemberEnv({ room: { id: room.id }, memberId: id, path: memberWorkspace.path, port: memberWorkspace.port })
      const refs = [...(room.members ?? []).map(member => member.body?.ref), incarnation.body.ref]
      sharedUpdated = await bodies.join({ room, refs })

      const updated = store.updateRoom(room.id, current => {
        current.members = [...(current.members ?? []), {
          id,
          name,
          title: template.title,
          role: template.role,
          roleKind: spec.roleKind ?? (role === 'worker' ? 'executor' : 'verifier'),
          roleProfile: spec.roleProfile ?? name,
          station: template.station,
          permissions: template.permissions,
          writeScope: template.writeScope,
          toolSurface: template.toolSurface,
          approval: policy === null
            ? template.approval
            : (supportsToolScoping(instance.capabilities?.scope) ? approvalOf(policy) : 'ask'),
          body: incarnation.body,
        }]
        current.worktrees = { ...(current.worktrees ?? {}), [id]: memberWorkspace.path }
        current.branches = { ...(current.branches ?? {}), [id]: memberWorkspace.branch }
        current.ports = { ...(current.ports ?? {}), [id]: memberWorkspace.port }
        current.workspaceEnv = { ...(current.workspaceEnv ?? {}), [id]: memberWorkspace.environment }
        current.independence = independenceOf({ members: current.members, instances })
        return {
          events: [{
            type: 'member.added',
            payload: { memberId: id, role, engine: incarnation.body.engine },
          }],
        }
      })
      if (updated === null) throw new Error('房间状态已变化，成员没有写入')
      try {
        await attachMember?.(room.id, id)
      } catch (error) {
        systemNotice({
          store,
          roomId: room.id,
          text: `${name}已经加进房间，但连接还没接上；稍后重试会自动连上。`,
          error,
        })
      }
      // 说实际的引擎和模型，不说请求的那份：两者不一致时（引擎换过、模型回退过）房间要说得对。
      const actual = incarnation.body ?? {}
      const actualInstance = (Array.isArray(instances) ? instances : []).find(item => item?.id === actual.engine) ?? instance
      store.appendMessage(room.id, {
        kind: 'system',
        text: `给房间加了一位${ROLE_LABEL[role]}：${name}（${actualInstance?.name ?? actualInstance?.id ?? actual.engine}）。`,
      })
      if (incarnation.fallback === true && typeof incarnation.reason === 'string' && incarnation.reason !== '') {
        store.appendMessage(room.id, {
          kind: 'system',
          text: `${name}没有按点名的那一位开出来：${incarnation.reason}`,
        })
      }
      if (!browserReady) {
        store.appendMessage(room.id, { kind: 'system', text: `${name}这次不查网页：浏览器没准备好。` })
      }
      emit('room', store.readRoom(room.id) ?? updated)
      return ok({ room: updated, memberId: id })
    } catch (error) {
      if (sharedUpdated === true) {
        try {
          const refs = (room.members ?? []).map(member => member.body?.ref)
          await bodies.join({ room, refs })
        } catch {}
      }
      if (incarnation !== null) await bodies.retire(incarnation.body)
      if (memberWorkspace !== null && typeof provider.removeMember === 'function') {
        try { provider.removeMember({ room, member: spec }) } catch {}
      }
      return fail('conflict', `没能添加成员：${plainRuntimeError(error)}`)
    }
  }

  return { add }
}
