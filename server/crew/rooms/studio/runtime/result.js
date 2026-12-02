import { evidenceView } from '../../../evidence.js'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { systemNotice } from '../../../notices.js'
import { appendFriction, frictionEntry, FRICTION_KIND } from '../../../friction.js'
import { verifierIds } from '../../../room-members.js'
import { memberDisplayName } from '../../../members/labels.js'
import { repoPathOf } from './turn-utils.js'
import { workspaceOf } from './workspace.js'
import { runProof } from '../delivery/proof-runner.js'
import { addedFilesOf, allowedFilesFor, filesOutsidePackage, grantsOf, reservedFilesFor, withGrants } from '../delivery/write-boundary.js'
import { missingSubmittedFilesOf } from '../delivery/missing-files.js'
import { reworkFloor } from '../../../../../shared/attempt.js'
import { PROOF_DIR, PROOF_FILE } from '../../../../../shared/proof.js'
import { BLOCKED_REASON } from '../../../../../shared/states.js'

// 执行官交回一步的结果：平台只负责把候选提交、diff 和文件清单固定下来，
// 再把结果交给验收员。怎么验证、验什么，由验收员按房间目标自己决定。
const changedSinceManifest = (before, current) => {
  const old = new Map((Array.isArray(before) ? before : []).map(item => [item.path, item.sha256]))
  const now = new Map((Array.isArray(current) ? current : []).map(item => [item.path, item.sha256]))
  const changed = []
  for (const [path, sha] of now) {
    if (old.get(path) !== sha) changed.push(path)
  }
  for (const path of old.keys()) {
    if (!now.has(path)) changed.push(path)
  }
  return [...new Set(changed)]
}

// 写边界的唯一入口：回合结束后把工作包之外的改动退回去，并留下一条房间消息。
// 单人和并行都用这一份——并行经理以前漏掉了这一步，两个执行官各自写出了整份交付。
const proofTextOf = ({ repoPath, filePort }) => {
  const texts = []
  try { texts.push(String(filePort.read(join(repoPath, PROOF_FILE)))) } catch {}
  try {
    for (const name of filePort.list(join(repoPath, PROOF_DIR))) {
      if (!String(name).endsWith('.json')) continue
      try { texts.push(String(filePort.read(join(repoPath, PROOF_DIR, name)))) } catch {}
    }
  } catch {}
  return texts.join('\n')
}

