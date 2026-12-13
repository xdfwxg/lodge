// 退回请求：只收步骤号，放不放行由平台按阶段状态决定。
export const rewindStage = ({ args, reason }) => {
  const stage = Number(args.stage)
  if (!Number.isInteger(stage) || stage < 1) return { ok: false, text: 'stage 必须是从 1 开始的步骤号。' }
  return {
    ok: true,
    text: `已收到退回请求：第 ${stage} 步`,
    structured: { ok: true, stage, note: reason },
  }
}

// 停止请求：理由由调度器统一校验，这里保留工具自己的提示。
export const stopRound = ({ args }) => {
  const why = String(args.reason ?? '').trim()
  if (why === '') return { ok: false, text: '写一句为什么停。' }
  return { ok: true, text: '已收到停止请求。', structured: { ok: true, reason: why } }
}
