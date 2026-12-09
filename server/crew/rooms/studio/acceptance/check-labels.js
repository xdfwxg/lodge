// 一条检查现在是什么状态：复核提示和退回检查说同一句话。
export const CHECK_STATUS_LABEL = Object.freeze({
  passed: '跑绿了',
  failed: '没跑绿',
  timeout: '超时',
  error: '没能执行',
  missing: '没有执行',
  unsupported: '这台机器上跑不了',
})

export const checkStatusLabel = status => CHECK_STATUS_LABEL[status] ?? '状态不明'
