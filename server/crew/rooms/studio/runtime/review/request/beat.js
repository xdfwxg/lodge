// 一次复核交接的身份：同一份证据、同一位验收员、同一次重发状态就是同一次交接。
// 契约改过之后要按新标准再复核，那是另一次交接：把改契约的时间带上，否则会被当成重复的接力吞掉
// （真房：验收员指出契约缺口 → 规划师改契约 → 平台请求再复核 → handoff.deduped，房间空转）。
export const reviewBeatOf = ({ evidenceId, verifier, retried = false, amendedAt = 0 }) => (
  { evidence: `review:${evidenceId}:${verifier}:${retried ? 'retry' : 'first'}${amendedAt > 0 ? `:a${amendedAt}` : ''}` }
)
