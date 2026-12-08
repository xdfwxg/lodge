import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import * as log from '../../log.js'
import { created, fail } from '../../result.js'
import { normalizePlan, normalizeRequest, resolveMembers } from './input.js'
import { buildRoomRecord, initialRoomMessages } from './record.js'
import { createProvisioner } from './provision.js'
import { bodyIssueText } from '../../body-check.js'
import { plainRuntimeError } from '../../base-error.js'
import { ROOM_STATE, ROUND_STATUS } from '../../../../shared/states.js'
import { prepareWorkspace, resolveWorkspaceProvider } from './workspace.js'
import { roomModeForType } from '../kinds.js'
import { resolveOrchestration } from '../../orchestration/index.js'
import { executorsNeeded } from '../../../../shared/crew-proposal.js'
import { gateRecordOf } from '../../gate/index.js'
import { transferOf } from '../../../../shared/transfer.js'
import { grantBrowserToAll, needsBrowser, stripBrowser } from '../../room-access.js'
import { networkModeOf } from '../../../../shared/room-policy.js'
import { engineFitsRoom } from '../../../../shared/engine-fit.js'
import { uniqueRoomShort } from './short-id.js'
import { buildRoundFromRoom, composeRoundView, shortTitleOf, studioFromRoom } from '../../rounds/record.js'
import { retireRoomResources } from '../live/retire.js'
import { renderFactsOf } from '../render-capability.js'
import { visionRequirementOf } from '../../vision.js'

const deliveryTitleFor = (goalTitle, handoffBrief) => {
  if (handoffBrief === null || handoffBrief === undefined) return goalTitle
  const topic = String(handoffBrief.topic ?? '').trim()
  const target = /[写存落交放](?:入|进|到)\s*([A-Za-z0-9_./-]+\.[A-Za-z0-9]+)/.exec(topic)
  if (target !== null) return `写入 ${target[1]}`
  // 步骤名就是这一步要做的事；交接简报再长也要说清是哪件事，不能缩成“完成交接简报”。
  if (topic === '') return goalTitle
  return topic.length <= 24 ? topic : `${topic.slice(0, 24)}…`
}

