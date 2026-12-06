// 复现包：一次交付里可核对的事实，压成一份能带走的 JSON。
// 只抄平台已经交回的事实（边界指纹、机器检查、输出哈希、检查命令），不重算、不补。
export const REPRO_BUNDLE_SCHEMA = 1

const text = value => (typeof value === 'string' ? value : '')

// 机器事实取最后一次带边界的结果：同一轮里后一次换了后端/机器才是最新的。
const latestGrantOf = stages => {
  for (let index = stages.length - 1; index >= 0; index -= 1) {
    const results = Array.isArray(stages[index].results) ? stages[index].results : []
    for (let at = results.length - 1; at >= 0; at -= 1) {
      const grant = results[at].grant
      if (grant !== null && typeof grant === 'object') return grant
    }
  }
  return null
}

const machineOf = grant => {
  if (grant === null) return null
  const capabilities = grant.capabilities !== null && typeof grant.capabilities === 'object' ? grant.capabilities : {}
  return {
    osBuild: text(grant.osBuild) || null,
    backend: text(grant.backend) || null,
    capabilities: {
      checked: capabilities.checked === true,
      schema: capabilities.schema ?? null,
      version: capabilities.version ?? null,
      hash: text(capabilities.hash) || null,
      gaps: Array.isArray(capabilities.gaps) ? capabilities.gaps : [],
    },
  }
}

export const reproBundleOf = ({ room = null, delivery = null } = {}) => {
  if (delivery === null || delivery === undefined || typeof delivery !== 'object') return null
  const stages = Array.isArray(delivery.stages) ? delivery.stages : []
  const policies = []
  const outputs = []
  const outputsSkipped = []
  const egress = []
  const sources = []
  let outputsOmitted = 0
  const commands = []
  const receipts = Array.isArray(delivery.receipts) ? delivery.receipts : []
  // 只重跑交付检查；基线探针和反例不是交付要重跑的东西。
  const rerunReceipts = receipts.filter(receipt => (
    receipt?.origin === 'contract' || receipt?.origin === 'delivered'
  ))
  // 有收据时，重跑命令以收据为准；旧 proof / verdict 只给没有收据的老交付兜底。
  const hasReceipts = rerunReceipts.length > 0
  if (hasReceipts) {
    for (const receipt of rerunReceipts) {
      if (text(receipt?.command) !== '') commands.push(receipt.command)
    }
  }
  for (const stage of stages) {
    for (const result of Array.isArray(stage.results) ? stage.results : []) {
      const grant = result.grant
      if (grant !== null && typeof grant === 'object') {
        policies.push({
          stage: stage.index ?? null,
          title: text(stage.title),
          turnId: text(result.turnId) || null,
          hash: text(grant.policyHash) || null,
          backend: text(grant.backend) || null,
          work: text(grant.work) || null,
          read: text(grant.read) || null,
          network: text(grant.network) || null,
          // 这一回合声明的网站清单：和下面实际去过的对上，就是“声明 vs 实际”。
          sites: Array.isArray(grant.sites) ? grant.sites.filter(site => typeof site === 'string') : [],
        })
      }
      for (const output of Array.isArray(result.outputs) ? result.outputs : []) {
        outputs.push({
          stage: stage.index ?? null,
          path: text(output.path),
          bytes: Number.isFinite(output.bytes) ? output.bytes : null,
          sha256: text(output.sha256),
        })
      }
      for (const skipped of Array.isArray(result.outputsSkipped) ? result.outputsSkipped : []) {
        outputsSkipped.push({ stage: stage.index ?? null, path: text(skipped.path), reason: text(skipped.reason) })
      }
      if (result.sources !== null && typeof result.sources === 'object') {
        sources.push({ stage: stage.index ?? null, turnId: text(result.turnId) || null, ...result.sources })
      }
      for (const entry of Array.isArray(result.egress) ? result.egress : []) {
        egress.push({
          stage: stage.index ?? null,
          host: text(entry.host),
          port: Number.isFinite(entry.port) ? entry.port : null,
          verdict: text(entry.verdict),
          count: Number.isFinite(entry.count) ? entry.count : null,
        })
      }
      if (Number.isFinite(result.outputsOmitted)) outputsOmitted += result.outputsOmitted
    }
    if (hasReceipts) continue
    if (stage.proof !== null && typeof stage.proof === 'object' && text(stage.proof.entry) !== '') {
      commands.push(stage.proof.entry)
    }
    for (const verdict of Array.isArray(stage.verdicts) ? stage.verdicts : []) {
      for (const check of Array.isArray(verdict.checks) ? verdict.checks : []) {
        if (text(check?.command) !== '') commands.push(check.command)
      }
    }
  }
  return {
    schema: REPRO_BUNDLE_SCHEMA,
    room: {
      id: delivery.roomId ?? room?.id ?? null,
      name: text(delivery.name) || text(room?.name) || null,
      goal: text(delivery.goal) || text(room?.goal) || null,
    },
    round: {
      completedAt: Number.isFinite(delivery.completedAt) ? delivery.completedAt : null,
      commit: text(delivery.commit) || null,
      workspacePath: text(delivery.workspacePath) || null,
    },
    machine: machineOf(latestGrantOf(stages)),
    policies,
    // 实际加载的技能/MCP 指纹：复现包能回答“这一拍用的是哪一版技能和 MCP 配置”。
    sources,
    // 实际去过的远程主机：和每一拍的 sites 并排，复现包能回答“它到底连过谁”。
    egress,
    outputs,
    // 指纹齐不齐是复现包自己能回答的问题：跳过、超限都写在包里。
    outputsSkipped,
    outputsOmitted,
    outputsComplete: outputsSkipped.length === 0 && outputsOmitted === 0,
    // 检查命令是交回时给的那几条：在交付副本里原样重跑，就是那一刻的验收。
    rerun: {
      where: text(delivery.workspacePath) || null,
      commands: [...new Set(commands)],
    },
  }
}
