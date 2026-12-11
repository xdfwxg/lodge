// 一条要的“证明”只有两样东西：执行官交的检查（绑定这次改动）、人的判断（judgment）。
// 契约给的例子是期望，不是命令：平台不执行它，由验收员对照交付的实际输出判。
// “这条证明红没红”只在这里定义一次——复核门、签收门、项目套件、交付卡都读这一份。
//
// 事实分两种：
// - 红（red）：证明说这条要求没成立，不能交付；
// - 弱（weak）：检查在起点也绿、把实现退回也绿——它证明不了这次改动，留给验收员亲手核对。

// 平台自己没跑成（执行端口不可用、这台机器跑不了）不是交付的事实：既不是红，也不该让谁返工。
// 它和“红”分两档，三个门读同一份定义：跑不了就停下说清，别把平台自己的故障算成成员的错。
export const CHECK_UNRUN = item => item?.status === 'error' || item?.status === 'unsupported'

export const CHECK_RED = item => item?.status !== 'passed' && !CHECK_UNRUN(item)

// 检查自己证明得了这次改动：跑绿，并且不 vacuous（或把实现退回后会红）。
export const proofBoundOf = item => (
  item?.status === 'passed' &&
  (item?.vacuous !== true || item?.mutation === 'killed')
)

// 契约给了例子的要求必须由验收员亲手核对：例子是期望不是命令，平台没有跑过它。
// 没有例子时，检查跑绿并绑住了这次改动就算平台判得了；判不了才要验收员逐条给结论。
// 小任务快路是唯一例外：全部义务都是 machine、且没有越界风险时，平台可以整体跳过这一轮。
export const needsVerifierOf = item => !(
  item?.status === 'passed' &&
  (item?.vacuous !== true || item?.mutation === 'killed') &&
  !(Array.isArray(item?.examples) && item.examples.length > 0)
)
