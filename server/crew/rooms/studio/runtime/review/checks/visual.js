// 视觉交付的平台事实：平台把这一步渲染成了图，像素检查说画面接近空白。
// 空白不是“审美不合口味”，是这一眼看不到任何东西；验收员判通过时平台直接改判退回。
// 看不到图的验收员写 seen:false 是诚实，但不能拿它给一张空白画面签字。
export const visualCheck = ({ pending, judgment, room, store = null, roomId = '' }) => {
  if (judgment.decision !== 'pass') return null
  // 预览是复核请求发出时写进房间的；用当前房间，别读回合开始时的旧快照。
  const current = typeof store?.readRoom === 'function' ? (store.readRoom(roomId) ?? room) : room
  const previews = Array.isArray(current?.previews) ? current.previews : []
  const audited = previews.find(item => (
    item?.stage === pending.stage &&
    (pending.evidenceId === undefined || item?.evidenceId === undefined || item.evidenceId === pending.evidenceId) &&
    item?.audit !== null &&
    item?.audit !== undefined
  ))
  if (audited === undefined || audited.audit.blank !== true) return null
  return {
    replace: {
      ...judgment,
      decision: 'reject',
      platformRejected: 'visual',
      reason: '平台把这一步的视觉交付渲染成图，画面接近空白；视觉交付没有做到。先让执行官修好渲染结果，再重新复核。',
    },
  }
}
