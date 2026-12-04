// 合同的版本身份：规范序列化、内容哈希、改版记录。
// 合同是房间的产品事实；哈希只回答“是不是同一版”，不替代合同本身。
import { createHash } from 'node:crypto'
import { normalizeContract } from '../../shared/contract.js'

const stable = value => {
  if (Array.isArray(value)) return value.map(stable)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]))
  }
  return value
}

// 规范化后的合同再按固定键序序列化：同一份合同，键顺序和空白不同也得到同一个哈希。
export const canonicalContractOf = value => {
  const contract = normalizeContract(value)
  if (contract === null) return null
  return JSON.stringify(stable({
    version: contract.version,
    outcomes: contract.outcomes,
    boundaries: contract.boundaries,
    nonGoals: contract.nonGoals,
    assumptions: contract.assumptions,
  }))
}

export const contractHashOf = value => {
  const canonical = canonicalContractOf(value)
  return canonical === null ? '' : `sha256:${createHash('sha256').update(canonical).digest('hex')}`
}

export const contractRevisionOf = value => (
  Number.isInteger(value?.revision) && value.revision >= 0 ? value.revision : 0
)

const acceptanceKeyOf = acceptance => {
  if (acceptance === null || acceptance === undefined) return ''
  return JSON.stringify(stable(acceptance))
}

const clauseChangeOf = (before, after) => {
  if (before === undefined) return { op: 'add', clauseId: after.id }
  if (after === undefined) return { op: 'remove', clauseId: before.id }
  const fields = []
  if (before.statement !== after.statement) fields.push('statement')
  if (before.observable !== after.observable) fields.push('observable')
  if (acceptanceKeyOf(before.acceptance) !== acceptanceKeyOf(after.acceptance)) fields.push('acceptance')
  return fields.length === 0
    ? null
    : { op: 'change', clauseId: after.id, fields }
}

// 两份合同之间真正变了什么：条款增删改 + 边界/非目标/假设的变化。
// 只服务审计和影响面，不试图解释“为什么改”。
export const diffContracts = (beforeValue, afterValue) => {
  const before = normalizeContract(beforeValue)
  const after = normalizeContract(afterValue)
  if (before === null || after === null) return []
  const changes = []
  const beforeById = new Map(before.outcomes.map(outcome => [outcome.id, outcome]))
  const afterById = new Map(after.outcomes.map(outcome => [outcome.id, outcome]))
  for (const id of new Set([...beforeById.keys(), ...afterById.keys()])) {
    const change = clauseChangeOf(beforeById.get(id), afterById.get(id))
    if (change !== null) changes.push(change)
  }
  for (const field of ['boundaries', 'nonGoals', 'assumptions']) {
    const left = JSON.stringify(before[field])
    const right = JSON.stringify(after[field])
    if (left !== right) changes.push({ op: 'set', field, before: before[field], after: after[field] })
  }
  return changes
}

// 改版只生成版本事实，不改写旧合同；调用方把返回值作为 contract.* 事实的 payload。
export const nextContractRevision = ({
  contract,
  previous = null,
  actor = '',
  reason = '',
  changes = null,
} = {}) => {
  const normalized = normalizeContract(contract)
  const hash = contractHashOf(normalized)
  if (normalized === null || hash === '') return null
  const parent = previous === null ? null : normalizeContract(previous.contract ?? previous)
  return {
    revision: contractRevisionOf(previous ?? normalized) + 1,
    hash,
    parentHash: previous?.hash ?? (parent === null ? '' : contractHashOf(parent)),
    contract: normalized,
    changes: Array.isArray(changes) ? changes : diffContracts(previous?.contract ?? null, normalized),
    by: actor,
    reason: typeof reason === 'string' ? reason.slice(0, 300) : '',
  }
}

export const approvedContractOf = ({ revision, actor = '', at = Date.now() } = {}) => {
  if (revision === null || revision === undefined || typeof revision !== 'object') return null
  return {
    ...revision,
    approvedBy: actor,
    approvedAt: at,
  }
}
