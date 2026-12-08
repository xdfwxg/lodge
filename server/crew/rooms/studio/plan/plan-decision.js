import { engineReady } from '../../../../../shared/engine-readiness.js'
import { executorsNeeded, pathsOf, writesPath } from '../../../../../shared/crew-proposal.js'
import { isProofPath } from '../../../../../shared/proof.js'
import { planVerifierCrew } from './verifier-crew.js'
import { controlHostsOf, engineFitReason, engineFitsRoom } from '../../../../../shared/engine-fit.js'
import { normalizeSites } from '../../../../../shared/egress-scope.js'
import { roomPolicyOf } from '../../../../../shared/room-policy.js'
import { unsupportedGapsOf } from '../../../../../shared/round-boundary.js'
import { COMMAND_BY, commandRefusal } from '../../../../../shared/studio-commands.js'
import { visionGapOf, visionRequirementOf } from '../../../vision.js'

// 方案落地先在这里判断：能不能收、要不要等引擎登记、哪些成员和验收员可以开。
// 建成员、写轮次、开阶段由 runtime 执行。
const goalFileOf = value => String(value).trim().replace(/^\.\//, '').replace(/[.,。；;]+$/u, '')
export const goalPathsOf = goal => pathsOf(goal)

const canonicalEngineOf = (name, instances) => {
  const text = String(name ?? '').trim()
  const byId = new Map(instances.map(item => [item.id, item]))
  if (text === '' || byId.has(text)) return text
  const hits = instances.filter(item => {
    const id = String(item?.id ?? '')
    return id !== '' && (text.startsWith(`${id}-`) || text.startsWith(`${id}_`) || id.startsWith(`${text}-`))
  })
  return hits.length === 1 ? hits[0].id : text
}

// 先把规划师写的引擎名归一化；需要登记的引擎交给 runtime 去 ensure，再来做最终判断。
export const preparePlan = ({ proposal, instances = [] }) => {
  const next = structuredClone(proposal)
  for (const member of next.crew.executors) {
    member.engine = canonicalEngineOf(member.engine, instances)
  }
  const byId = new Map(instances.map(item => [item.id, item]))
  const pending = [...new Set(next.crew.executors
    .map(member => byId.get(member.engine))
    .filter(instance => instance?.state === 'unsupported' || instance?.state === 'unknown')
    .map(instance => instance.id))]
  return { proposal: next, pending }
}

export const decidePlan = ({
  room,
  proposal,
  instances = [],
  boundary,
  missingInputs = [],
  workspaceCapabilities = null,
  visionRequirement = null,
} = {}) => {
  const byId = new Map(instances.map(item => [item.id, item]))
  const requirement = visionRequirement ?? visionRequirementOf({
    goal: room?.goal ?? '',
    plan: proposal.plan,
    contract: proposal.contract,
  })
  const blockedBy = unsupportedGapsOf(boundary)
  if (blockedBy.length > 0) return { ok: false, action: 'stop-gaps', gaps: blockedBy }
  if (boundary?.checked !== true) return { ok: false, action: 'stop-unchecked' }

  if (missingInputs.length > 0) {
    const goalNamed = missingInputs.filter(path => goalPathsOf(room.goal).includes(path))
    return {
      ok: false,
      text: goalNamed.length > 0
        // 目标点名、仓库里还没有的文件不能当输入：它要么是这一步的产出，要么目标写错了。
        ? `目标里点名的这些文件在仓库里还不存在，不能当输入：${goalNamed.join('、')}。如果它们是这一步要产出的，放进工作包；只读输入必须是仓库里已有的文件。`
        : `plan.inputs 里这些文件在仓库里找不到：${missingInputs.join('、')}；输入必须已经存在，路径按仓库根写。`,
      plain: `方案把 ${missingInputs.join('、')} 当成只读文件，但仓库里没有这几个文件。`,
      fix: 'planner',
    }
  }
  const declaredInputs = Array.isArray(proposal.plan.inputs) ? proposal.plan.inputs : []
  const named = goalPathsOf(room.goal).filter(path => (
    !isProofPath(path) && !declaredInputs.some(input => path === input || path.startsWith(`${input}/`))
  ))
  const planned = new Set(proposal.plan.stages.flatMap(stage => (
    Array.isArray(stage.packages) ? stage.packages : []
  ).flatMap(pkg => (Array.isArray(pkg.files) ? pkg.files : []).map(goalFileOf))))
  const missingFiles = named.filter(path => !writesPath(planned, path))
  if (missingFiles.length > 0) {
    return {
      ok: false,
      text: `目标里点名的这些文件既不在工作包里，也没写进 plan.inputs：${missingFiles.join('、')}。要写的放进工作包（包就是写边界），只读的写进 inputs；系统不猜。`,
      plain: `方案没说清这几个文件是这一步要产出的，还是只读的：${missingFiles.join('、')}。`,
      fix: 'planner',
    }
  }

  const ready = instances.filter(item => item?.available !== false && engineReady(item, { requireActing: true }))
  const workable = member => {
    const instance = byId.get(member.engine)
    return instance !== undefined && ready.includes(instance)
  }
  const policy = roomPolicyOf(room)
  const swaps = []
  const fits = instance => engineFitsRoom(instance, policy, { role: 'worker' })
  for (const member of proposal.crew.executors) {
    if (!workable(member)) {
      return {
        ok: false,
        text: `${byId.get(member.engine) === undefined ? `找不到引擎 ${member.engine}` : `${byId.get(member.engine).name ?? member.engine} 这一版还不能在工作室干活`}；这台机器上能用的是 ${instances.filter(item => item?.available !== false).map(item => item.id).join('、')}。engine 只填引擎名`,
        plain: `方案选的成员在这台机器上开不了；现在能用的有：${instances.filter(item => item?.available !== false).map(item => item.id).join('、')}。`,
        fix: 'machine',
      }
    }
    const chosen = byId.get(member.engine)
    if (fits(chosen)) continue
    const replacement = ready.find(fits)
    if (replacement === undefined) {
      return {
        ok: false,
        text: `${engineFitReason(chosen, policy, { role: 'worker' })}；这台机器上没有能在这一档开工的引擎。把房间等级改成标准，或换一台不需要自己控制面的引擎。`,
        plain: '这台机器的保护档位开不了方案里的成员；把房间改成标准档，或换一台能用的机器。',
        fix: 'machine',
      }
    }
    swaps.push({ from: chosen.name ?? chosen.id, to: replacement.name ?? replacement.id, reason: engineFitReason(chosen, policy, { role: 'worker' }) })
    member.engine = replacement.id
  }

  const idleNames = instances
    .filter(item => item?.available === true && !ready.includes(item))
    .map(item => item.name ?? item.id)
  const idleText = idleNames.length === 0 ? '' : `${idleNames.join('、')} 已装好，但现在还不能在工作室干活。`
  const needed = executorsNeeded(proposal.plan.stages)
  const merge = workspaceCapabilities?.merge === true
  if (merge !== true && proposal.crew.executors.length > 1) {
    return {
      ok: false,
      text: '这个工作文件夹是普通目录：一步只能有一位执行官；把工作包并成一位能做的一步',
      plain: '这个工作文件夹不能合并改动：一步只能有一位成员来做。',
      fix: 'planner',
    }
  }
  if (proposal.crew.executors.length !== needed) {
    return {
      ok: false,
      text: needed === 1
        ? '这一版只有一块独立工作包，只留一位执行官。'
        : `方案里有 ${needed} 块互不重叠的工作包，需要 ${needed} 位执行官。`,
      plain: needed === 1
        ? '这一版只有一块独立的工作，一位成员就够。'
        : `方案里有 ${needed} 块互不重叠的工作，需要 ${needed} 位成员一起做。`,
      fix: 'planner',
    }
  }
  if (needed > 1 && merge !== true) {
    return {
      ok: false,
      text: '这个工作文件夹不能合并改动；把工作包并成一位执行官能做的一步。',
      plain: '这个工作文件夹不能合并改动：一步只能有一位成员来做。',
      fix: 'planner',
    }
  }

  const verifierPlan = planVerifierCrew({
    stages: proposal.plan.stages,
    executors: proposal.crew.executors,
    instances,
    prefer: room.verifierPreference ?? null,
    requiresVision: requirement.verifierEvidence === true,
  })
  // 机器缺的不是规划师能改的东西：别把“装一个能看图的模型”退给它，直接停下来告诉人。
  if (verifierPlan.visionState !== undefined && verifierPlan.visionState !== 'available') {
    return { ok: false, action: 'stop-vision', visionState: verifierPlan.visionState }
  }
  if (verifierPlan.error !== undefined) {
    return { ok: false, text: verifierPlan.error, plain: '验收员没能按这台机器组起来。', fix: 'planner' }
  }
  const verifierCrew = verifierPlan.verifiers
  const engineSites = normalizeSites([
    ...proposal.crew.executors.flatMap(member => controlHostsOf(byId.get(member.engine))),
    ...verifierCrew.flatMap(item => controlHostsOf(byId.get(item.engine))),
  ])
  const notices = []
  // 输入图是执行官的事：看不见或没确认就停，不让他先开工再猜。
  if (requirement.workerInput) {
    const blindExecutors = proposal.crew.executors
      .filter(member => byId.get(member.engine)?.capabilities?.images !== true)
      .map(member => member.name || byId.get(member.engine)?.name || member.engine)
    if (blindExecutors.length > 0) {
      const workerPool = ready.filter(fits)
      const sighted = workerPool.filter(item => item?.capabilities?.images === true)
      if (sighted.length > 0) {
        return {
          ok: false,
          text: `这一步的输入里有图，执行官 ${blindExecutors.join('、')} 看不到图；换一个能看图的执行官（可用：${sighted.map(item => item.name ?? item.id).join('、')}），或去掉视觉输入。`,
          plain: '这一步的输入里有图，但选中的执行官看不到图。',
          fix: 'planner',
        }
      }
      return {
        ok: false,
        action: 'stop-worker-vision',
        visionState: visionGapOf(workerPool),
      }
    }
  }
  const wantedVerifier = room.verifierPreference ?? null
  if (wantedVerifier !== null && !verifierCrew.some(item => item.engine === wantedVerifier.engine)) {
    notices.push(`点名要用的验收员（${wantedVerifier.engine}）在这台机器上用不了；这一轮按规则挑了别的。`)
  }
  if (verifierCrew.length < verifierPlan.slots) {
    notices.push(`这一步是高风险，但只有 ${verifierCrew.length} 位可用的独立验收员；这一轮按现有成员验收。${idleText}`)
  }
  if (verifierPlan.selfReview) {
    notices.push(`验收员和执行官用的是同一个程序；这一轮照实记成同源复核，不算独立复核。${idleText}`)
  }
  return {
    ok: true,
    action: 'apply',
    proposal,
    needed,
    swaps,
    notices,
    verifiers: verifierCrew,
    highRisk: verifierPlan.slots > 1,
    engineSites,
  }
}
