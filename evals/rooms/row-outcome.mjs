// 一行评测结果的判定只有这一处：交付了、最后一份判定是 PASS、独立尺子也过。
// 单独拿出来是为了能测“已交付但被退回”“独立尺子不过”这些否定路径——
// 以前它们只写在 run.mjs 里，没有对照就不知道尺子会不会放过错的交付。
export const rowOutcome = ({ delivered = false, verdict = null, checkPasses = false } = {}) => {
  const accepted = delivered === true && verdict === true
  return { accepted, pass: accepted && checkPasses === true }
}

// 无人值守的等待里，“停住”要连续两拍同一个信号才算真的停下。
// 平台自己的交接（退回、例子路由、返工派发）会在一两拍里露出“待你处理”，
// 下一拍就自己走了；一看到就收摊，会把一间正在跑的房判成没交付。
export const stopKeyOf = signal => (
  signal === null || signal === undefined ? null : `${String(signal.kind ?? '')}:${String(signal.stage ?? '')}`
)
