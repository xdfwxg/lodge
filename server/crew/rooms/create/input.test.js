import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizePlan, normalizeRequest, resolveMembers } from './input.js'
import { resolveRoomType } from '../kinds.js'

const body = stages => ({ plan: { done: ['结果能核对'], stages } })

test('every stage names what it delivers, not how to verify it', () => {
  const missing = normalizePlan({ body: body([{ title: '实现' }]) })
  assert.match(missing.error, /缺少交付物/)
  const planned = normalizePlan({ body: body([{ title: '实现', deliverable: '导出按钮能用' }]) })
  assert.equal(planned.error, undefined)
  assert.equal(planned.plan.stages[0].deliverable, '导出按钮能用')
  assert.equal('acceptance' in planned.plan.stages[0], false)
})

test('create plans keep declared inputs and visual inputs', () => {
  const planned = normalizePlan({
    body: {
      plan: {
        done: ['结果能核对'],
        inputs: ['assets/source.png'],
        visualInputs: ['assets/source.png'],
        stages: [{ title: '实现', deliverable: '做完' }],
      },
    },
  })
  assert.equal(planned.error, undefined)
  assert.deepEqual(planned.plan.inputs, ['assets/source.png'])
  assert.deepEqual(planned.plan.visualInputs, ['assets/source.png'])
  const explicitNone = normalizePlan({
    body: {
      plan: {
        done: ['结果能核对'],
        inputs: ['assets/source.png'],
        visualInputs: [],
        stages: [{ title: '实现', deliverable: '做完' }],
      },
    },
  })
  assert.deepEqual(explicitNone.plan.visualInputs, [])
  const stray = normalizePlan({
    body: {
      plan: {
        done: ['结果能核对'],
        inputs: [],
        visualInputs: ['assets/source.png'],
        stages: [{ title: '实现', deliverable: '做完' }],
      },
    },
  })
  assert.match(stray.error, /没有写进 plan\.inputs/)
})

test('the create path refuses to choose flow: orchestration and assignees belong to the system', () => {
  assert.match(normalizeRequest({
    goal: '做导出',
    roomType: 'studio',
    verify: 'manual',
    orchestration: 'parallel',
  }).error, /编排方式由系统/)
  assert.match(normalizeRequest({
    goal: '做导出',
    roomType: 'studio',
    verify: 'manual',
    plan: { orchestration: 'critique' },
  }).error, /编排方式由系统/)
  const assigned = normalizePlan({ body: body([{ title: '实现', deliverable: '做完', assignees: ['a'] }]) })
  assert.match(assigned.error, /不能指定执行者/)
})

test('a supplied contract derives done and clause ids from its outcomes', () => {
  const planned = normalizePlan({
    body: {
      plan: {
        contract: {
          outcomes: [{
            id: 'out',
            statement: '导出按钮能用',
            observable: '点导出会下载 CSV',
            acceptance: { kind: 'judgment', why: '看导出的文件' },
          }],
          boundaries: ['只改导出'],
          nonGoals: ['不改导入'],
        },
        stages: [{ title: '实现', deliverable: '导出按钮能用' }],
      },
    },
  })
  assert.equal(planned.error, undefined)
  assert.deepEqual(planned.plan.done, ['导出按钮能用'])
  assert.deepEqual(planned.plan.stages[0].clauseIds, ['out'])
  assert.deepEqual(planned.plan.contract.outcomes.map(item => item.id), ['out'])
})

test('stage packages keep files and clauses but no planner-written check', () => {
  const planned = normalizePlan({
    body: body([{ title: '实现', deliverable: '导出按钮能用', packages: [{ title: '导出', files: ['src/a.js'], clauseIds: ['result'], check: 'npm test' }] }]),
  })
  assert.deepEqual(planned.plan.stages[0].packages, [{ title: '导出', files: ['src/a.js'], clauseIds: ['result'] }])
})

test('studio roots carry a project north star without a phase chain', () => {
  const root = normalizeRequest({ goal: '做一个长期问候库', roomType: 'studio', verify: 'manual' })
  assert.deepEqual(root.project, { northStar: '做一个长期问候库' })
  assert.equal(root.phase, undefined)
  assert.equal(root.continuation, undefined)
})

test('a studio room can start with a chosen planner and no crew', () => {
  const request = {
    goal: '把说明写清楚',
    roomType: 'studio',
    members: [{ role: 'lead', name: '规划师', engine: 'claude', model: 'planner-model' }],
  }
  const normalized = normalizeRequest(request)
  assert.equal(normalized.error, undefined)
  assert.equal(normalized.bootstrap, true)
  const members = resolveMembers(request, resolveRoomType('studio'), { bootstrap: normalized.bootstrap })
  assert.deepEqual(members.roster.map(member => member.role), ['lead'])
  assert.equal(members.lead.engine, 'claude')
  assert.equal(members.lead.model, undefined)
  assert.equal(members.bootstrap, true)
})

test('the verifier prompt variant is eval-only and validated', () => {
  const accepted = normalizeRequest({ goal: '做导出', roomType: 'studio', verify: 'manual', verifierPrompt: 'minimal' })
  assert.equal(accepted.verifierPrompt, 'minimal')
  assert.match(normalizeRequest({ goal: '做导出', roomType: 'studio', verify: 'manual', verifierPrompt: 'tiny' }).error, /full、domain 或 minimal/)
})

test('a supplied contract must carry boundaries, non-goals and acceptance like a planner proposal', () => {
  const withContract = contract => normalizePlan({
    body: {
      plan: {
        contract: {
          outcomes: [{ id: 'out', statement: '导出按钮能用', observable: '点导出会下载 CSV', ...(contract.acceptance === undefined ? {} : { acceptance: contract.acceptance }) }],
          ...(contract.boundaries === undefined ? {} : { boundaries: contract.boundaries }),
          ...(contract.nonGoals === undefined ? {} : { nonGoals: contract.nonGoals }),
        },
        stages: [{ title: '实现', deliverable: '导出按钮能用', clauseIds: ['out'] }],
      },
    },
  })
  assert.match(withContract({ nonGoals: ['不改导入'], acceptance: { kind: 'judgment', why: '看文件' } }).error, /没有边界/)
  assert.match(withContract({ boundaries: ['只改导出'], acceptance: { kind: 'judgment', why: '看文件' } }).error, /没有非目标/)
  assert.match(withContract({ boundaries: ['只改导出'], nonGoals: ['不改导入'] }).error, /没有写怎么验收/)
  assert.match(withContract({
    boundaries: ['只改导出'],
    nonGoals: ['不改导入'],
    acceptance: { kind: 'evidence' },
  }).error, /没有给例子/)
  // 契约里没有的 clause id 不能被阶段引用。
  const unknown = normalizePlan({
    body: {
      plan: {
        contract: {
          outcomes: [{ id: 'out', statement: '导出按钮能用', observable: '点导出会下载 CSV', acceptance: { kind: 'judgment', why: '看文件' } }],
          boundaries: ['只改导出'],
          nonGoals: ['不改导入'],
        },
        stages: [{ title: '实现', deliverable: '导出按钮能用', clauseIds: ['missing'] }],
      },
    },
  })
  assert.match(unknown.error, /契约里没有的要求/)
})
