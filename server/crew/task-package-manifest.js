// task.package 是任务内容快照的唯一主人：按 taskContentHash 只写一次，其余地方只引用。
// manifest 只存内容，不存成员、assignment 或回合状态；那些是引用者自己的身份。
export const taskPackageManifestOf = (task, { at = Date.now() } = {}) => ({
  packageSchemaVersion: task?.packageSchemaVersion ?? null,
  taskContentHash: task?.taskContentHash ?? '',
  content: task?.taskContent ?? null,
  createdAt: at,
})

export const taskPackageFactOf = (task, options = {}) => ({
  type: 'task.package',
  idempotencyKey: `task.package:${task.taskContentHash}`,
  payload: taskPackageManifestOf(task, options),
})

export const recordTaskPackage = ({ store, roomId, task, at = Date.now() } = {}) => {
  if (typeof task?.taskContentHash !== 'string' || task.taskContentHash === '') return null
  if (task.taskContent === null || task.taskContent === undefined) return null
  if (typeof store?.appendEvent !== 'function') return null
  const fact = taskPackageFactOf(task, { at })
  return store.appendEvent(roomId, fact.type, fact.payload, { idempotencyKey: fact.idempotencyKey })
}
