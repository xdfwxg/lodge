// 判定契约：模型给语义，首行锚点决定结论，JSON 明细承载理由与发现项。
// 字段对齐 LoopForge 的 GateResult（MIT）：decision/reason/actionRequired/findings + 长度上限。
// 服务端与 UI 只读这份结构，不再各自解析自然语言。
import { clauseIdOf } from './contract.js'

export const JUDGMENT_VERSION = 1

export const LIMITS = Object.freeze({
  reason: 2000,
  actionRequired: 1000,
  findings: 10,
  title: 200,
  evidence: 2000,
  check: 300,
  outsideDiff: 500,
  protectedFiles: 20,
  coverage: 12,
  coverageItem: 300,
  coverageEvidence: 500,
  judgments: 6,
  gaps: 6,
  gapWhy: 500,
  conflicts: 4,
  conflictClauses: 3,
  conflictWhy: 500,
  falsify: 3,
  falsifyCommand: 500,
  falsifyNote: 300,
})

const SEVERITIES = new Set(['blocker', 'major', 'minor'])
const VERDICT_DECISIONS = new Set(['pass', 'reject'])
const PLANNER_DECISIONS = new Set(['rework', 'human'])
const REJECT_TARGETS = new Set(['planner', 'worker', 'human'])

const rejectToFor = (type, decision) => {
  if (type === 'planner') return decision === 'human' ? 'human' : 'worker'
  return decision === 'pass' ? null : 'planner'
}

