import { settleReview } from '../settle.js'

// 平台自己就是这一轮唯一的一票：先把会话记成一票，再走同一套收口。
// 红检查、机器门、快路三条短路只决定判定和文案；收口只有这一处。
export const settlePlatformVerdict = ({
  store,
  roomId,
  session,
  room,
  stageIndex,
  evidenceId,
  acceptance,
  judgment,
  verdictMessage,
  pass,
  advanceStage = null,
  handoffTrigger,
  emit,
  settle = settleReview,
}) => {
  session.begin({
    stage: stageIndex,
    evidenceId,
    total: 1,
    required: 1,
    passed: pass ? 1 : 0,
    rejects: pass ? 0 : 1,
    requests: new Map(),
  })
  // 一拍只有一位“平台验收员”的结论：settle 按同一套事实分路。
  return settle({
    store,
    roomId,
    session,
    room,
    pending: { stage: stageIndex, verifier: 'system', evidenceId, acceptance },
    judgment,
    gate: null,
    turn: { reply: '' },
    name: '平台',
    pass,
    verdictMessage,
    reviewAssignment: null,
    advanceStage,
    handoffTrigger,
    emit,
  })
}
