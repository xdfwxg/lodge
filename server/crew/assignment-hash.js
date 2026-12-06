// 一次交接的身份：任务内容之外，谁来做、做哪一块、为什么派。
// 它不参与 taskContentHash；workPackage 或接收人变了，合同还是那一条，交接不是同一次。
import { createHash } from 'node:crypto'
import { canonicalJsonOf } from './contract-revision.js'

export const assignmentHashOf = ({
  taskContentHash = null,
  memberId = '',
  workPackage = null,
  reason = '',
} = {}) => {
  if (typeof taskContentHash !== 'string' || taskContentHash === '') return null
  return `sha256:${createHash('sha256').update(canonicalJsonOf({
    taskContentHash,
    memberId: typeof memberId === 'string' ? memberId : '',
    reason: typeof reason === 'string' ? reason : '',
    workPackage: workPackage ?? null,
  })).digest('hex')}`
}
