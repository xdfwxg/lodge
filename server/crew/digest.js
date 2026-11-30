// 独立与否看执行和验收是不是同一个程序（引擎）：同源就照实写，不叫独立复核。
export const independenceLabel = room => (
  room.independence === 'vendor'
    ? '独立复核'
    : room.independence === 'human' ? '你来确认' : '同源复核'
)
