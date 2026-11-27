// 摩擦账本：被边界拦下的事，记一条（谁、哪一步、想做什么、被什么挡）。
// 只记不算账：放宽要另有人看过这些条目，不按想象放宽。
export const FRICTION_KIND = Object.freeze({
  readBoundary: 'read-boundary',
  writeBoundary: 'write-boundary',
  deniedTool: 'denied-tool',
})

export const FRICTION_LIMIT = 20

export const frictionEntry = ({ stage = null, memberId = '', kind = '', detail = '', at = Date.now() }) => ({
  at,
  stage: Number.isInteger(stage) ? stage : null,
  memberId: typeof memberId === 'string' ? memberId : '',
  kind: String(kind ?? ''),
  detail: String(detail ?? '').slice(0, 300),
})

export const appendFriction = (list, entry, limit = FRICTION_LIMIT) => (
  [...(Array.isArray(list) ? list : []), entry].slice(-limit)
)