export const enforceWriteBoundary = async ({ store, roomId, room, stage, stageIndex, memberId, repoPath, provider, filePort, scope = [] }) => {
  if (repoPath === null || repoPath === undefined || repoPath === '') return null
  // 执行官在回合里当场申请过的文件，和包一样算数：放行只有一份，记在轮次上。
  const allowed = withGrants(
    allowedFilesFor({ room, stage, memberId, root: repoPath, scope }),
    grantsOf({ room, stageIndex, memberId }),
  )
  if (allowed === null) return null
  // 别的包认领的文件：辅助目录放行也不能碰，否则两个分支会在同一路径上撞车。
  const reserved = reservedFilesFor({ room, stage, memberId, root: repoPath, scope })
  // 证明可能写在根目录，也可能按包写在 lodge-proof/<n>.json；两种都要读，
  // 否则并行阶段的辅助脚本会被当成包外改动退掉。
  const proofText = proofTextOf({ repoPath, filePort })
  if (provider.capabilities().vcs === 'git' && typeof provider.revertPaths === 'function') {
    let dirty = { files: [], status: '' }
    try {
      dirty = await provider.changes({ path: repoPath })
    } catch {}
    if (dirty?.unread === true) {
      // 读不到改动就无法判断有没有越界：不猜、不放行，这一步先不算完成。
      store.appendMessage(roomId, { kind: 'system', text: '读不到工作副本里的改动；这一步先不算完成，稍后再试。' })
      const blocked = store.updateRound(roomId, current => {
        current.blocked = { stage: stageIndex, reason: BLOCKED_REASON.boundary, source: 'unread', at: Date.now() }
        return { events: [{ type: 'stage.blocked', payload: { stage: stageIndex, reason: 'boundary', source: 'unread' } }] }
      })
      if (blocked !== null) emit?.('room', blocked)
      return { files: [], reverted: [], unread: true }
    }
    const outside = filesOutsidePackage({
      files: dirty.files ?? [],
      allowed,
      added: addedFilesOf(dirty.status),
      proofText,
      reserved,
    })
    if (outside.length === 0) return null
    const reverted = provider.revertPaths({ path: repoPath, files: outside })
    const outOfBounds = {
      files: outside.slice(0, 50),
      reverted: Array.isArray(reverted.reverted) ? reverted.reverted.slice(0, 50) : [],
    }
    // 别人的证明分片也按越界算，但提示不能指向“辅助脚本”：这里的修法是写自己那份。
    const foreignProofs = outside.filter(file => file.startsWith(`${PROOF_DIR}/`))
    const onlyForeignProofs = foreignProofs.length === outside.length && foreignProofs.length > 0
    store.appendMessage(roomId, {
      kind: 'system',
      text: outOfBounds.reverted.length > 0
        ? onlyForeignProofs
          ? `这一步写了别的包的证明分片，已退回：${outOfBounds.files.slice(0, 5).join('、')}。每份分片只归对应的执行官写。`
          : `这一步改了这一步之外的文件，已退回：${outOfBounds.files.slice(0, 5).join('、')}。新加的辅助脚本要在证明里点名，或放在证明入口所在的目录。`
        : `这一步改了这一步之外的文件：${outOfBounds.files.slice(0, 5).join('、')}；没有退回，请验收时核对。`,
    })
    return outOfBounds
  }
  if (provider.capabilities().vcs !== 'git' && typeof provider.manifest === 'function' &&
    Array.isArray(room.stageBaseManifests?.[stageIndex])) {
    // 非 git 工作区没有可回退的版本：用阶段起点的文件清单算包外改动，交给门禁拦。
    let current = []
    try {
      current = provider.manifest({ path: repoPath })
    } catch {}
    const base = room.stageBaseManifests[stageIndex]
    const outside = filesOutsidePackage({
      files: changedSinceManifest(base, current),
      allowed,
      added: current.map(file => file.path).filter(path => !base.some(old => old.path === path)),
      proofText,
      reserved,
    })
    if (outside.length === 0) return null
    store.appendMessage(roomId, {
      kind: 'system',
      text: `这一步改了这一步之外的文件：${outside.slice(0, 5).join('、')}；这个工作区不能自动退回，验收前要处理。`,
    })
    return { files: outside.slice(0, 50), reverted: [] }
  }
  return null
}

