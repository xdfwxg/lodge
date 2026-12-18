// 固定赛制：牌局种子和引擎在席位上的轮换先排好，跑完再看成绩，不按结果挑局。
import { ROLES, dealRoles, DEFAULT_SEATS } from './rules.js'

export const SERIES_SEEDS = Object.freeze([101, 211, 307, 401, 503, 601, 701, 809, 907, 1009, 1103, 1201])
export const SERIES_GAMES = 6

const roleKeys = Object.values(ROLES)

const zeroCounts = engines => new Map(engines.map(engine => [
  engine,
  { wolf: 0, seer: 0, witch: 0, villager: 0, seats: 0 },
]))

const imbalanceOf = counts => {
  let total = 0
  for (const role of roleKeys) {
    let max = 0
    let min = Infinity
    for (const entry of counts.values()) {
      max = Math.max(max, entry[role])
      min = Math.min(min, entry[role])
    }
    total += max - min
  }
  let maxSeats = 0
  let minSeats = Infinity
  for (const entry of counts.values()) {
    maxSeats = Math.max(maxSeats, entry.seats)
    minSeats = Math.min(minSeats, entry.seats)
  }
  return total + (maxSeats - minSeats)
}

const balancedAssignments = (engines, seats) => {
  const list = [...engines].sort()
  const base = Math.floor(seats / list.length)
  const extra = seats % list.length
  const pool = []
  for (let at = 0; at < list.length; at += 1) {
    for (let count = 0; count < base + (at < extra ? 1 : 0); count += 1) pool.push(list[at])
  }
  const out = []
  const used = new Array(pool.length).fill(false)
  const current = []
  const walk = () => {
    if (current.length === seats) {
      out.push([...current])
      return
    }
    for (let at = 0; at < pool.length; at += 1) {
      if (used[at]) continue
      if (at > 0 && pool[at] === pool[at - 1] && !used[at - 1]) continue
      used[at] = true
      current.push(pool[at])
      walk()
      current.pop()
      used[at] = false
    }
  }
  walk()
  return out
}

// 每一局先固定牌局，再在所有“每个引擎席位尽量相等”的排法里，
// 选让累计角色暴露最均衡的那一种；对给定引擎名单、局数和种子结果完全确定。
export const buildSchedule = ({ engines = [], seats = DEFAULT_SEATS, games = SERIES_GAMES } = {}) => {
  const list = [...new Set(engines.filter(engine => typeof engine === 'string' && engine !== ''))]
  if (list.length === 0) throw new Error('没有可用引擎，排不出对局')
  const counts = zeroCounts(list)
  const schedule = []
  const assignments = balancedAssignments(list, seats)
  for (let index = 0; index < games; index += 1) {
    const seed = SERIES_SEEDS[index % SERIES_SEEDS.length] + Math.floor(index / SERIES_SEEDS.length) * 10_000
    const roles = dealRoles({ seed, seats })
    let best = null
    for (const enginesBySeat of assignments) {
      const trial = new Map([...counts].map(([engine, entry]) => [engine, { ...entry }]))
      for (let seat = 0; seat < seats; seat += 1) {
        const entry = trial.get(enginesBySeat[seat])
        entry[roles[seat]] += 1
        entry.seats += 1
      }
      const score = imbalanceOf(trial)
      if (best === null || score < best.score) best = { enginesBySeat, score, trial }
    }
    for (const [engine, entry] of best.trial) counts.set(engine, entry)
    schedule.push({
      index,
      seed,
      roles,
      enginesBySeat: best.enginesBySeat,
    })
  }
  return schedule
}

// Wilson 95% 区间：样本少时必须把不确定性摆出来，不能把 2/2 当结论。
export const wilsonInterval = (wins, n, z = 1.96) => {
  if (!Number.isInteger(n) || n <= 0) return null
  const p = wins / n
  const denom = 1 + (z * z) / n
  const center = (p + (z * z) / (2 * n)) / denom
  const margin = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / denom
  return {
    low: Math.max(0, Math.round((center - margin) * 1000) / 1000),
    high: Math.min(1, Math.round((center + margin) * 1000) / 1000),
  }
}

const emptyRoleStats = () => Object.fromEntries(roleKeys.map(role => [role, { games: 0, wins: 0 }]))

export const scoreboardOf = matches => {
  const byEngine = new Map()
  const ensure = engine => {
    if (!byEngine.has(engine)) {
      byEngine.set(engine, {
        engine,
        games: 0,
        wins: 0,
        roles: emptyRoleStats(),
        violations: 0,
        fallbacks: 0,
        tokens: { input: 0, output: 0 },
        durationMs: 0,
      })
    }
    return byEngine.get(engine)
  }
  for (const match of Array.isArray(matches) ? matches : []) {
    if (match?.status !== 'ended' || match.winner === null || match.winner === undefined) continue
    const seats = Array.isArray(match.enginesBySeat) ? match.enginesBySeat : []
    const roles = Array.isArray(match.roles) ? match.roles : []
    const seatsToScore = match.scoredSeats === false
      ? []
      : seats.map((_, seat) => seat)
    for (const seat of seatsToScore) {
      const engine = seats[seat]
      const role = roles[seat]
      if (typeof engine !== 'string' || role === undefined) continue
      const entry = ensure(engine)
      const won = (role === ROLES.wolf) ? match.winner === 'wolves' : match.winner === 'villagers'
      entry.games += 1
      if (won) entry.wins += 1
      entry.roles[role].games += 1
      if (won) entry.roles[role].wins += 1
      const diag = match.diagnostics?.[seat] ?? null
      if (diag !== null) {
        entry.violations += Number(diag.violations ?? 0)
        entry.fallbacks += Number(diag.fallbacks ?? 0)
      }
      const usage = match.usage?.[seat] ?? null
      if (usage !== null) {
        entry.tokens.input += Number(usage.input ?? 0)
        entry.tokens.output += Number(usage.output ?? 0)
        entry.durationMs += Number(usage.durationMs ?? 0)
      }
    }
  }
  const list = [...byEngine.values()].map(entry => {
    const roleRates = Object.entries(entry.roles)
      .filter(([, stats]) => stats.games > 0)
      .map(([role, stats]) => ({ role, games: stats.games, wins: stats.wins, rate: stats.wins / stats.games }))
    const balancedWinRate = roleRates.length === 0
      ? 0
      : roleRates.reduce((sum, item) => sum + item.rate, 0) / roleRates.length
    return {
      ...entry,
      roleRates,
      balancedWinRate,
      winRate: entry.games === 0 ? 0 : entry.wins / entry.games,
      interval: wilsonInterval(entry.wins, entry.games),
    }
  })
  list.sort((a, b) => (
    b.balancedWinRate - a.balancedWinRate ||
    b.wins - a.wins ||
    a.engine.localeCompare(b.engine)
  ))
  return list
}