// 模板驱动建房：模板只是起点；roster 可以按需组合角色，每个成员一个基座线程与工作区。
export const createRealRoom = async ({ store, engine, live, emit, body, workspace = null, ports, intoRoom = null }) => {
  const request = normalizeRequest(body)
  if (request.error !== undefined) return fail('invalid', request.error)
  const {
    goal,
    name,
    roomType,
    project,
    orchestration,
    autoDeliver,
    approval,
    handoffBrief,
    handoffBriefReviewed,
    receipt,
    sourceRoomId,
    sourceName,
    bootstrap,
    policy,
    verifier,
    verifierPrompt,
    budgetMicroUsd,
    budgetTokens,
  } = request
  const mode = roomModeForType(roomType.id)
  // 聊天室进入执行：同一间房换引擎——同一个 id、同一段对话、同一个名字，不另开一间房。
  if (intoRoom !== null) {
    if (intoRoom.roomType !== 'chat') return fail('conflict', '只有聊天室能从讨论进入执行')
    if (intoRoom.state !== ROOM_STATE.active) return fail('conflict', '房间已经停了')
  }
  const capabilities = engine.capabilities()
  if (capabilities.provisioning !== true) return fail('conflict', '当前版本还不支持从界面建房')
  if (capabilities.mentions !== true) return fail('conflict', '当前版本还不支持 @ 唤醒，无法建房')

  const { plan, error: planError } = normalizePlan({ body })
  if (planError !== undefined) return fail('invalid', planError)
  const gate = mode.evaluateGate({ handoffBrief, humanReviewed: handoffBriefReviewed })
  if (gate.decision === 'reject') {
    const issues = gate.issues.map(issue => issue.text).join('；')
    return fail('invalid', `还不能开工：${issues}`)
  }
  const membersResult = resolveMembers(body, roomType, { bootstrap })
  if (membersResult.error !== undefined) return fail('invalid', membersResult.error)
  let { templateId, roster, workers, verifiers, worker, lead, align } = membersResult
  // A confirmed handoff brief already did the alignment at the Gate; do not ask for it
  // again inside the studio.
  const initialAlign = align && (handoffBrief === null || handoffBrief === undefined)
  if (typeof mode.validateRoster === 'function') {
    try {
      mode.validateRoster(roster, { bootstrap })
    } catch (error) {
      return fail('invalid', `成员组合不可用：${error?.message ?? error}`)
    }
  }
  const resolvedPlan = mode.resolvePlan(plan, roster)
  // 谁需要眼睛由契约决定：视觉输入归执行官，视觉交付被 evidence 要求盖住才要验收员看。
  const visionRequirement = roomType.id === 'studio'
    ? visionRequirementOf({ goal, plan, contract: plan?.contract })
    : { workerInput: false, verifierEvidence: false }
  // 建房时直接带方案：并行与否由工作包决定，和规划师走 submit_plan 的规则一致。
  const roomOrchestration = resolvedPlan !== null && executorsNeeded(resolvedPlan.stages) > 1
    ? resolveOrchestration('parallel')
    : orchestration
  for (const member of roster) {
    if (member.mcp.length > 0 && capabilities.mcp !== true) {
      return fail('conflict', '当前版本还不支持外部工具')
    }
  }
  const wantsSkills = roster.some(member => (member.skills ?? []).length > 0)
  if (wantsSkills) {
    // 技能库可能刚刚才连上基座；这次建房先重试一次，而不是要求用户重启 Lodge。
    const ready = await ports.roleSkills?.ready?.()
    if (ready === false) {
      return fail('conflict', '角色技能还没有准备好；先检查 Lodge 服务的技能库，或稍后重启 Lodge')
    }
  }
  // 建房之前先看同一份就绪事实：后台旧了、没连上都当场说清，不让房间跑起来再空等。
  // 引擎实现不了这次握手时（测试替身、旧驱动）不假装知道，交给后面的真实调用。
  const readiness = typeof engine.readiness === 'function' ? await engine.readiness() : null
  if (readiness !== null && readiness.state !== 'ok') {
    return fail('conflict', readiness.state === 'outdated'
      ? '后台服务比应用旧，缺这次要用的能力；更新并重启后台服务后再建房间'
      : '没连上后台服务；先确认它在运行，再建房间')
  }
  // 工作室的边界靠沙箱；后台明确关掉时，不假装有边界。
  if (roomType.id === 'studio' && readiness?.sandbox === 'off') {
    return fail('conflict', '后台服务的沙箱没有打开；工作室的边界靠它，先在服务设置里打开沙箱再建房间')
  }
  if (wantsSkills) {
    const skillsReady = readiness !== null
      ? readiness.skillsLibrary === true
      : (typeof engine.features === 'function' ? (await engine.features())?.skillsLibrary === true : null)
    if (skillsReady === false) {
      return fail('conflict', 'Lodge 服务的技能库还没打开；先打开技能库，或去掉成员技能')
    }
  }

  // 进入执行时沿用聊天室的真实文件夹；聊天室自己的临时目录不搬过去，执行换一份干净的工作区。
  const chatFolder = intoRoom !== null && intoRoom.workspace?.provider !== 'plain' && typeof intoRoom.sourceRepo === 'string'
    ? intoRoom.sourceRepo
    : ''
  const requestedRepo = typeof body.repoPath === 'string' && body.repoPath.trim() !== ''
    ? body.repoPath.trim()
    : chatFolder
  const probeShort = randomUUID().slice(0, 8)
  const probeRepo = requestedRepo === '' ? join(ports.workspace.root(), `room-${probeShort}`) : resolve(requestedRepo)
  const providerResult = resolveWorkspaceProvider({
    body,
    workspace,
    requestedRepo,
    sourceRepo: probeRepo,
    workspacePort: ports.workspace,
    preferPlainForEmpty: roomType.id === 'studio',
  })
  if (providerResult.error !== undefined) return fail('invalid', providerResult.error)
  const provider = providerResult.provider
  // 短 id 同时是工作区目录和分支名；撞上残留目录时换一个，而不是复用别人的工作区。
  // 进入执行时房间 id 不变，短 id 也就不变。
  const short = intoRoom === null
    ? uniqueRoomShort({ store, workspace: ports.workspace, provider })
    : String(intoRoom.id).replace(/^room-/, '')
  const sourceRepo = requestedRepo === '' ? join(ports.workspace.root(), `room-${short}`) : resolve(requestedRepo)
  const workspaceCaps = provider.capabilities()
  if (workspaceCaps.desktop === true) {
    // 电脑只有工作室能碰：聊天室没有工作区，也就没有这双手。
    if (roomType.id !== 'studio') {
      return fail('invalid', '聊天室不能在这台电脑上干活；要交付就开工作室')
    }
    const ready = await ports.desktopMcp?.ensure?.()
    if (ready !== true) {
      return fail('invalid', '这台电脑还没有接上电脑操作的提供方；先配置 LODGE_DESKTOP_MCP_URL')
    }
  }
  if (workspaceCaps.isolation === 'direct') {
    // 原地修改没有验收副本；验收员只读，避免 exec 改到用户目录。
    roster = roster.map(member => (
      member.role === 'verifier' || member.roleKind === 'verifier'
        ? { ...member, permissions: { ...member.permissions, exec: false, write: false }, toolSurface: ['read'] }
        : member
    ))
    verifiers = roster.filter(member => member.role === 'verifier')
  }
  if (roomType.readOnly === true) {
    // 聊天室只读：成员只讨论，不执行工具、不改文件。
    roster = roster.map(member => ({
      ...member,
      permissions: { read: true, exec: false, write: false },
      toolSurface: ['read'],
      writeScope: 'none',
    }))
  }
  if (roomType.readOnly !== true && workers.length > 1 && workspaceCaps.merge !== true) {
    return fail('conflict', '当前工作区不支持并行合并；先只保留一个执行官')
  }
  roster = grantBrowserToAll(roster)
  let browserReady = true
  if (needsBrowser(roster) && ports.browserMcp !== null && ports.browserMcp !== undefined) {
    browserReady = (await ports.browserMcp.ensure?.()) === true
    if (!browserReady) roster = stripBrowser(roster)
  }
  let workspaces = null

  const roomId = `room-${short}`
  const provisioner = createProvisioner({ engine })
  let room = null
  let stored = false
  // 建房失败或政策拒绝时，把已经建出来的成员、基座房间和工作区一起收回。
  const discard = async () => {
    await provisioner.cleanup()
    try {
      if (workspaces !== null) provider.cleanupRoom({ source: sourceRepo, workspaces })
    } catch {}
    if (requestedRepo === '') {
      try { ports.workspace.remove(sourceRepo) } catch {}
    }
  }
  // 讨论期的成员身体、群和临时目录，只有在工作室存好、接上之后才算真正被替代。
  // 提前退役或删除，工作室一旦没建起来，聊天室就再也接不回来。
  const retireIntoRoom = async () => {
    if (intoRoom === null) return
    // 只删平台给聊天室生成的 plain 临时目录：它不进执行，讨论期的残留也不搬进交付。
    // 人选的非 git 文件夹是用户的数据，一个文件都不能动；git 源（即使是平台生成的）
    // 会被工作室接着用，删了就删掉了执行自己的源仓库。
    if (
      intoRoom.workspace?.provider === 'plain' &&
      intoRoom.workspace?.sourceGenerated === true &&
      typeof intoRoom.sourceRepo === 'string' &&
      intoRoom.sourceRepo !== ''
    ) {
      try { ports.workspace.remove?.(intoRoom.sourceRepo) } catch {}
    }
    try {
      await retireRoomResources({ engine, room: intoRoom })
    } catch (error) {
      // 工作室已经在跑；讨论期的旧成员留在基座里是清理问题，不能把这次执行判成失败。
      log.warn(`[promote] room ${room?.id ?? ''} 讨论期的成员没有完全退出：${error?.message ?? error}`)
    }
  }
  try {
    if (intoRoom !== null) {
      // 讨论用的成员身体和群在进入执行时不再用：先从 live 上摘下来，等工作室接上再退役它们。
      try { live.detach?.(intoRoom.id) } catch {}
    }
    workspaces = await prepareWorkspace({ provider, sourceRepo, short, roster, workspacePort: ports.workspace })
    const goalTitle = shortTitleOf(goal)
    const deliveryTitle = deliveryTitleFor(goalTitle, handoffBrief)
    const title = name === '' ? goalTitle : name
    const provisioned = await provisioner.provision({
      roster,
      short,
      title,
      goal,
      handoffBrief,
      align: initialAlign,
      workspaces,
      verifiers,
      roomType: roomType.id,
      policy,
      desktop: workspaceCaps.desktop === true,
      visionRequirement,
      })
    // 身体体检：没装好或没登录的模型在开工前就拦下，不把失败留到第一回合。
    const bodyIssues = (provisioned.bodyIssues ?? []).filter(item => item.issue !== '')
    if (bodyIssues.length > 0) {
      await discard()
      return fail('invalid', `成员还没准备好：${bodyIssueText(bodyIssues)}`)
    }
    // 验收员要自己在副本里跑检查，不能降级成只读：不会确认外部动作的模型不能当验收员。
    const members = provisioned.members
    // 外部动作只有在会停下来问人时才安全；不会问的执行官不能开工。
    // 聊天室虽然只读，但读文件和只读公网也要经过同一张确认卡。
    // 引擎自己有审批通道的走原生；没有的由基座网关在外部 MCP 工具转发前问。
    // 两条都没有的驱动不经过审批卡，做不了要动手的活：工作室里的执行官不能交给它们。
    const blocked = members.filter(member => (
      provisioned.approvalGates?.[member.id] === false &&
      provisioned.toolGates?.[member.id] !== false &&
      (roomType.readOnly === true || member.permissions?.exec === true)
    ))
    if (blocked.length > 0) {
      await discard()
      return fail(
        'invalid',
        roomType.readOnly === true
          ? `${blocked.map(member => member.name).join('、')}用的模型不会先问你；聊天室要读文件或联网，换一个会先问你的模型。`
          : `${blocked.map(member => member.name).join('、')}用的模型不会逐次确认外部动作；换一个会先问你的模型，或把这件事放进聊天室讨论。`,
      )
    }
    // 工作室里每个角色都要动手（规划师读文件和 gate、执行官改、验收员跑检查）；
    // 聊天室只聊天，没有工具面的成员照样能发言。
    const toolLess = members.filter(member => (
      provisioned.toolGates?.[member.id] === false && roomType.readOnly !== true
    ))
    if (toolLess.length > 0) {
      await discard()
      return fail('invalid', `${toolLess.map(member => member.name).join('、')}用的模型这一版还不能改文件、跑命令；要动手的活请换一个能动手的模型。`)
    }
    // “只连模型”靠基座的按成员边界；别的引擎收不到这个声明，建房时就说清楚。
    if (networkModeOf(policy) === 'model') {
      let modes = []
      try {
        modes = (await engine.health?.())?.networkModes ?? []
      } catch {
        modes = []
      }
      if (!modes.includes('model')) {
        await discard()
        return fail('invalid', '这个基座还不支持“只连模型”；先升级基座。')
      }
      // 基座能不能按成员收窄边界，由它声明的 scope 说；不按引擎名字猜。
      const unscoped = members.filter(member => member.body?.capabilities?.scope !== 'exact')
      if (unscoped.length > 0) {
        await discard()
        return fail('invalid', `这些成员用的模型不支持“只连模型”：${unscoped.map(member => member.name).join('、')}。`)
      }
    }
    const builtStages = roomType.buildStages({ title: deliveryTitle, plan: resolvedPlan, align: initialAlign, bootstrap })
    room = buildRoomRecord({
      short,
      title,
      goal,
      handoffBrief,
      receipt,
      transfer: transferOf({ handoffBrief, receipt, fromRoomId: sourceRoomId, fromRoomName: sourceName }),
      templateId,
      plan: resolvedPlan,
      independence: provisioned.independence,
      members,
      chatRoom: provisioned.chatRoom,
      chatHost: provisioned.chatHost,
      lead,
      workers,
      verifiers,
      sourceRepo,
      workspaces,
      provider,
      workspaceCaps,
      roomType,
      budgetMicroUsd: budgetMicroUsd ?? null,
      budgetTokens: budgetTokens ?? null,
      orchestration: roomOrchestration.id,
      autoDeliver,
      approval,
      builtStages,
      align: initialAlign,
      policy,
      verifierPreference: verifier,
      gate: gateRecordOf({
        review: gate,
        humanReviewed: handoffBriefReviewed,
      }),
    })
    // 盲测变体只给评测用；产品默认不写，验收提示词走 full。
    if (verifierPrompt !== null && verifierPrompt !== undefined) room = { ...room, verifierPrompt }
    // 渲染能力是建房时的基座事实：任务包、成员环境和验收预览读同一份声明。
    // 路径和二进制不进房间；房间只记“能不能渲染什么”。
    try {
      const render = typeof ports.renderInfo === 'function' ? await ports.renderInfo() : null
      const facts = renderFactsOf(render)
      if (facts !== undefined && facts !== null) room = { ...room, render: facts }
    } catch {}
    // 没选文件夹时源目录是平台生成的；删房时只有这种源目录能一起删。
    if (requestedRepo === '') room = { ...room, workspace: { ...room.workspace, sourceGenerated: true } }
    // 来源是聊天/回执/子房交接的事实；项目关系走 project 表，不再挂在房间上。
    if (typeof sourceRoomId === 'string' && sourceRoomId !== '') room = { ...room, sourceRoomId }
    if (typeof sourceName === 'string' && sourceName !== '') room = { ...room, sourceName }
    // 记住建房时的 HEAD：阶段起点万一没记下，验收和交付还有据可依。
    try {
      const startHead = typeof room.repoPath === 'string' && room.repoPath !== ''
        ? provider.head?.({ path: room.repoPath })
        : null
      if (typeof startHead === 'string' && startHead !== '') room = { ...room, startHead }
      // 起点脏改动是基线的一部分：不记录，验收只能看见“改动”，分不清是执行官的还是本来就在的。
      const changes = typeof room.repoPath === 'string' && room.repoPath !== ''
        ? await provider.changes?.({ path: room.repoPath })
        : null
      room = {
        ...room,
        baseline: {
          head: startHead ?? room.startHead ?? null,
          dirtyFiles: Array.isArray(changes?.files) ? changes.files.slice(0, 200) : [],
          dirtyStatus: String(changes?.status ?? '').slice(0, 4000),
          capturedAt: Date.now(),
        },
      }
    } catch {}
    let sharedMemory = []
    try {
      sharedMemory = ports.memory?.shared?.({ sourceRepo, limit: 3 }) ?? []
    } catch {}
    if (sharedMemory.length > 0) room = { ...room, sharedMemory }
    const projectRecord = project !== null && typeof project.northStar === 'string' && project.northStar !== ''
      ? { id: `project-${short}`, name: project.northStar.slice(0, 60), northStar: project.northStar }
      : null
    const firstRound = buildRoundFromRoom({
      room,
      projectId: projectRecord?.id ?? null,
      ordinal: 1,
      status: ROUND_STATUS.active,
      inputs: body?.inputs ?? null,
    })
    // 同一间房：id、名字、创建时间沿用聊天室那一间；对话留在消息表里，时间线接着往下走。
    const studio = intoRoom === null
      ? studioFromRoom(room, firstRound)
      : {
        ...studioFromRoom(room, firstRound),
        createdAt: intoRoom.createdAt ?? room.createdAt,
        version: intoRoom.version ?? room.version,
        name: intoRoom.name || room.name,
      }
    // 项目、房间和第一轮是同一次建房：任何一张表写失败都一起回滚。
    const commitRoom = () => {
      if (projectRecord !== null) store.writeProject(projectRecord)
      store.writeRoom(studio)
      store.writeWorkRound(firstRound)
    }
    if (typeof store.transaction === 'function') store.transaction(commitRoom)
    else commitRoom()
    room = composeRoundView(studio, firstRound)
    stored = true
    store.appendEvent(room.id, intoRoom === null ? 'room.created' : 'room.promoted', {
      live: true,
      templateId,
      members: room.members,
      sourceRepo,
      branch: room.branch,
    })
    if (intoRoom !== null) store.appendMessage(room.id, { kind: 'system', text: '讨论有了结论；这间房进入执行。' })
    ports.roomFiles.writeGoal(room)
    for (const message of initialRoomMessages({
      room,
      plan: resolvedPlan,
      templateId,
      roster,
      builtStages,
      workspaces,
      engineFallbacks: provisioned.engineFallbacks,
      approvalGates: provisioned.approvalGates,
    })) {
      store.appendMessage(room.id, message)
    }
    if (typeof provisioned.workerVisionNotice === 'string' && provisioned.workerVisionNotice !== '') {
      store.appendMessage(room.id, { kind: 'system', text: provisioned.workerVisionNotice })
    }
    if (!browserReady) {
      store.appendMessage(room.id, { kind: 'system', text: '浏览器没准备好，这间房的成员这次不查网页。' })
    }
    await live.attach(room, { resume: false })
    // 工作室已经存好、接上，讨论时才退役旧的成员和群。
    await retireIntoRoom()
    // 规划师只选引擎：把这台机器上、这间房等级里能开工的引擎列给它，模型由每台引擎自己决定。
    // 只连模型的房间不列需要自己控制面的引擎：列出来它也会选，平台再换一次只是白绕一圈。
    const engines = (typeof engine.instances === 'function' ? await engine.instances() : [])
      .filter(item => engineFitsRoom(item, policy, { role: 'worker' }))
    room = await mode.start({
      engines,
      store,
      live,
      room,
      plan: resolvedPlan,
      align: initialAlign,
      workers,
      lead,
      worker,
      roster,
      goal,
      emit,
    })
    room = store.readRoom(room.id) ?? room
    emit('room', room)
    return created({ room })
  } catch (error) {
    if (!stored) {
      await discard()
      // 工作室没建起来：讨论时的成员和群还在，把聊天室接回 live，原来的讨论照旧能继续。
      if (intoRoom !== null) {
        try { await live.attach(intoRoom, { resume: false }) } catch {}
      }
      throw new Error(`房间没能建起来：${plainRuntimeError(error)}`)
    }
    store.appendMessage(room.id, {
      kind: 'system',
      text: intoRoom === null
        ? `房间建好了，但没能启动：${plainRuntimeError(error)}`
        : `讨论已经有了结论，但执行没能开始：${plainRuntimeError(error)}`,
    })
    return created({ room, warning: plainRuntimeError(error) })
  }
}
