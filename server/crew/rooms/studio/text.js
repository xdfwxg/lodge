// 纯文本工具：房间里的提示词和投影共用，不依赖运行时或存储。
export const tail = (text, limit) => {
  const value = String(text ?? '')
  return value.length > limit ? `…\n${value.slice(-limit)}` : value
}
