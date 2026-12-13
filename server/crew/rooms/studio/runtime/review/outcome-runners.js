import { runStandardEdit } from './outcomes/standard-edit.js'
import { runUncertain } from './outcomes/uncertain.js'
import { runPass } from './outcomes/pass.js'
import { runIncomplete } from './outcomes/incomplete.js'
import { runStopHuman } from './outcomes/stop-human.js'
import { runDeferRework } from './outcomes/defer-rework.js'
import { runContract } from './outcomes/contract.js'
import { runRework } from './outcomes/rework.js'
import { runPlannerDecides } from './outcomes/planner-decides.js'

// 路线 → 执行器。settleReview 只负责共享收口和分发，不再在这里写分路。
// 两条预算停住共用同一个执行器，由路线名决定停哪一笔。
export const OUTCOME_RUNNERS = new Map([
  ['standard-edit', runStandardEdit],
  ['uncertain', runUncertain],
  ['pass', runPass],
  ['incomplete', runIncomplete],
  ['stop-rework-budget', runStopHuman],
  ['defer-rework', runDeferRework],
  ['stop-contract-budget', runStopHuman],
  ['contract', runContract],
  ['rework', runRework],
  ['planner-decides', runPlannerDecides],
])
