// 开房时的“权限”只有一个决定：三个等级，每个等级就是一组既有的房间策略。
// 等级不引入新语义，只是把散落的三项收成一个说法；租约仍从同一组键推导，行为不变。
import { ROOM_POLICY_DEFAULTS } from './room-policy.js'

export const TRUST_LEVELS = Object.freeze([
  Object.freeze({
    id: 'careful',
    name: '最稳',
    policy: Object.freeze({ files: 'confirm', network: 'model', external: 'ask' }),
    hint: '每一步先问你；只连模型，不上别的网站。',
  }),
  Object.freeze({
    id: 'standard',
    name: '标准',
    policy: Object.freeze({ files: 'direct', network: 'proxy', external: 'ask' }),
    hint: '直接改工作副本；能上允许的网站；外部动作先问你。',
  }),
  Object.freeze({
    id: 'free',
    name: '放手',
    policy: Object.freeze({ files: 'direct', network: 'proxy', external: 'auto' }),
    hint: '直接改工作副本；能上允许的网站；外部动作直接做。',
  }),
])

export const DEFAULT_TRUST_LEVEL = 'standard'

export const trustLevelOf = id => TRUST_LEVELS.find(level => level.id === id) ?? null

// 等级 → 策略：每次给一份新对象，调用方改它不会污染等级表。
export const policyOfLevel = id => {
  const level = trustLevelOf(id)
  return level === null ? { ...ROOM_POLICY_DEFAULTS } : { ...level.policy }
}

// 策略 → 等级：只有和某个等级完全一致才算；改过任意一项就是自定义，不挑“最像”的。
export const levelOfPolicy = policy => {
  if (policy === null || policy === undefined || typeof policy !== 'object') return null
  const keys = Object.keys(ROOM_POLICY_DEFAULTS)
  const level = TRUST_LEVELS.find(item => keys.every(key => item.policy[key] === policy[key]))
  return level === undefined ? null : level.id
}

// 给房间行、摘要这类地方的一句话：等级的写法，不认识就如实说自定义。
export const trustLevelNameOf = policy => {
  const level = trustLevelOf(levelOfPolicy(policy))
  return level === null ? '自定义' : level.name
}