export const createResultMarker = ({ store, roomId, review, markProgress, filePort, retryStage = null }) => {
  const seen = new Set()

  const collect = async (room, repoPath, stageIndex, candidate, head, baseline) => {
    if (repoPath === null) return { files: [], diff: '', status: '' }
    const provider = workspaceOf(room)
    let files = []
    let diff = ''
    let status = ''
    try {
      const dirty = await provider.changes({ path: repoPath })
      files = dirty.files ?? []
      diff = dirty.diff ?? ''
      status = dirty.status ?? ''
    } catch {}
    if (files.length === 0 && baseline !== null && typeof provider.rangeChanges === 'function') {
      try {
        const range = await provider.rangeChanges({ path: repoPath, base: baseline })
        files = range.files ?? []
        diff = range.diff ?? ''
      } catch {}
    }
    if (files.length === 0 && typeof provider.filesInCommit === 'function') {
      const commit = candidate ?? (head !== baseline ? head : null)
      if (typeof commit === 'string' && commit !== '') files = provider.filesInCommit({ path: repoPath, commit }) ?? []
    }
    return { files, diff, status }
  }

  const markResultReady = async (room, stageIndex, turnId, worked, resultText = '', memberId = '', grant = null, { scope = [], egress = null } = {}) => {
    // 被写/读边界拦停的回合不算交付结果：平台没有接受它，也不能把它送去复核。
    if (room.blocked?.stage === stageIndex
      && (room.blocked.reason === 'boundary' || room.blocked.reason === 'read-boundary')) return
    const key = `${stageIndex}:${turnId}`
    if (seen.has(key)) return
    seen.add(key)
    const provider = workspaceOf(room)
    const repoPath = repoPathOf(room, memberId)
    const stage = room.stages?.[stageIndex] ?? null
    // 回合结束后先退回工作包之外的改动，再做候选提交：越界内容不能混进这次交付。
    const outOfBounds = await enforceWriteBoundary({ store, roomId, room, stage, stageIndex, memberId, repoPath, provider, filePort, scope })
    // 读不到改动：边界已经把人叫停了，这里也不能继续把“结果已经好了”送去复核。
    if (outOfBounds?.unread === true) return
    if (Array.isArray(outOfBounds) && outOfBounds.length > 0) {
      // 写边界也被记进摩擦账本：谁、哪一步、改了哪些包外的文件。
      store.updateRound?.(roomId, current => {
        current.frictions = appendFriction(current.frictions, frictionEntry({
          stage: stageIndex,
          memberId: memberId ?? '',
          kind: FRICTION_KIND.writeBoundary,
          detail: outOfBounds.join('、'),
        }))
        return { events: [] }
      })
    }
    let candidate = null
    try {
      if (repoPath !== null && provider.capabilities().candidate === true) {
        candidate = provider.submit({ path: repoPath, turnId, name: room.name })
        if (candidate !== null) store.appendEvent(roomId, 'room.candidate', { stage: stageIndex, turnId, commit: candidate })
      }
    } catch (error) {
      systemNotice({ store, roomId, text: '这一步的结果没能固定下来；待处理。', error })
      // 结果没固定住就没有可复核的那一份：送审只会让验收员看到空副本，再白退一轮。
      // 停在可读的原因上，等重试或退回；这一步不记录结果、也不发起复核。
      store.updateRound?.(roomId, current => {
        if (!Array.isArray(current.stages) || current.stages[stageIndex] === undefined) return null
        current.blocked = { stage: stageIndex, reason: BLOCKED_REASON.unfixed, memberId, at: Date.now() }
        return { events: [{ type: 'stage.blocked', payload: { stage: stageIndex, reason: BLOCKED_REASON.unfixed } }] }
      })
      return
    }
    let head = null
    if (repoPath !== null && typeof provider.head === 'function') {
      try {
        head = provider.head({ path: repoPath })
      } catch (error) {
        // 工作副本被删/移走时，git 会直接抛；不能让它把 Lodge 进程带走。
        systemNotice({ store, roomId, text: '这一步的工作副本不见了；房间先停在这里，检查工作区后再继续。', error })
        return
      }
    }
    const acceptedRef = candidate ?? head
    const baseline = room.stageBases?.[stageIndex] ?? room.startHead ?? null
    const { files, diff, status } = await collect(room, repoPath, stageIndex, candidate, head, baseline)
    // 执行官自己 commit 过时，工作区是干净的；写边界只看脏文件会被绕开。
    // 这里按“候选/HEAD 对基线”的改动再核一次，包外的照样记成事实，交给验收拦。
    let committedOutOfBounds = null
    const allowedCommitted = withGrants(
      allowedFilesFor({ room, stage, memberId, root: repoPath, scope }),
      grantsOf({ room, stageIndex, memberId }),
    )
    if (allowedCommitted !== null && files.length > 0) {
      const outsideCommitted = filesOutsidePackage({
        files,
        allowed: allowedCommitted,
        added: addedFilesOf(status),
        proofText: proofTextOf({ repoPath, filePort }),
        reserved: reservedFilesFor({ room, stage, memberId, root: repoPath, scope }),
      })
      if (outsideCommitted.length > 0) {
        committedOutOfBounds = { files: outsideCommitted.slice(0, 50), reverted: [] }
        store.appendMessage(roomId, {
          kind: 'system',
          text: `提交里包含工作包之外的改动：${outsideCommitted.slice(0, 5).join('、')}；先把它们退回，再交回。`,
        })
      }
    }
    const missingSubmittedFiles = missingSubmittedFilesOf({ submitted: worked?.files, checks: worked?.checks, files })
    // 复现包要能核对“交回来的就是这份内容”：每个交付文件一个内容指纹。
    // 读不到、太大或超过上限都要记下来，不能悄悄少一个——否则复现包假装自己齐全。
    const outputs = []
    const outputsSkipped = []
    const OUTPUT_LIMIT = 200
    const fileList = [...new Set(Array.isArray(files) ? files : [])]
    const outputsOmitted = repoPath === null ? 0 : Math.max(0, fileList.length - OUTPUT_LIMIT)
    if (repoPath !== null) {
      for (const file of fileList.slice(0, OUTPUT_LIMIT)) {
        let content
        try {
          content = filePort.read(join(repoPath, file))
        } catch {
          outputsSkipped.push({ path: file, reason: 'unreadable' })
          continue
        }
        if (!Buffer.isBuffer(content) || content.length > 8 * 1024 * 1024) {
          outputsSkipped.push({ path: file, reason: 'too-large' })
          continue
        }
        outputs.push({ path: file, bytes: content.length, sha256: createHash('sha256').update(content).digest('hex') })
      }
    }
    // 交回之后先由平台自己跑一遍证明：红了就不再往验收员那里送，直接把失败输出交回执行官。
    // 这是从 Claude Code / Codex 借的循环——测试红了立刻回灌，而不是下一轮再从活。
    const messages = store.readMessages(roomId)
    const floor = reworkFloor(messages, stageIndex)
    // 交付自带的证明由平台跑，不靠执行方或验收员复述；同时在阶段起点跑一次，
    // 行为要变的步骤如果在旧版本也绿，这条证明就没有绑定这次改动。
    // 证明只回答“能不能重跑”，不对账契约要求；要求覆盖由验收员的复核负责。
    const proofRun = await runProof({
      room: { ...room, repoPath },
      ref: acceptedRef,
      baseRef: baseline,
      behavior: stage?.behavior === 'preserve' ? 'preserve' : 'change',
    })

    // 自检失败先交回执行官一次：同一拍、同一阶段只回灌一次，用完才进入复核或停下。
    const selfCheckKey = `${stageIndex}:${floor}`
    const selfCheckUsed = Number(room.selfCheckRetries?.[selfCheckKey] ?? 0)
    const proofFixable = proofRun.status === 'failed' || proofRun.status === 'invalid' ||
      (proofRun.status === 'missing' && typeof room.repoPath === 'string' && room.repoPath !== '')
    if (
      proofFixable &&
      room.demo !== true &&
      memberId !== '' &&
      typeof retryStage === 'function' &&
      selfCheckUsed < 1
    ) {
      const failedEntry = (proofRun.entries ?? []).find(item => item.status !== 'verified') ?? null
      const failedStep = (proofRun.steps ?? []).find(item => item.status !== 'verified') ?? null
      const command = failedEntry?.entry ?? failedStep?.run ?? proofRun.entry ?? ''
      const exit = failedEntry?.exit ?? failedStep?.exit ?? null
      const tailText = String(failedEntry?.output ?? failedStep?.output ?? proofRun.output ?? '').slice(-1500)
      const member = memberDisplayName(room, memberId)
      const label = proofRun.status === 'missing'
        ? '没有可重跑的证明'
        : proofRun.status === 'invalid'
          ? '证明文件格式不对'
          : command === '' ? '证明没跑绿' : command.length > 120 ? `${command.slice(0, 120)}…` : command
      store.updateRound?.(roomId, current => {
        current.selfCheckRetries = {
          ...(current.selfCheckRetries ?? {}),
          [selfCheckKey]: (current.selfCheckRetries?.[selfCheckKey] ?? 0) + 1,
        }
        return { events: [{ type: 'stage.self_check', payload: { stage: stageIndex, memberId, status: proofRun.status } }] }
      })
      const notice = store.appendMessage(roomId, {
        kind: 'system',
        text: `平台的独立自检没通过（${label}）；已经把原因交回${member}，先修再交。`,
        meta: { kind: 'self_check', stage: stageIndex, command, exit },
      })
      const note = [
        proofRun.status === 'missing'
          ? '平台的独立自检没通过：交付里没有 lodge-proof.json，平台没有可重跑的证明。按交付要求写一份，再重新交回。'
          : '平台的独立自检没通过：这条命令是交付里自己声明的证明，平台在干净副本里原样跑了一遍。',
        ...(command === '' ? [] : [`命令：${command}`]),
        ...(exit === null ? [] : [`退出码：${exit}`]),
        ...(proofRun.error === undefined ? [] : [`原因：${proofRun.error}`]),
        ...(tailText.trim() === '' ? [] : [`输出尾部：\n${tailText}`]),
        '先让这条命令通过，再重新交回；不要改弱证明、删检查或绕过它。',
      ].join('\n')
      try {
        await retryStage(store.readRoom(roomId), stageIndex, {
          only: [memberId],
          rework: false,
          note,
          beat: { message: notice.id },
        })
        return
      } catch (error) {
        // 交不回去就按原路送复核，不能把这一份结果吞掉。
        systemNotice({ store, roomId, text: '自检失败后没能把活交回执行官；待处理。', error })
      }
    }
    // 同一 HEAD 上没有新结果时不重复送审；重做后的同一结果仍要重新送审。
    const prior = evidenceView(messages).resultForStage(stageIndex)
    const afterRework = prior !== undefined && (prior.seq ?? 0) > floor
    const covered = afterRework ? (prior?.meta?.candidate ?? prior?.meta?.head ?? null) : null
    // 这一拍的复核如果是退回、又没有重做账（规划师改了契约、执行官补了检查）：
    // 同一份结果要按新判据重新复核，不能当成“同一 HEAD 不再送审”。
    const lastVerdict = [...messages].reverse().find(message => (
      message.kind === 'verdict' &&
      (message.meta?.stage ?? 0) === stageIndex &&
      (message.seq ?? 0) > floor
    ))
    const recheck = lastVerdict !== undefined && lastVerdict.meta?.pass !== true
    // 退回之后的一次空回合（没调工具、没产出、HEAD 没变）不能把正在进行的复核重开一遍。
    if (recheck && !worked && covered !== null && covered === acceptedRef) return
    if (afterRework) {
      if (!recheck && covered !== null && acceptedRef !== null && covered === acceptedRef) {
        // 同一份结果已经真的送过复核，才算覆盖：复核入口退回（没认领、没检查）时交接没发生，
        // 执行官补齐后再交同一份结果，复核必须重新发起。
        const requested = messages.some(message => (
          message.meta?.kind === 'handoff' &&
          message.meta?.reason === 'review' &&
          (message.seq ?? 0) > (prior?.seq ?? 0)
        ))
        if (requested) return
      }
      if (!worked && covered === null) return
    }

    const parallel = room.orchestration === 'parallel' ||
      (Array.isArray(stage?.assignees) && stage.assignees.length > 1)
    const hasVerifier = verifierIds(room).length > 0
    store.appendMessage(roomId, {
      kind: 'evidence',
      authorId: 'system',
      text: hasVerifier ? '结果已经好了。' : '结果已经好了。',
      meta: {
        kind: 'result',
        stage: stageIndex,
        turnId,
        candidate,
        head: typeof acceptedRef === 'string' && acceptedRef !== '' ? acceptedRef : null,
        files,
        changedFiles: files,
        diff,
        status,
        proof: proofRun,
        // 检查来自交付里的证明清单（平台读、平台跑），不是执行官的提交；复核与未覆盖判断都读这一份。
        ...(Array.isArray(proofRun.outcomeChecks) && proofRun.outcomeChecks.length > 0 ? { checks: proofRun.outcomeChecks } : {}),
        ...(missingSubmittedFiles.length === 0 ? {} : { missingSubmittedFiles }),
        ...(outOfBounds === null && committedOutOfBounds === null
          ? {}
          : {
            outOfBounds: {
              files: [...new Set([...(outOfBounds?.files ?? []), ...(committedOutOfBounds?.files ?? [])])].slice(0, 50),
              reverted: Array.isArray(outOfBounds?.reverted) ? outOfBounds.reverted.slice(0, 50) : [],
            },
          }),
        ...(typeof resultText === 'string' && resultText.trim() !== '' ? { resultText: resultText.slice(0, 4000) } : {}),
        repoPath,
        simulated: false,
        capturedAt: new Date().toISOString(),
        // 这份结果是不是已经由平台送审：并行路径不送，等合并后再统一送。
        reviewRequested: !parallel && hasVerifier,
        // 这一回合实际去过的远程主机（平台事实）：复现包拿它对账“声明 vs 实际”。
        ...(Array.isArray(egress) && egress.length > 0 ? { egress } : {}),
        // 这一步实际跑在什么边界里：平台自己的事实，复核员看得到。
        ...(grant === null || grant === undefined ? {} : { grant }),
        // 交付内容的指纹：复现包按它对账“拿到的就是当时交的”。
        ...(outputs.length === 0 ? {} : { outputs }),
        ...(outputsSkipped.length === 0 ? {} : { outputsSkipped }),
        ...(outputsOmitted === 0 ? {} : { outputsOmitted }),
      },
    })
    markProgress()
    // 并行时每个执行官只交自己那一份；等合并后的集成证据再统一复核，避免半成品先送审。
    if (!hasVerifier || parallel) return
    try {
      await review.request(stageIndex, recheck ? { recheck: true } : {})
    } catch (error) {
      // 平台自己没把复核发出去：当场把这一步标成等人，别让房间继续显示“进行中”。
      store.updateRound(roomId, current => {
        if (current.blocked?.stage === stageIndex && current.blocked?.reason === BLOCKED_REASON['review-start']) return null
        current.blocked = { stage: stageIndex, reason: BLOCKED_REASON['review-start'], at: Date.now() }
        return { events: [{ type: 'stage.blocked', payload: { stage: stageIndex, reason: BLOCKED_REASON['review-start'] } }] }
      })
      systemNotice({ store, roomId, text: '结果已经好了，但没能叫验收员来看；待处理。', error })
    }
  }

  return { markResultReady }
}
