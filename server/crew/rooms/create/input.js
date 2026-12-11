import { roomModeForType } from '../kinds.js'
import { resolveOrchestration } from '../../orchestration/index.js'
import { resolveRoomType } from '../kinds.js'
import { normalizeHandoffBrief } from '../../../../shared/handoff-brief.js'
import { contractVisualProblemOf, goalSentencesOf, normalizeContract, resolveGoalCovers } from '../../../../shared/contract.js'
import { normalizeReceipt } from '../../../../shared/receipt.js'
import { stripAttachmentTags } from '../../../../shared/attachments.js'
import { visualInputsProblemOf } from '../../../../shared/crew-proposal.js'
import { normalizeRoomPolicy } from '../../../../shared/room-policy.js'
import {
  DEFAULT_TEMPLATE_ID,
  roleMembers,
  rosterFromRoles,
  membersFor,
  TEMPLATES,
  validateRoster,
} from '../../roster.js'

const cleanText = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

// 建房时可以点名一位验收员（评测、专用机器）；不点名就由平台按阶段结构挑。
const normalizeVerifier = value => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const engine = typeof value.engine === 'string' ? value.engine.trim().slice(0, 40) : ''
  if (engine === '') return null
  const model = typeof value.model === 'string' ? value.model.trim().slice(0, 80) : ''
  return { engine, ...(model === '' ? {} : { model }) }
}

const VERIFIER_PROMPT_VARIANTS = new Set(['full', 'domain', 'minimal'])

const normalizeProject = value => {
  if (value === null || typeof value !== 'object') return null
  const northStar = cleanText(value.northStar, 1000)
  return northStar === '' ? null : { northStar }
}

export const normalizeRequest = body => {
  const goal = typeof body.goal === 'string' ? body.goal.trim() : ''
  if (goal === '' || goal.length > 2000) return { error: '目标不能为空，且不超过 2000 字' }
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (name.length > 60) return { error: '房间名称不能超过 60 字' }
  const roomType = resolveRoomType(body.roomType)
  if (roomType === null) return { error: '未知的房间类型' }
  // 工作室不再在建房时选成员：没有成员、没有方案，就先只带规划师开工。
  const isStudio = roomType.id === 'studio'
  const verifierPrompt = body.verifierPrompt === undefined || body.verifierPrompt === null ? null : body.verifierPrompt
  if (verifierPrompt !== null && !VERIFIER_PROMPT_VARIANTS.has(verifierPrompt)) {
    return { error: '验收员提示词变体只能是 full、domain 或 minimal' }
  }
  const requested = Array.isArray(body.members) ? body.members : []
  const hasMembers = requested.length > 0
  const hasPlan = body.plan !== undefined && body.plan !== null
  // 只带规划师也算启动态；探针和定制规划师模型走这条路，不算组队完成。
  const onlyPlanner = hasMembers && requested.every(member => member?.role === 'lead')
  const bootstrap = isStudio && !hasPlan && (!hasMembers || onlyPlanner)
  const autoDeliver = isStudio && body.autoDeliver === true
  // 界面房间默认停下等人批准合同；评测/脚本房间经平台校验后自动批准。
  const approval = isStudio && body.approval === 'human' ? 'human' : 'auto'
  // 编排归系统：按工作包的独立程度决定；建房请求里带了就走拒绝，不静默忽略。
  if (body.orchestration !== undefined || body.plan?.orchestration !== undefined) {
    return { error: '编排方式由系统按工作包决定，建房时不能指定' }
  }
  const orchestration = resolveOrchestration(null)
  const handoffBrief = normalizeHandoffBrief(body.handoffBrief)
  const handoffBriefReviewed = body.handoffBriefReviewed === true
  const receipt = normalizeReceipt(body.receipt)
  const sourceRoomId = typeof body.sourceRoomId === 'string' ? body.sourceRoomId.trim().slice(0, 120) : ''
  const sourceName = typeof body.sourceName === 'string' ? body.sourceName.trim().slice(0, 120) : ''
  const project = isStudio ? normalizeProject(body.project) ?? { northStar: goal } : null
  const budgetMicroUsd = Number(body.budgetMicroUsd)
  const budgetTokens = Number(body.budgetTokens)
  const { policy, error: policyError } = normalizeRoomPolicy(body.policy)
  if (policyError !== undefined) return { error: policyError }
  return {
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
    verifier: normalizeVerifier(body.verifier),
    ...(verifierPrompt === null ? {} : { verifierPrompt }),
    ...(Number.isFinite(budgetMicroUsd) && budgetMicroUsd > 0 ? { budgetMicroUsd } : {}),
    ...(Number.isFinite(budgetTokens) && budgetTokens > 0 ? { budgetTokens } : {}),
  }
}

