import { memberDisplayName } from '../../../members/labels.js'

// 迟到回合：开始时间早于这一步的激活或被重开，就不能再改证据。
export const decideStaleTurn = ({
  room,
  role,
  memberId = null,
  startedAt = null,
  stageActivatedAt = null,
  assignmentSentAt = null,
  assignmentSubmitted = false,
  assignmentClosed = false,
  stopReason = '',
  supplementRequested = false,
} = {}) => {
  if (role !== 'worker' || startedAt === null) return { stale: false }
  const name = memberDisplayName(room, memberId)
  // 这一次交接已经交回/收口：后来的正常回合不是新结果，不能第二次写证据或再送审。
  // 平台明确要过一次补交时，这一次回合就是补交本身，不能按“旧回合”吞掉。
  // 被停下/没交回的回合仍走停止规则——那里要亮“交付还悬着”的卡，不能被迟到规则吞掉。
  if ((assignmentSubmitted === true || assignmentClosed === true) &&
    supplementRequested !== true &&
    (stopReason === '' || stopReason === 'completed')) {
    return { stale: true, reason: 'assignment-submitted', noticeText: `${name} 的旧回合结果已忽略；这次交接已经交回过。` }
  }
  if (stageActivatedAt !== null && startedAt < stageActivatedAt - 5000) {
    return { stale: true, reason: 'stage-started', noticeText: `${name} 的旧回合结果已忽略；这一步刚开始。` }
  }
  if (assignmentSentAt !== null && startedAt < assignmentSentAt - 5000) {
    return { stale: true, reason: 'assignment', noticeText: `${name} 的旧回合结果已忽略；这一步已经重开。` }
  }
  return { stale: false }
}

// 被停下/没交回的回合怎么收口：人按暂停时保持交接原样；没交回先提醒一次；
// 提醒过（或没有交接可提醒）才关交接、标失速，交给后面的卡说话。
export const decideStoppedTurn = ({
  room,
  stopReason,
  memberId = null,
  closureTool = 'submit_work',
  pausedByUser = false,
  hasAssignment = false,
  assignmentClosed = false,
  assignmentOpen = false,
  assignmentSubmitted = false,
  assignmentReason = '',
  nudgedSinceSubmit = false,
  sendAvailable = false,
} = {}) => {
  if (pausedByUser) return { action: 'paused' }

  if (
    stopReason === 'incomplete' &&
    hasAssignment &&
    !assignmentClosed &&
    !nudgedSinceSubmit &&
    sendAvailable
  ) {
    return {
      action: 'nudge',
      closureTool,
      nudge: closureTool === 'submit_decision'
        ? [
          '这一回合没有交回结果。',
          '这是决定回合：用 lodge_gate_amend_acceptance 改验收方式，或用 lodge_gate_submit_decision 交回决定（rework 或 human），reason 写清为什么。',
          '不用再跑命令，也不要只把决定写进回复。',
        ]
        : [
          '这一回合没有交回结果。',
          '先把现在的产物交回，不要再继续打磨细节；验收员会指出要改的地方，再返工。',
          '先调用 lodge_gate_claim_task 认领：next 写下一步，files 写打算改的文件；认领后才能交回。',
          '做完后用 lodge_gate_submit_work 交回：summary 一句话写清交回了什么，files 列出这次改动的文件路径（相对仓库根）。',
          '交付物没齐就说明卡在哪，不要交空清单。',
        ],
      noticeText: `${memberDisplayName(room, memberId)} 这一回合没有交回结果；已经提醒它用 lodge_gate_${closureTool} 交回。`,
    }
  }

  const stopLabel = stopReason === 'incomplete'
    ? '没有交回结果'
    : stopReason === 'stopped' ? '被停下' : stopReason
  return {
    action: 'close',
    stopLabel,
    closeOpenAssignment: assignmentOpen,
    // 已经交回、又是在派活/重做/重试里停的，说明这份交付悬着：标失速，让卡出现。
    stalled: hasAssignment && assignmentSubmitted && ['dispatch', 'rework', 'retry'].includes(assignmentReason),
  }
}

// 空回合：没有工具调用也没有回复。并行等待中的成员直接算这一拍没产出，其他人等重放。
export const decideEmptyTurn = ({ toolCalls = 0, reply = '', pendingForMember = false } = {}) => {
  if (toolCalls !== 0 || reply !== '') return { action: 'capture' }
  return { action: pendingForMember ? 'drop-pending' : 'empty' }
}
