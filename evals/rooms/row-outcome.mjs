// 一行评测结果的判定只有这一处：交付了、最后一份判定是 PASS、独立尺子也过。
// 单独拿出来是为了能测“已交付但被退回”“独立尺子不过”这些否定路径——
// 以前它们只写在 run.mjs 里，没有对照就不知道尺子会不会放过错的交付。
export const rowOutcome = ({ delivered = false, verdict = null, checkPasses = false } = {}) => {
  const accepted = delivered === true && verdict === true
  return { accepted, pass: accepted && checkPasses === true }
}