export const normalizePlan = ({ body }) => {
  let plan = null
  if (body.plan !== undefined && body.plan !== null) {
    // 建房时直接带方案也接受句子 id：和规划师提交走同一套还原。
    const sentences = goalSentencesOf(body.goal)
    const rawContract = body.plan.contract
    const contractInput = rawContract !== null && typeof rawContract === 'object' && Array.isArray(rawContract.outcomes)
      ? {
        ...rawContract,
        outcomes: rawContract.outcomes.map(outcome => (
          outcome !== null && typeof outcome === 'object' && Array.isArray(outcome.covers)
            ? { ...outcome, covers: resolveGoalCovers({ covers: outcome.covers, sentences }) }
            : outcome
        )),
      }
      : rawContract
    const contract = normalizeContract(contractInput)
    // 建房时直接给方案也不能绕过规划师的契约规则：边界、非目标、每条要求的验收方式。
    // 这些规则和规划师交方案时读同一份；少一条，执行官写什么都会被放过。
    if (contract !== null) {
      const visualProblem = contractVisualProblemOf(contract)
      if (visualProblem !== '') return { error: visualProblem }
      if (contract.boundaries.length === 0) return { error: '契约没有边界：写清这一步不能碰什么' }
      if (contract.nonGoals.length === 0) return { error: '契约没有非目标：写清这一步不做什么' }
      const unchecked = contract.outcomes.find(item => item.acceptance === undefined)
      if (unchecked !== undefined) {
        return { error: `契约要求「${unchecked.id}」没有写怎么验收：加 acceptance——能亲眼看到的写 {kind:"evidence"}，只能人判断的写 {kind:"judgment",why}` }
      }
      const noExample = contract.outcomes.find(item => (
        item.acceptance?.kind === 'evidence' && item.acceptance.examples === undefined
      ))
      if (noExample !== undefined) {
        return { error: `契约要求「${noExample.id}」是能亲眼看到的，但没有给例子：acceptance 写成 {kind:"evidence", examples:[…]}` }
      }
    }
    // 有契约时 done 是契约的投影，不再读第二份 done。
    const done = contract === null
      ? (Array.isArray(body.plan.done)
        ? body.plan.done
          .filter(item => typeof item === 'string' && item.trim() !== '')
          .map(item => item.trim().slice(0, 200))
          .slice(0, 6)
        : [])
      : contract.outcomes.map(item => item.statement)
    if (done.length === 0) return { error: '方案里没有可核对的结果' }
    const plannedStages = []
    if (Array.isArray(body.plan.stages)) {
      if (body.plan.stages.length > 3) return { error: '方案最多拆成 3 步' }
      for (const [index, item] of body.plan.stages.entries()) {
        const title = typeof item?.title === 'string' ? stripAttachmentTags(item.title).trim().slice(0, 80) : ''
        const deliverable = typeof item?.deliverable === 'string'
          ? stripAttachmentTags(item.deliverable).trim().slice(0, 500)
          : ''
        if (title === '') return { error: `第 ${index + 1} 步缺少名字` }
        if (deliverable === '') return { error: `第 ${index + 1} 步缺少交付物：写清做完会得到什么` }
        // 执行者由系统按工作包和执行官人数分配，计划里不能指定。
        if (item?.assignees !== undefined) {
          return { error: `第 ${index + 1} 步不能指定执行者：系统按工作包分配` }
        }
        const clauseIds = Array.isArray(item?.clauseIds)
          ? item.clauseIds
            .filter(id => typeof id === 'string' && id.trim() !== '')
            .map(id => id.trim().slice(0, 40))
            .slice(0, 6)
          : []
        if (contract !== null) {
          const contractIds = new Set(contract.outcomes.map(outcome => outcome.id))
          const unknown = clauseIds.filter(id => !contractIds.has(id))
          if (unknown.length > 0) {
            return { error: `第 ${index + 1} 步引用了契约里没有的要求：${unknown.join('、')}` }
          }
        }
        plannedStages.push({
          title,
          deliverable,
          ...(contract !== null && clauseIds.length === 0 && index === 0
            ? { clauseIds: contract.outcomes.map(outcome => outcome.id) }
            : clauseIds.length === 0 ? {} : { clauseIds }),
          ...(Array.isArray(item?.packages)
            ? {
              packages: item.packages
                .filter(pkg => typeof pkg?.title === 'string' && pkg.title.trim() !== '')
                .slice(0, 4)
                .map(pkg => ({
                  title: pkg.title.trim().slice(0, 80),
                  files: (Array.isArray(pkg.files) ? pkg.files : [])
                    .filter(file => typeof file === 'string' && file.trim() !== '')
                    .slice(0, 12)
                    .map(file => file.trim().slice(0, 200)),
                  clauseIds: (Array.isArray(pkg.clauseIds) ? pkg.clauseIds : [])
                    .filter(id => typeof id === 'string' && id.trim() !== '')
                    .slice(0, 6)
                    .map(id => id.trim().slice(0, 40)),
                })),
            }
            : {}),
        })
      }
    }
    if (Array.isArray(body.plan.answers) && body.plan.answers.length > 3) {
      return { error: '方案最多 3 个问题；先把不必要的分叉合并或留到后面再说' }
    }
    const answers = Array.isArray(body.plan.answers)
      ? body.plan.answers
        .filter(item => typeof item?.question === 'string' && item.question.trim() !== '' && typeof item?.answer === 'string')
        .map(item => ({ question: item.question.trim().slice(0, 300), answer: item.answer.trim().slice(0, 300) }))
        .slice(0, 3)
      : []
    const inputs = Array.isArray(body.plan.inputs)
      ? body.plan.inputs
        .filter(item => typeof item === 'string' && item.trim() !== '')
        .map(item => item.trim().slice(0, 200))
        .slice(0, 20)
      : []
    const hasVisualInputs = Array.isArray(body.plan.visualInputs)
    const visualInputs = Array.isArray(body.plan.visualInputs)
      ? body.plan.visualInputs
        .filter(item => typeof item === 'string' && item.trim() !== '')
        .map(item => item.trim().slice(0, 200))
        .slice(0, 20)
      : []
    const visualProblem = visualInputsProblemOf({ inputs, visualInputs })
    if (visualProblem !== '') return { error: visualProblem }
    plan = {
      done,
      answers,
      stages: plannedStages,
      ...(inputs.length === 0 ? {} : { inputs }),
      ...(hasVisualInputs ? { visualInputs } : {}),
      ...(contract === null ? {} : { contract }),
      ...(typeof body.plan.prose === 'string' && body.plan.prose.trim() !== ''
        ? { prose: body.plan.prose.trim().slice(0, 2000) }
        : {}),
      why: typeof body.plan.why === 'string' ? body.plan.why.trim().slice(0, 300) : '',
    }
  }
  return { plan }
}


