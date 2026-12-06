import { memberDisplayName } from '../../../members/labels.js'

// 平台自检失败后要不要把活交回执行官：同一拍只回灌一次，命令、退出码和输出尾部由这里拼好。
// 写轮次、发消息、重新派发由 runtime/result 执行。
export const decideSelfCheckRetry = ({
  room,
  proofRun,
  memberId = '',
  stageIndex,
  floor,
  retryAvailable = false,
} = {}) => {
  const status = proofRun?.status
  const hasRepoPath = typeof room?.repoPath === 'string' && room.repoPath !== ''
  const fixable = status === 'failed' || status === 'invalid' || (status === 'missing' && hasRepoPath)
  const key = `${stageIndex}:${floor}`
  const used = Number(room?.selfCheckRetries?.[key] ?? 0)
  if (!fixable || room?.demo === true || memberId === '' || !retryAvailable || used >= 1) {
    return { action: 'skip' }
  }

  const failedEntry = (proofRun.entries ?? []).find(item => item.status !== 'verified') ?? null
  const failedStep = (proofRun.steps ?? []).find(item => item.status !== 'verified') ?? null
  const command = failedEntry?.entry ?? failedStep?.run ?? proofRun.entry ?? ''
  const exit = failedEntry?.exit ?? failedStep?.exit ?? null
  const tailText = String(failedEntry?.output ?? failedStep?.output ?? proofRun.output ?? '').slice(-1500)
  const member = memberDisplayName(room, memberId)
  const label = status === 'missing'
    ? '没有可重跑的证明'
    : status === 'invalid'
      ? '证明文件格式不对'
      : command === '' ? '证明没跑绿' : command.length > 120 ? `${command.slice(0, 120)}…` : command
  const note = [
    status === 'missing'
      ? '平台的独立自检没通过：submit_work 里没有可重跑的 proof。按 proof 格式在 proof 字段交一条命令，再重新交回。'
      : '平台的独立自检没通过：这条命令是你交回的 proof，平台在干净副本里原样跑了一遍。',
    ...(command === '' ? [] : [`命令：${command}`]),
    ...(exit === null ? [] : [`退出码：${exit}`]),
    ...(proofRun.error === undefined ? [] : [`原因：${proofRun.error}`]),
    ...(tailText.trim() === '' ? [] : [`输出尾部：\n${tailText}`]),
    '先让这条命令通过，再重新交回；不要改弱证明、删检查或绕过它。',
  ].join('\n')

  return {
    action: 'retry',
    key,
    status,
    command,
    exit,
    noticeText: `平台的独立自检没通过（${label}）；已经把原因交回${member}，先修再交。`,
    note,
  }
}

// 同一 HEAD 上没有新结果时不重复送审；重做后的同一结果仍要重新送审。
// 退回后只有重做账（规划师改契约、执行官补检查）才按新判据再复核。
export const decideResultReview = ({
  messages = [],
  events = [],
  stageIndex,
  floor,
  prior,
  worked,
  acceptedRef,
} = {}) => {
  const afterRework = prior !== undefined && (prior.seq ?? 0) > floor
  const covered = afterRework ? (prior?.meta?.candidate ?? prior?.meta?.head ?? null) : null
  const lastVerdict = [...messages].reverse().find(message => (
    message.kind === 'verdict' &&
    (message.meta?.stage ?? 0) === stageIndex &&
    (message.seq ?? 0) > floor
  ))
  const recheck = lastVerdict !== undefined && lastVerdict.meta?.pass !== true
  // 退回之后的一次空回合（没调工具、没产出、HEAD 没变）不能把正在进行的复核重开一遍。
  if (recheck && !worked && covered !== null && covered === acceptedRef) return { send: false, recheck }
  if (afterRework) {
    if (!recheck && covered !== null && acceptedRef !== null && covered === acceptedRef) {
      // 同一份结果已经真的送过复核，才算覆盖：复核入口退回（没认领、没检查）时交接没发生。
      // 复核请求现在是 handoff 事件，用事件时间对结果消息的时间判先后。
      const priorAt = Number(prior?.ts ?? 0)
      const requested = events.some(event => (
        event?.type === 'handoff.recorded' &&
        event?.payload?.reason === 'review' &&
        Number.isFinite(event.at) &&
        event.at >= priorAt
      ))
      if (requested) return { send: false, recheck }
    }
    if (!worked && covered === null) return { send: false, recheck }
  }
  return { send: true, recheck }
}

// 同一个回合可能从群聊和成员线程各重放一次：同一段话已经记过就不再记。
const proofKeyOf = proof => (proof === null || proof === undefined ? '' : JSON.stringify(proof))

export const decideWorkerDuplicate = ({
  work,
  turn,
  memberId,
  lastEvidenceText,
  assignmentId = null,
  lastAssignmentId = null,
  lastProof = null,
} = {}) => {
  const replyText = String(work?.summary ?? turn?.reply ?? '').trim()
  const textRepeats = replyText !== '' &&
    memberId !== null &&
    lastEvidenceText !== undefined &&
    String(lastEvidenceText ?? '').trim() === replyText
  if (!textRepeats) return { duplicated: false, replyText }
  // 同样的摘要不等于同一份结果：返工常常只改证明，结果说明不动。
  // 新的派发或新的证明是另一次交回；只有同一派发、同一证明的重复回放才算重复。
  const submitted = work !== null && work !== undefined
  const newAssignment = submitted &&
    typeof assignmentId === 'string' && assignmentId !== '' &&
    typeof lastAssignmentId === 'string' && lastAssignmentId !== '' &&
    assignmentId !== lastAssignmentId
  const proofChanged = submitted && proofKeyOf(work?.proof) !== proofKeyOf(lastProof)
  return { duplicated: !newAssignment && !proofChanged, replyText }
}