const normalizePath = value => String(value ?? '').trim().replaceAll('\\', '/').replace(/^\.\//, '')

// PASS 的覆盖表：每条目标要求对应一条验收员实际看过的证据。
const normalizeCoverage = value => {
  if (!Array.isArray(value)) return []
  const rows = []
  for (const item of value) {
    if (item === null || typeof item !== 'object') continue
    const clauseId = clauseIdOf(item.clauseId)
    const requirement = clip(item.item, LIMITS.coverageItem)
    const evidence = clip(item.evidence, LIMITS.coverageEvidence)
    if (requirement === '' || evidence === '') continue
    rows.push({ ...(clauseId === '' ? {} : { clauseId }), item: requirement, evidence })
    if (rows.length >= LIMITS.coverage) break
  }
  return rows
}

// 验收员的两件事，结构化成两份表：
// judgments：契约里“只能人判断”的要求，逐条 pass/fail + 证据；
// coverageGaps：契约检查覆盖不到的要求——不是“实现不对”，而是“这条要求没有被检查盯住”。
const JUDGMENT_DECISION = Object.freeze({
  pass: 'pass',
  通过: 'pass',
  是: 'pass',
  true: 'pass',
  fail: 'fail',
  不通过: 'fail',
  没通过: 'fail',
  否: 'fail',
  false: 'fail',
  // 证据不足以判断：合法的出口，交给规划师补验收方式，不逼模型猜。
  uncertain: 'uncertain',
  不确定: 'uncertain',
  拿不准: 'uncertain',
})

// 判定引用的证据只认三类真实 id：改动文件、平台检查、预览。
// 自由文字可以写很多，但“我核对过”对不上任何一份能查的事实；引用是判定能落地的那一半。
const EVIDENCE_REF = /^(file|check|preview):(.+)$/
const normalizeEvidenceRefs = value => {
  if (!Array.isArray(value)) return []
  const refs = []
  for (const item of value) {
    const text = clip(typeof item === 'string' ? item : item?.ref ?? item?.id, 240)
    if (!EVIDENCE_REF.test(text) || refs.includes(text)) continue
    refs.push(text)
    if (refs.length >= 6) break
  }
  return refs
}

const normalizeJudgments = value => {
  if (!Array.isArray(value)) return []
  const rows = []
  for (const item of value) {
    if (item === null || typeof item !== 'object') continue
    // 契约 id 和阶段/检查用的是同一套归一化：`C1`、`[c1]`、`c-1` 都认成同一条。
    const clauseId = clauseIdOf(item.clauseId)
    // 模型常写中文判定；只认 pass/fail 会让整条被丢掉，规则就变成“永远没逐条判断”。
    const decision = JUDGMENT_DECISION[String(item.decision ?? '').trim().toLowerCase()] ?? ''
    const evidence = clip(item.evidence, LIMITS.coverageEvidence)
    if (clauseId === '' || decision === '' || evidence === '') continue
    const evidenceRefs = normalizeEvidenceRefs(item.evidenceRefs)
    rows.push({ clauseId, decision, evidence, ...(evidenceRefs.length === 0 ? {} : { evidenceRefs }) })
    if (rows.length >= LIMITS.judgments) break
  }
  return rows
}

const normalizeCoverageGaps = value => {
  if (!Array.isArray(value)) return []
  const rows = []
  for (const item of value) {
    if (item === null || typeof item !== 'object') continue
    const clauseId = clauseIdOf(item.clauseId)
    const why = clip(item.why, LIMITS.gapWhy)
    if (clauseId === '' || why === '') continue
    rows.push({ clauseId, why })
    if (rows.length >= LIMITS.gaps) break
  }
  return rows
}

// 契约自身矛盾：两条要求/例子互斥，交付不可能同时满足。
// 这不是交付事实——执行官再改也满足不了两条互斥的要求，平台交给规划师改契约。
// 至少要有两条不同的契约 id，才算一次“矛盾”；单条要求写不通是 coverageGaps。
const normalizeContractConflicts = value => {
  if (!Array.isArray(value)) return []
  const rows = []
  for (const item of value) {
    if (item === null || typeof item !== 'object') continue
    const clauseIds = [...new Set((Array.isArray(item.clauseIds) ? item.clauseIds : [])
      .map(clauseIdOf)
      .filter(id => id !== ''))]
    const why = clip(item.why, LIMITS.conflictWhy)
    if (clauseIds.length < 2 || why === '') continue
    rows.push({ clauseIds: clauseIds.slice(0, LIMITS.conflictClauses), why })
    if (rows.length >= LIMITS.conflicts) break
  }
  return rows
}

// 验收员的反例尝试：每条是一次可以在复核副本里跑的检查；跑红就是找到反例。
// 超长的命令不截断：截断后就是另一条命令，平台跑它得到的结论不成立。宁可当没写，交回时由
// 平台说清“超过上限、没有跑”，验收员换成一条短的或调交付里的脚本。
const normalizeFalsify = value => {
  if (!Array.isArray(value)) return []
  const rows = []
  for (const item of value) {
    if (item === null || typeof item !== 'object') continue
    const command = String(item.command ?? '').trim()
    if (command === '') continue
    rows.push({
      ...(clip(item.clause, 40) === '' ? {} : { clause: clip(item.clause, 40) }),
      ...(command.length > LIMITS.falsifyCommand ? { tooLong: true } : { command }),
      ...(clip(item.note, LIMITS.falsifyNote) === '' ? {} : { note: clip(item.note, LIMITS.falsifyNote) }),
    })
    if (rows.length >= LIMITS.falsify) break
  }
  return rows
}

const normalizeProtectedFiles = value => (
  [...new Set((Array.isArray(value) ? value : [])
    .filter(item => typeof item === 'string' && item.trim() !== '')
    .map(item => normalizePath(clip(item, 200)))
    .filter(item => item !== ''))].slice(0, LIMITS.protectedFiles)
)

const clip = (value, max) => {
  const text = String(value ?? '').trim()
  return text.length > max ? text.slice(0, max) : text
}

const firstLine = text => {
  const line = String(text ?? '').split('\n').map(item => item.trim()).find(item => item !== '') ?? ''
  return line.replace(/^[*#>\s]+/, '').replace(/^(结论|判定|验收结论|verdict)\s*[:：]?\s*/i, '')
}

const VERDICT_REJECT = /(REJECT|不通过|未通过|无法通过|不能通过|没有通过|退回|打回|拒绝|失败)/i
// 判定词后面必须断开，否则“通过率 98%”会被当成判定。
const PASS_END = String.raw`(?=$|[\s，,。.；;：:、*\-!！?？])`
const VERDICT_PASS = new RegExp(String.raw`(?:PASS|通过|接受|同意)${PASS_END}`, 'i')
// 首行以“通过”开头就是通过；“通过，没有失败”里的“失败”不是判定。
const LEADING_PASS = new RegExp(String.raw`^(?:PASS|通过|接受|同意)${PASS_END}`, 'i')
const PLANNER_REWORK = /(返工|REWORK)/i
const PLANNER_HUMAN = /(交给人|转人工|handoff|human)/i

// 首行是不是一个明确的判定锚点；没有锚点就说明模型在解释而不是下结论。
export const judgmentAnchorOf = (type, text) => {
  const head = firstLine(text)
  if (head === '') return null
  if (type === 'planner') {
    if (PLANNER_REWORK.test(head)) return 'rework'
    if (PLANNER_HUMAN.test(head)) return 'human'
    return null
  }
  if (LEADING_PASS.test(head)) return 'pass'
  if (VERDICT_REJECT.test(head)) return 'reject'
  if (VERDICT_PASS.test(head)) return 'pass'
  return null
}

// 判定不清按退回，与旧 parseVerdict 的语义保持一致。
const verdictDecision = text => {
  const head = firstLine(text)
  if (LEADING_PASS.test(head)) return 'pass'
  if (VERDICT_REJECT.test(head)) return 'reject'
  if (VERDICT_PASS.test(head)) return 'pass'
  return 'reject'
}

const plannerDecision = text => (
  PLANNER_REWORK.test(firstLine(text)) ? 'rework' : 'human'
)

export const extractJudgmentJson = text => {
  // 代码块可能另起一行，也可能和第一行连在一起；两种都认。
  const blocks = String(text ?? '').matchAll(/```(?:json)?[ \t]*(?:\r?\n)?([\s\S]*?)```/gi)
  for (const block of blocks) {
    const raw = block[1].trim()
    if (!raw.startsWith('{')) continue
    try {
      const value = JSON.parse(raw)
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value
    } catch {
      // 模型偶尔先给一个示例块；继续找下一个。
    }
  }
  return null
}

const stripJudgmentJson = text => String(text ?? '')
  .replace(/```(?:json)?[ \t]*(?:\r?\n)?[\s\S]*?```/gi, '')
  .trim()

const stripAnchor = text => String(text ?? '')
  .replace(/^[\s*#>]*(?:(?:结论|判定|验收结论|verdict)\s*[:：]?\s*)?(?:(?:PASS|REJECT|REWORK)\b|不通过|通过(?=[\s*：:\-]|$)|返工|交给人)[\s*]*[：:\-]?\s*/i, '')
  .trim()

const DECISION_OPTION_ACTIONS = new Set(['accept', 'rework'])

const normalizeDecisionOptions = value => {
  if (!Array.isArray(value)) return []
  const options = []
  const usedIds = new Set()
  for (const [index, item] of value.slice(0, 3).entries()) {
    if (item === null || typeof item !== 'object') continue
    const title = clip(item.title, 120)
    const action = String(item.action ?? '').trim().toLowerCase()
    if (title === '' || !DECISION_OPTION_ACTIONS.has(action)) continue
    const detail = clip(item.detail, 300)
    // 选项 id 是界面的 key 和选中值，重复会让两张卡互相覆盖。
    const baseId = clip(item.id, 40) || String.fromCharCode(65 + index)
    let id = baseId
    for (let suffix = 2; usedIds.has(id); suffix += 1) id = `${baseId}-${suffix}`
    usedIds.add(id)
    options.push({
      id,
      title,
      detail,
      action,
      text: detail === '' ? title : `${title}：${detail}`,
    })
  }
  return options
}

const normalizeFindings = value => {
  if (!Array.isArray(value)) return []
  const findings = []
  for (const item of value) {
    if (typeof item === 'string') {
      const title = clip(item, LIMITS.title)
      if (title !== '') findings.push({ title, severity: 'minor', evidence: '' })
      continue
    }
    if (item === null || typeof item !== 'object') continue
    const title = clip(item.title, LIMITS.title)
    if (title === '') continue
    const raw = typeof item.severity === 'string' ? item.severity.trim().toLowerCase() : ''
    const check = clip(item.check, LIMITS.check)
    findings.push({
      title,
      severity: SEVERITIES.has(raw) ? raw : 'minor',
      evidence: clip(item.evidence, LIMITS.evidence),
      ...(check !== '' ? { check } : {}),
    })
    if (findings.length >= LIMITS.findings) break
  }
  return findings
}

export const normalizeJudgment = ({ type, text, stage = null, evidenceId = null, actorId = null, at = Date.now() }) => {
  const decision = type === 'planner' ? plannerDecision(text) : verdictDecision(text)
  const json = extractJudgmentJson(text)
  const reason = clip(json?.reason ?? stripAnchor(stripJudgmentJson(text)), LIMITS.reason)
  const actionRequired = clip(json?.actionRequired, LIMITS.actionRequired)
  return {
    version: JUDGMENT_VERSION,
    type,
    decision,
    reason,
    findings: type === 'verdict' ? normalizeFindings(json?.findings) : [],
    outsideDiff: type === 'verdict' ? clip(json?.outsideDiff, LIMITS.outsideDiff) : '',
    coverage: type === 'verdict' ? normalizeCoverage(json?.coverage) : [],
    judgments: type === 'verdict' ? normalizeJudgments(json?.judgments) : [],
    coverageGaps: type === 'verdict' ? normalizeCoverageGaps(json?.coverageGaps) : [],
    contractConflicts: type === 'verdict' ? normalizeContractConflicts(json?.contractConflicts) : [],
    falsify: type === 'verdict' ? normalizeFalsify(json?.falsify) : [],
    protectedFiles: type === 'verdict' ? normalizeProtectedFiles(json?.protectedFiles) : [],
    actionRequired: actionRequired !== '' ? actionRequired : (decision === 'human' ? reason : ''),
    options: type === 'planner' ? normalizeDecisionOptions(json?.options) : [],
    stage: Number.isInteger(stage) ? stage : null,
    evidenceId: typeof evidenceId === 'string' && evidenceId !== '' ? evidenceId : null,
    actorId: typeof actorId === 'string' && actorId !== '' ? actorId : null,
    rejectTo: rejectToFor(type, decision),
    at: typeof at === 'number' ? at : Date.now(),
    source: json === null ? 'text' : 'json',
  }
}

const GATE_VERDICT = new Map([
  ['pass', 'pass'],
  ['通过', 'pass'],
  ['接受', 'pass'],
  ['同意', 'pass'],
  ['reject', 'reject'],
  ['fail', 'reject'],
  ['不通过', 'reject'],
  ['未通过', 'reject'],
  ['退回', 'reject'],
  ['拒绝', 'reject'],
  ['失败', 'reject'],
])

const GATE_PLANNER = new Map([
  ['rework', 'rework'],
  ['返工', 'rework'],
  ['重做', 'rework'],
  ['human', 'human'],
  ['handoff', 'human'],
  ['交给人', 'human'],
  ['人工', 'human'],
  ['转人工', 'human'],
])

// MCP gate 直接给结构化字段，不再经过首行文本；字段仍汇入同一份契约。
// 提交一份验收判定之前的入口校验：判定工具（MCP）和业务落库共用这一份。
// 返回一句能直接给模型看的原因，或者 null 表示这条判定合法。
// 两边各写一套的时候，工具收下的判定会被业务静默丢掉，真房里只会表现为“验收没反应”。
// 提交里的 decision 写法 → PASS / REJECT。工具和业务读同一张表，
// 否则会出现“工具收下了 接受，业务却把它当成没写判定”。
export const verdictDecisionOf = value => {
  const decision = GATE_VERDICT.get(String(value ?? '').trim().toLowerCase())
  if (decision === 'pass') return 'PASS'
  if (decision === 'reject') return 'REJECT'
  return null
}

// PASS 必须写一条 diff 之外的风险：“没有”也要写「无」。工具入口和文本兜底共用这一条。
export const passNeedsOutsideDiff = ({ decision, outsideDiff }) => (
  String(decision ?? '').trim().toLowerCase() === 'pass' && String(outsideDiff ?? '').trim() === ''
)

export const verdictInputError = input => {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return '判定要是一个对象。'
  const decision = GATE_VERDICT.get(String(input.decision ?? '').trim().toLowerCase())
  if (decision === undefined) return 'decision 只能是 通过 / 不通过。'
  const reason = clip(input.reason ?? input.message ?? input.note, LIMITS.reason)
  if (reason === '') return '缺少 reason：请用一句话说明判定依据。'
  const outsideDiff = clip(input.outsideDiff, LIMITS.outsideDiff)
  if (passNeedsOutsideDiff({ decision, outsideDiff })) return '通过要写一条 diff 之外的风险；没有就写「无」。'
  if (decision === 'pass') {
    const raw = Array.isArray(input.coverage) ? input.coverage : []
    const invalid = raw.find(item => !(
      item !== null &&
      typeof item === 'object' &&
      typeof item.item === 'string' &&
      item.item.trim() !== '' &&
      typeof item.evidence === 'string' &&
      item.evidence.trim() !== ''
    ))
    // 空覆盖表本身不拒：这一步可能没有需要验收员核对的要求（例如只剩人判视觉）。
    // 有要求没覆盖由 gate-context 的 needsYou 和复核覆盖检查负责，不在这里一刀切。
    if (invalid !== undefined) {
      return 'coverage 每一条都要写清要求原文（item）和你实际读过的文件、跑过的检查或看到的结果（evidence）。'
    }
  }
  const findings = Array.isArray(input.findings) ? input.findings.slice(0, 10) : []
  // 和 normalizeFindings 一样要求 title：没标题的那条落库时会被丢掉，不能拿它当退回的落点。
  const blocking = findings.filter(item => (
    item !== null &&
    typeof item === 'object' &&
    clip(item.title, LIMITS.title) !== '' &&
    (item.severity === 'blocker' || item.severity === 'major') &&
    typeof item.check === 'string' &&
    item.check.trim() !== ''
  ))
  // 退回要落到一处会失败、而且能落库的地方：带 check 的 blocker/major、
  // 判 fail 且带 clauseId + evidence 的条款，或者带 clauseId + why 的覆盖缺口。
  // 只说“我看不对”、或者写一条落库时会被归一化丢掉的空行，都不是一次有效退回。
  const judgments = Array.isArray(input.judgments) ? input.judgments : []
  const gaps = Array.isArray(input.coverageGaps) ? input.coverageGaps : []
  const conflicts = normalizeContractConflicts(input.contractConflicts)
  const judgedFail = judgments.some(item => (
    JUDGMENT_DECISION[String(item?.decision ?? '').trim().toLowerCase()] === 'fail' &&
    clauseIdOf(item?.clauseId) !== '' &&
    clip(item?.evidence, LIMITS.coverageEvidence) !== ''
  ))
  const gapReject = gaps.some(item => clauseIdOf(item?.clauseId) !== '' && clip(item?.why, LIMITS.gapWhy) !== '')
  const scopedReject = blocking.length > 0 || judgedFail || gapReject || conflicts.length > 0
  if (decision === 'reject' && !scopedReject) {
    return '不通过要落到一处会失败的地方：带 check 的 blocker/major（写清哪条检查会红）、判 fail 的条款、覆盖缺口，或契约自身矛盾（contractConflicts）。只有 minor 的问题请判通过。'
  }
  if (decision === 'pass' && blocking.length > 0) {
    return '判通过不能同时带 blocker/major；要么改成不通过，要么先把问题降级并写清理由。'
  }
  if (decision === 'pass' && gaps.length > 0) {
    return '有覆盖缺口就不能判通过：缺口本身就是没被检查盯住的地方。'
  }
  if (decision === 'pass' && conflicts.length > 0) {
    return '契约要求互相矛盾时不能判通过：写进 contractConflicts 并判不通过，由规划师改契约。'
  }
  const protectedFiles = Array.isArray(input.protectedFiles) ? input.protectedFiles : []
  if (protectedFiles.length > 20) return '受保护文件超过 20 个，无法逐条确认；先缩小改动范围。'
  return null
}

export const judgmentFromGate = ({
  type,
  input,
  stage = null,
  evidenceId = null,
  actorId = null,
  at = Date.now(),
}) => {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return null
  // 判定走同一道入口校验：工具收下的，业务也要收下；工具没收的，业务也不会被喂进来。
  if (type === 'verdict' && verdictInputError(input) !== null) return null
  const table = type === 'planner' ? GATE_PLANNER : GATE_VERDICT
  const decision = table.get(String(input.decision ?? '').trim().toLowerCase())
  if (decision === undefined) return null
  const reason = clip(input.reason ?? input.message ?? input.note, LIMITS.reason)
  if (reason === '') return null
  const outsideDiff = type === 'verdict' ? clip(input.outsideDiff, LIMITS.outsideDiff) : ''
  const coverage = type === 'verdict' ? normalizeCoverage(input.coverage) : []
  const judgments = type === 'verdict' ? normalizeJudgments(input.judgments) : []
  const coverageGaps = type === 'verdict' ? normalizeCoverageGaps(input.coverageGaps) : []
  const contractConflicts = type === 'verdict' ? normalizeContractConflicts(input.contractConflicts) : []
  // 空覆盖表本身不拒：有要求没覆盖由 gate-context 的 needsYou 和复核覆盖检查负责。
  // 有覆盖缺口就不能判通过：缺口本身就是“没被检查盯住”。
  if (type === 'verdict' && decision === 'pass' && coverageGaps.length > 0) return null
  if (type === 'verdict' && decision === 'pass' && contractConflicts.length > 0) return null
  // 退回必须挂到一条会失败的检查：没有 check 的 blocker/major 只是意见，降为 minor。
  // 一条带 check 的阻塞项都没有，就不是一次有效的退回。
  const findings = type === 'verdict' ? normalizeFindings(input.findings).map(item => (
    (item.severity === 'blocker' || item.severity === 'major') && typeof item.check !== 'string'
      ? { ...item, severity: 'minor' }
      : item
  )) : []
  const scopedReject = findings.some(item => (
    (item.severity === 'blocker' || item.severity === 'major') && typeof item.check === 'string'
  )) || judgments.some(item => item.decision === 'fail') || coverageGaps.length > 0 || contractConflicts.length > 0
  if (type === 'verdict' && decision === 'reject' && !scopedReject) return null
  const actionRequired = clip(input.actionRequired, LIMITS.actionRequired)
  return validateJudgment({
    version: JUDGMENT_VERSION,
    type,
    decision,
    reason,
    findings,
    outsideDiff,
    coverage,
    judgments,
    coverageGaps,
    contractConflicts,
    falsify: type === 'verdict' ? normalizeFalsify(input.falsify) : [],
    protectedFiles: type === 'verdict' ? normalizeProtectedFiles(input.protectedFiles) : [],
    actionRequired: actionRequired !== '' ? actionRequired : (decision === 'human' ? reason : ''),
    options: type === 'planner' ? normalizeDecisionOptions(input.options) : [],
    // rejectTo 是业务路由，模型不能把失败退回给别的角色。
    rejectTo: rejectToFor(type, decision),
    stage,
    evidenceId,
    actorId,
    at,
    source: 'gate',
  })
}

export const validateJudgment = value => {
  if (value === null || typeof value !== 'object') return null
  if (value.version !== JUDGMENT_VERSION) return null
  const type = value.type === 'planner' ? 'planner' : value.type === 'verdict' ? 'verdict' : null
  if (type === null) return null
  const decision = String(value.decision ?? '').trim().toLowerCase()
  const allowed = type === 'planner' ? PLANNER_DECISIONS : VERDICT_DECISIONS
  if (!allowed.has(decision)) return null
  return {
    version: JUDGMENT_VERSION,
    type,
    decision,
    reason: clip(value.reason, LIMITS.reason),
    findings: type === 'verdict' ? normalizeFindings(value.findings) : [],
    outsideDiff: type === 'verdict' ? clip(value.outsideDiff, LIMITS.outsideDiff) : '',
    coverage: type === 'verdict' ? normalizeCoverage(value.coverage) : [],
    judgments: type === 'verdict' ? normalizeJudgments(value.judgments) : [],
    coverageGaps: type === 'verdict' ? normalizeCoverageGaps(value.coverageGaps) : [],
    contractConflicts: type === 'verdict' ? normalizeContractConflicts(value.contractConflicts) : [],
    falsify: type === 'verdict' ? normalizeFalsify(value.falsify) : [],
    protectedFiles: type === 'verdict' ? normalizeProtectedFiles(value.protectedFiles) : [],
    actionRequired: clip(value.actionRequired, LIMITS.actionRequired),
    options: type === 'planner' ? normalizeDecisionOptions(value.options) : [],
    stage: Number.isInteger(value.stage) ? value.stage : null,
    evidenceId: typeof value.evidenceId === 'string' && value.evidenceId !== '' ? value.evidenceId : null,
    actorId: typeof value.actorId === 'string' && value.actorId !== '' ? value.actorId : null,
    rejectTo: REJECT_TARGETS.has(value.rejectTo) ? value.rejectTo : rejectToFor(type, decision),
    at: typeof value.at === 'number' ? value.at : 0,
    source: ['json', 'text', 'gate', 'missing', 'policy'].includes(value.source) ? value.source : 'text',
  }
}

export const judgmentOf = message => validateJudgment(message?.meta?.judgment)

// 判定契约是结论的来源；meta.pass 只是写入时留下的派生镜像，仍供旧的读取点使用。
export const verdictPassed = message => {
  const judgment = judgmentOf(message)
  return judgment === null ? message?.meta?.pass === true : judgment.decision === 'pass'
}

export const plannerDecisionOf = room => validateJudgment(room?.lastPlannerDecision?.judgment)

// 统一的人工门视图：验收的 reject 就是 GateResult 里的 fail。
export const gateResultOf = judgment => {
  const valid = validateJudgment(judgment)
  if (valid === null) return null
  return {
    decision: valid.type === 'verdict'
      ? (valid.decision === 'pass' ? 'pass' : 'fail')
      : valid.decision,
    reason: valid.reason,
    actionRequired: valid.actionRequired,
    options: valid.options,
    findings: valid.findings,
    rejectTo: valid.rejectTo,
  }
}

export const VERDICT_JSON_HINT = '结论之后附一段 ```json 代码块：{"reason":"一句话结论","coverage":[{"item":"目标或交付物里的要求原文","evidence":"你实际读了哪个文件、跑了什么、看到什么"}],"judgments":[{"clauseId":"契约 id","decision":"pass / fail / uncertain","evidence":"依据","evidenceRefs":["file:改动文件 / check:检查 id / preview:预览 id"]}],"coverageGaps":[{"clauseId":"契约 id","why":"现有检查为什么盯不住这条要求"}],"contractConflicts":[{"clauseIds":["契约 id","另一条契约 id"],"why":"两条要求/例子为什么互斥"}],"falsify":[{"clause":"契约 id","command":"能在复核副本里跑的反例检查","note":"想打穿什么"}],"findings":[{"title":"缺口","severity":"blocker","evidence":"具体证据","check":"你实际跑的哪条检查或目标哪一行会因它失败"}],"outsideDiff":"diff 之外最值得担心的一条风险；没有就写「无」"}；最多 3 条 findings/falsify，没有就写空数组。通过时必须覆盖需要你核对的要求和至少一次反例尝试；没有需要核对的要求时 coverage 写空数组；只能人判断的要求逐条写进 judgments，判通过的每一条要用 evidenceRefs 引用真实证据（改动文件、平台检查或预览）；通过时 pass 之外只能是 uncertain（平台交给规划师补验收方式），不把不确定当通过；有 coverageGaps 或 contractConflicts 不能判通过；不通过要落在 judgments 的 fail、coverageGaps、contractConflicts，或至少一条带 check 的 blocker/major 上。falsify 的 command 最多 500 字，长检查写进仓库脚本、命令只调用它。'

export const DECISION_JSON_HINT = '第二行起附一段 ```json 代码块：{"reason":"怎么改 / 要人拍板什么","actionRequired":"要人做什么"}；“交给人”时 actionRequired 必填，缺失时用 reason 兜底。'