export const resolveMembers = (body, roomType, { bootstrap = false } = {}) => {
  const requestedMembers = Array.isArray(body.members)
    ? body.members
    : roomType.defaultMembers ?? null
  let templateId = typeof body.templateId === 'string' && TEMPLATES[body.templateId]?.members.length > 0
    ? body.templateId
    : DEFAULT_TEMPLATE_ID
  let roster
  try {
    if (bootstrap) {
      const requestedLead = Array.isArray(body.members)
        ? body.members.find(member => member?.role === 'lead')
        : null
      roster = requestedLead === undefined || requestedLead === null
        ? membersFor(templateId).filter(member => member.role === 'lead')
        : rosterFromRoles([requestedLead])
    } else if (requestedMembers !== null && requestedMembers.length > 0) {
      templateId = 'custom'
      roster = rosterFromRoles(requestedMembers)
    } else {
      roster = membersFor(templateId)
    }
    validateRoster(roster, { requireWorker: roomType.requireWorker !== false && !bootstrap })
  } catch (error) {
    return { error: `成员组合不可用：${error?.message ?? error}` }
  }
  // 只读房型的工具调用必须经过审批桥，讨论阶段才能在实际工具面拒绝写入与执行。
  if (roomType.readOnly === true) roster = roster.map(member => ({ ...member, approval: 'ask' }))
  const mode = roomModeForType(roomType.id)
  roster = roster.map(member => ({ ...member, ...mode.memberRole(member) }))
  const { workers, verifiers } = roleMembers(roster)
  const worker = workers[0] ?? roster[0]
  const explicitLead = roster.find(member => member.role === 'lead')
  const lead = explicitLead ?? worker
  return { templateId, roster, workers, verifiers, worker, lead, align: explicitLead !== undefined, bootstrap }
}
