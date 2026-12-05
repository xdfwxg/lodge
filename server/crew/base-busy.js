// 基座群聊回合还在跑时派活会 409；这是暂时状态，不是失败。
// 判据只写一份：队列推迟、系统消息排队、调用方判断都读这里。
const BASE_BUSY = /这一轮还在跑/
export const BASE_BUSY_MAX_WAIT_MS = 30 * 60_000
const BASE_BUSY_RETRY_MS = 5_000

export const isBaseBusy = error => (
  error?.status === 409 || BASE_BUSY.test(String(error?.message ?? error))
)

export const busyBaseDeferral = ({
  error,
  createdAt = null,
  now = Date.now(),
  maxWaitMs = BASE_BUSY_MAX_WAIT_MS,
  retryMs = BASE_BUSY_RETRY_MS,
}) => {
  if (!isBaseBusy(error)) return null
  // 等也有个头：超过一整个回合预算还忙，说明不是“马上就好”，交给失败路径如实报。
  if (Number.isFinite(createdAt) && now - createdAt >= maxWaitMs) return null
  return now + retryMs
}
