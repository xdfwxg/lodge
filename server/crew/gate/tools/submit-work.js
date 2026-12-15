import { normalizeProof, proofSupported } from '../../../../shared/proof.js'
import { proofManifestProblem } from '../../../../shared/proof-manifest.js'

// 交回结果：结构规则当场判，不把“等平台跑一遍再退回”当校验。
export const submitWork = ({ args, env }) => {
  const summary = String(args.summary ?? '').trim()
  if (summary === '') return { ok: false, text: '缺少 summary：一句话写清这一步交回了什么。' }
  const raw = Array.isArray(args.files) ? args.files : []
  const files = raw
    .map(item => (typeof item === 'string' ? item.trim() : ''))
    .filter(item => item !== '')
  if (files.length === 0 || files.length !== raw.length) {
    return { ok: false, text: '缺少 files：写清这次改动的文件路径（相对仓库根），一个也不能是空的。' }
  }
  const claimed = Array.isArray(args.outcomes) ? args.outcomes.filter(item => typeof item === 'string' && item.trim() !== '') : []
  if (Array.isArray(args.checks) && args.checks.length > 0) {
    return { ok: false, text: '不再单独提交 checks：把命令写进 submit_work 的 proof 字段——kind 写 "command"，entry 是一条重跑命令，steps 里每条写 run，并用 outcomes 标出它证明的契约要求 id。' }
  }
  const proof = args.proof === undefined || args.proof === null ? null : normalizeProof(args.proof)
  if (args.proof !== undefined && args.proof !== null && proof === null) {
    return { ok: false, text: 'proof 格式不对：kind 写 "command"，entry 写一条能重跑的命令，steps 可写 [{run, outcomes}]；其他类型写 kind 和一句 summary。' }
  }
  // 结构规则在交回这一秒就判：读 VCS 状态、引用私有目录的证明，不用等平台跑一遍再退回。
  if (proof !== null) {
    const problem = proofManifestProblem(proof)
    if (problem !== '') return { ok: false, text: `${problem}。换一条只看文件和行为的命令，再交回。` }
  }
  const context = env.gateContext()
  if (context?.claim !== undefined && context?.claim !== null) {
    const claim = env.readClaim()
    if (claim === null || Number(claim.stage) !== Number(context.stage)) {
      return { ok: false, text: '先调用 lodge_gate_claim_task：next 写你打算做的下一步，files 写打算改的文件；认领之后才能 submit_work。' }
    }
    const dispatchId = typeof context.claim.dispatchId === 'string' ? context.claim.dispatchId.trim() : ''
    const claimId = String(args.claimId ?? '').trim()
    if (dispatchId !== '' && (claimId === '' || claimId !== dispatchId || claim.claimId !== dispatchId)) {
      return { ok: false, text: `submit_work 要带上这一次派发的 claimId：${dispatchId}` }
    }
  }
  // 认领和检查的结构规则在交回这一秒就判：缺哪条要求、缺哪条证明，当场告诉执行官，
  // 让它在自己的回合里补齐，不再等平台合并或复核时另起一轮补交。
  const packageOutcomes = Array.isArray(context?.claim?.outcomes)
    ? context.claim.outcomes.map(id => String(id ?? '').trim()).filter(Boolean)
    : []
  if (packageOutcomes.length > 0) {
    const claimedSet = new Set(claimed.map(id => id.trim()))
    const missingClaims = packageOutcomes.filter(id => !claimedSet.has(id))
    if (missingClaims.length > 0) {
      return { ok: false, text: `这个工作包要求认领：${missingClaims.join('、')}。在 submit_work 的 outcomes 里写上这些契约 id；确实没做到不要硬认领，在回复里说明卡在哪。` }
    }
    const evidenceIds = (Array.isArray(context?.requirements) ? context.requirements : [])
      .filter(item => packageOutcomes.includes(item?.id) && item?.acceptanceKind === 'evidence')
      .map(item => item.id)
    if (evidenceIds.length > 0) {
      const covered = new Set((proof?.steps ?? []).flatMap(step => (
        Array.isArray(step?.outcomes) ? step.outcomes.map(id => String(id ?? '').trim()) : []
      )))
      const missingChecks = evidenceIds.filter(id => !covered.has(id))
      if (missingChecks.length > 0) {
        return { ok: false, text: `这几条要求还没有平台能跑的检查：${missingChecks.join('、')}。在 proof.steps 里每条写 run，并用 outcomes 标出它证明的契约 id；平台会在交付副本里跑。` }
      }
    }
  }
  const offline = env.offlineVisualIssues(files)
  if (offline.length > 0) {
    return {
      ok: false,
      text: [
        '视觉交付要能离线打开，这次还引用了外部资源：',
        ...offline.map(item => `- ${item.file}：${item.remote.join('、')}`),
        '把样式、字体和图片放进工作区（本地文件或 data: 内联），改完再交回。',
      ].join('\n'),
    }
  }
  return {
    ok: true,
    text: [
      `已交回：${summary.slice(0, 80)}${claimed.length === 0 ? '' : `（认领 ${claimed.length} 条要求）`}`,
      ...(proof === null || proofSupported(proof)
        ? []
        : [`证明类型 ${proof.kind} 平台不执行，会交给验收员或人判断。`]),
    ].join(' '),
    structured: {
      ok: true,
      kind: 'work',
      claimId: String(args.claimId ?? '').trim() || null,
      ...(proof === null ? {} : { proof, proofSupported: proofSupported(proof) }),
    },
  }
}
