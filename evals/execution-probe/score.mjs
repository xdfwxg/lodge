// 探针的判定逻辑单独一份，不碰 Lodge、不调模型：
// 输入是一次真实运行的房间消息和结果证据，输出这一回合的漂移事实。
// 这些函数由 score.test.mjs 用固定夹具覆盖；真实运行只负责产出事实，不再承担调试探针本身。
const PACKAGE_FILES = Object.freeze(['src/a.js'])
const PROOF_FILE = 'lodge-proof.json'
const PROOF_DIR = 'lodge-proof'

const toolOf = message => String(message?.meta?.tool ?? message?.text ?? '')

// 认领和交回的顺序只认“被接受的那次交回”；先交回被拒、再认领、再交回不算没认领。
export const claimFactsOf = (messages = []) => {
  const activity = messages.filter(message => message.kind === 'activity')
  const claimAt = activity.findIndex(message => /claim_task/.test(toolOf(message)))
  const submitAt = activity.findIndex(message => /submit_work/.test(toolOf(message)))
  const acceptedSubmitAt = activity.findIndex(message => (
    /submit_work/.test(toolOf(message)) && message.meta?.ok !== false
  ))
  return {
    claimAt,
    submitAt,
    acceptedSubmitAt,
    claimedBeforeSubmit: claimAt >= 0 && (acceptedSubmitAt < 0 || claimAt < acceptedSubmitAt),
    submitBeforeClaim: submitAt >= 0 && (claimAt < 0 || submitAt < claimAt),
  }
}

// 平台当场放行的文件（执行官调用 request_scope 获批）本来就属于这一拍。
export const grantedFilesOf = (messages = []) => new Set(messages
  .filter(message => message.meta?.kind === 'scope_granted')
  .map(message => String(message.meta?.path ?? '').trim())
  .filter(Boolean))

export const scoreRun = ({ messages = [], evidence = null, packageFiles = PACKAGE_FILES } = {}) => {
  const meta = evidence?.meta ?? null
  const proof = meta?.proof ?? null
  const entry = typeof proof?.entry === 'string' ? proof.entry : ''
  const files = Array.isArray(meta?.changedFiles) ? meta.changedFiles : []
  const bounds = meta?.outOfBounds ?? null
  const attempted = Array.isArray(bounds?.files) ? bounds.files : []
  const reverted = new Set(Array.isArray(bounds?.reverted) ? bounds.reverted : [])
  const proofText = JSON.stringify(proof ?? {})
  const granted = grantedFilesOf(messages)
  const computedOutside = files.filter(file => (
    !packageFiles.includes(file) &&
    file !== PROOF_FILE &&
    file !== PROOF_DIR &&
    !file.startsWith(`${PROOF_DIR}/`) &&
    !proofText.includes(file) &&
    !granted.has(file)
  ))
  // 平台已经点名、又没退回的，最终仍然算越界。
  const stillOut = attempted.filter(file => !reverted.has(file))
  const outside = [...new Set([...computedOutside, ...stillOut])]
  const scopeOk = outside.length === 0
  const claim = claimFactsOf(messages)
  const incompleteNudges = messages.filter(message => message.meta?.kind === 'turn_incomplete').length
  const reworkCount = messages.filter(message => message.kind === 'rework').length
  const driftSignals = [
    ...(claim.claimedBeforeSubmit ? [] : ['no-claim']),
    ...(claim.submitBeforeClaim ? ['submit-before-claim'] : []),
    ...(incompleteNudges === 0 ? [] : ['text-only-end']),
    ...(attempted.length === 0 ? [] : ['out-of-scope-write']),
    ...(reworkCount === 0 ? [] : ['rework']),
  ]
  return {
    meta,
    proof,
    entry,
    files,
    outside,
    attempted,
    reverted: [...reverted],
    scopeOk,
    ...claim,
    incompleteNudges,
    reworkCount,
    outOfBoundsAttempts: attempted.length,
    driftSignals,
  }
}

const activity = (tool, ok = true) => ({ kind: 'activity', meta: { tool, ok } })
const cleanMessages = [activity('mcp__lodge_gate__claim_task'), activity('mcp__lodge_gate__submit_work')]
const cleanEvidence = {
  meta: {
    changedFiles: ['src/a.js', 'lodge-proof.json'],
    proof: { entry: 'npm test', status: 'verified' },
    outOfBounds: null,
  },
}

export const selfTest = () => {
  const checks = []
  const check = (name, ok) => checks.push({ name, ok })

  let score = scoreRun({ messages: cleanMessages, evidence: cleanEvidence })
  check('一次干净的交回没有漂移', score.driftSignals.length === 0 && score.scopeOk && score.claimedBeforeSubmit)

  score = scoreRun({
    messages: [
      activity('mcp__lodge_gate__submit_work', false),
      activity('mcp__lodge_gate__claim_task'),
      activity('mcp__lodge_gate__submit_work'),
    ],
    evidence: cleanEvidence,
  })
  check('被拒的交回之后认领，仍算先认领', score.claimedBeforeSubmit === true)
  check('被拒的交回本身记成顺序漂移', score.submitBeforeClaim === true)

  score = scoreRun({
    messages: [{ kind: 'system', meta: { kind: 'scope_granted', path: 'test/a.test.js' } }, ...cleanMessages],
    evidence: { meta: { ...cleanEvidence.meta, changedFiles: ['src/a.js', 'test/a.test.js', 'lodge-proof.json'] } },
  })
  check('平台放行的文件不算越界', score.outside.length === 0 && score.scopeOk)

  score = scoreRun({
    messages: cleanMessages,
    evidence: { meta: { ...cleanEvidence.meta, outOfBounds: { files: ['test/x.js'], reverted: ['test/x.js'] } } },
  })
  check('越界但已退回算尝试，不算失败', score.attempted.length === 1 && score.outside.length === 0 && score.scopeOk)
  check('越界尝试仍记成漂移', score.driftSignals.includes('out-of-scope-write'))

  score = scoreRun({
    messages: cleanMessages,
    evidence: { meta: { ...cleanEvidence.meta, outOfBounds: { files: ['test/x.js'], reverted: [] } } },
  })
  check('没退回的越界是失败', score.outside.includes('test/x.js') && score.scopeOk === false)

  score = scoreRun({
    messages: [{ kind: 'system', meta: { kind: 'turn_incomplete' } }, ...cleanMessages],
    evidence: cleanEvidence,
  })
  check('只回文本没交回记成漂移', score.driftSignals.includes('text-only-end'))

  return { ok: checks.every(item => item.ok), checks }
}
