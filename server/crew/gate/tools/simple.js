// 只回执、不做判断的两个小工具：提问和继续。
export const askQuestion = ({ args }) => {
  const question = String(args.question ?? '').trim().slice(0, 500)
  if (question === '') return { ok: false, text: '缺少 question：请只写一个核心问题。' }
  return {
    ok: true,
    text: `已把问题发给用户：${question}`,
    structured: { ok: true, kind: 'question', question },
  }
}

// 继续不需要理由：用户说一句「接着做」就够了。
export const resumeRound = () => ({ ok: true, text: '已收到继续请求。', structured: { ok: true } })
