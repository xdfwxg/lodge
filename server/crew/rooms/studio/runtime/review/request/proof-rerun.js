import { runProofs } from '../../../delivery/proof-runner.js'
import { recordProofReceipts } from '../../../checks/proof-receipts.js'
import { workspaceOf } from '../../../runtime/workspace.js'

// 证明由平台在验收员自己的复核副本里重跑一次：重跑是副作用，不该交给模型复述命令。
// 这里只回答“重跑结果是什么、开了哪些收据”；怎么用这些事实归 verifier-setup。
export const rerunReviewProofs = async ({
  store,
  roomId,
  room,
  verifier,
  evidence,
  meta,
  receiptTask,
  reviewRef,
  requireProof,
}) => {
  if (requireProof !== true) return { proof: null, receipts: [] }
  const submittedProofs = Array.isArray(meta?.proofSubmissions) && meta.proofSubmissions.length > 0
    ? meta.proofSubmissions
    : (meta?.proofSubmission === undefined ? [] : [meta.proofSubmission])
  const proof = await runProofs({
    room: { ...room, repoPath: room.worktrees?.[verifier] ?? room.repoPath },
    ref: null,
    behavior: 'preserve',
    provider: workspaceOf(room),
    proofs: submittedProofs,
  }).catch(error => ({ status: 'unsupported', error: String(error?.message ?? error) }))
  // 复核副本上的证明重跑也是平台检查：每条命令一张收据。
  const receipts = recordProofReceipts({
    store,
    roomId,
    taskContentHash: receiptTask.taskContentHash,
    deliveryId: evidence.id,
    deliveryRef: reviewRef ?? null,
    grant: meta?.grant ?? null,
    proof,
    phase: 'review',
    artifacts: Array.isArray(meta?.outputs) ? meta.outputs : [],
  })
  return { proof, receipts }
}
