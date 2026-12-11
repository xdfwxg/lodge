import { stepTitleOf } from '../../../../../shared/step-label.js'

// 步骤号只出现一次：调用方给的是交付步骤的序号，标题里自带的“第 N 步”不再重复。
const step = (stage, title) => {
  const name = stepTitleOf(title)
  return name === '' ? `第 ${stage} 步` : `第 ${stage} 步「${name}」`
}

// 群里那条 @ 的话只有一个写法。交接的事实（谁、第几步、为什么）由调用方给，
// 这里只管把它说成人话：平台内部的事（要求有没有被检查盯住、例子和交付对不对得上）
// 只说结果和下一步，不把验收机器的词带进房间。
export const handoffText = Object.freeze({
  dispatch: ({ names, stage, title, many = false }) => (many
    ? `@${names} ${step(stage, title)}交给你们，各自做自己那一份。`
    : `@${names} ${step(stage, title)}交给你。`),
  review: ({ names, stage, title }) => `@${names} ${step(stage, title)}结果好了，请复核。`,
  allPassed: ({ names }) => `全部验收员通过；@${names} 收尾。`,
  passedNext: ({ names, stage, title }) => `${step(stage, title)}验收通过；@${names} 接着安排下一步。`,
  rework: ({ names, stage }) => `@${names} 验收退回，按上面的意见重做第 ${stage} 步。`,
  retry: ({ names, stage, title }) => `@${names} ${step(stage, title)}自检没通过，按提示补一下。`,
  plannerDecides: ({ names, stage }) => `验收退回了第 ${stage} 步；@${names} 接手决定重做还是交给人。`,
  // 缺的是“有没有检查盯着这条要求”，不是实现不对；下一步是补检查，不是重做。
  missingCheck: ({ names }) => `@${names} 有几条要求没有检查盯着，去补上检查。`,
  // 契约自己矛盾：不是缺检查，是两条要求不能同时成立，由规划师改说法。
  contractConflict: ({ names }) => `@${names} 有两条要求互相矛盾，去把要求改成能同时成立的。`,
  // 既有测试被改：判分标准被动过，先让规划师决定接受新标准还是恢复原测试。
  gradingStandard: ({ names }) => `@${names} 这一步改了原有的测试，去确认是接受新标准还是恢复原测试。`,
  // 验收员判不了：不是交付没做到，是要求本身没法从证据判断；下一步是改验收方式。
  uncertain: ({ names }) => `@${names} 有几条要求验收员判不了，去改成能判断的验收方式。`,
  // 两份说法打架：平台不替人判谁错，交给定的人决定改哪边。
})
