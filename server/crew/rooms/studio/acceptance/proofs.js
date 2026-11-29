// 一条要的“证明”只有三样东西：执行官交的检查（绑定这次改动）、契约给的例子（事实对不对）、
// 人的判断（judgment）。“这条证明红没红”只在这里定义一次——复核门、签收门、项目套件、交付卡
// 都读这一份。以前复核门知道例子、签收门只知道检查，人放行时能带着一条没对上的例子交付。
//
// 事实分两种：
// - 红（red）：证明说这条要求没成立，不能交付；
// - 弱（weak）：检查在起点也绿、把实现退回也绿——它证明不了这次改动，留给验收员亲手核对。

// 平台自己没跑成（执行端口不可用、这台机器跑不了）不是交付的事实：既不是红，也不该让谁返工。
// 它和“红”分两档，三个门读同一份定义：跑不了就停下说清，别把平台自己的故障算成成员的错。
export const CHECK_UNRUN = item => item?.status === 'error' || item?.status === 'unsupported'

export const CHECK_RED = item => item?.status !== 'passed' && !CHECK_UNRUN(item)
// 例子跑起来了、输出对不上：契约自己那份观察不成立。
// 跑不起来（命令写错、环境不认）不算红——那多半是例子本身写错，写成红会逼执行官满足一条错的契约。
export const EXAMPLE_RED = item => item?.exampleProbe?.status === 'mismatched'

export const proofRedOf = item => CHECK_RED(item) || EXAMPLE_RED(item)

// 检查自己证明得了这次改动（不 vacuous，或把实现退回后会红），并且契约例子也不是红的。
export const proofBoundOf = item => (
  item?.status === 'passed' &&
  (item?.vacuous !== true || item?.mutation === 'killed') &&
  !EXAMPLE_RED(item)
)

// 这一条证明的红，属于谁：检查没绿/绑不住是执行官；检查全绿、只有例子没对上，是两份证明打架，
// 契约的主人是规划师。
export const proofOwnerOf = item => (CHECK_RED(item) ? 'executor' : EXAMPLE_RED(item) ? 'planner' : null)

// 平台判得了这一条吗：检查跑绿、绑住了这次改动，例子也跑起来且对上了。
// 判得了就不问验收员逐条复述；判不了（只能人判、检查绑不住、例子没跑起来）才要他逐条给结论。
export const needsVerifierOf = item => !(
  item?.status === 'passed' &&
  (item?.vacuous !== true || item?.mutation === 'killed') &&
  item?.exampleProbe?.status !== 'unrunnable' &&
  item?.exampleProbe?.status !== 'mismatched'
)
