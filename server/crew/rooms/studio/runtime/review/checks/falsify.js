import { INTERNAL_PROMPT_MARKER } from '../../../../../internal-prompts.js'
import { sanitizeUntrusted } from '../../../../../../../shared/untrusted-text.js'
import { vcsStateCommandOf } from '../../../../../../../shared/proof-manifest.js'
import { memberDisplayName } from '../../../../../members/labels.js'
import { workspaceOf } from '../../../runtime/workspace.js'
import { recordCheckReceipt } from '../../../checks/receipt.js'

// 平台跑命令的三种结果分开说：跑红是反例，超时/执行失败只是“没跑成”。
export const runLabelOf = run => (
  run?.status === 'timeout' ? '超时'
    : run?.status === 'error' ? '执行失败'
      : run?.status === 'missing' ? '没写命令'
        : run?.status === 'passed' ? '通过'
          : `退出 ${run?.exit}`
)

// 平台跑出来的原始事实要一起给：只看“退出 2”，验收员会去猜是不是引号被吃掉了
// （真房就猜了一次，白换了一条本来没问题的命令）。命令、退出、输出尾部一起给，谁都能复现。
const runFactOf = run => {
  const text = typeof run?.output === 'string' ? run.output.trim() : ''
  const tail = text === '' ? '' : `\n  ${sanitizeUntrusted(text.slice(-400), 400).replace(/\n/g, '\n  ')}`
  return tail
}

// 每一个 PASS 都要有反例尝试：平台在复核副本和改动前的版本上各跑一次，两次结果都记进证据。
// 只有“在交付上跑红”是平台认的事实：
//   第一次红先交回验收员（它可能是在故意测坏输入，命令写反了）；
//   同一拍第二次仍然红，才按平台跑出来的事实拒收。
export const falsifyCheck = async ({ pending, judgment, room, memberId, store, roomId, runCommand }) => {
  if (judgment.decision !== 'pass') return null
  const attempts = Array.isArray(judgment.falsify) ? judgment.falsify : []
  const name = memberDisplayName(room, memberId)
  const current = store.readRoom(roomId) ?? room
  const preserve = current.stages?.[pending.stage]?.behavior === 'preserve'
  if (attempts.length === 0) {
    return {
      flag: 'falsifyNudged',
      nudge: [
        'PASS 必须带至少一条反例尝试。',
        preserve
          ? '在 submit_verdict 的 falsify 里写一条能撞被保留行为的 command；工具不可用时写进文本 json 的 falsify。平台会在复核副本和改动前各跑一次、两次结果都记进证据；交付上跑红是反例，两边都绿才是这一步要的结果。'
          : '在 submit_verdict 的 falsify 里写一条能撞这次交付行为的 command；工具不可用时写进文本 json 的 falsify。平台会在复核副本和改动前各跑一次、两次结果都记进证据；在交付上跑红就是找到反例。命令可以自己构造两边状态，那样两边都绿也没问题，在 note 里写清你看到了什么。',
        '跑红就说明找到了反例，应判不通过。',
        INTERNAL_PROMPT_MARKER,
      ].join('\n'),
      expire: `${name} 的判定没有反例尝试，这一轮仍未通过。`,
    }
  }
  // 超长的命令被截断后不是同一条命令：平台不跑半条，交回时请验收员写短或调交付里的脚本。
  const tooLong = attempts.filter(attempt => attempt.tooLong === true)
  // 反例命令也只看内容和行为：交付的改动已经提交，git status/diff/log 在复核副本上读不到它，
  // 跑绿跑红都只是命令的姿势，不是反例。清单门口拒同一类命令，这里也不跑。
  const stateful = attempts.filter(attempt => vcsStateCommandOf(attempt.command) !== '')
  const runnable = attempts.filter(attempt => attempt.tooLong !== true && vcsStateCommandOf(attempt.command) === '')
  if (runnable.length === 0 && tooLong.length > 0) {
    if (pending.falsifyTooLongNudged !== true) {
      return {
        flag: 'falsifyTooLongNudged',
        nudge: [
          '你的反例命令超过了 500 字：截断后就不是同一条命令，平台没有跑它。',
          '把它压缩到 500 字以内，或者调用交付里的脚本（例如 `node tools/check.mjs`）。',
          INTERNAL_PROMPT_MARKER,
        ].join('\n'),
        expire: `${name} 的反例命令太长，平台跑不了，这一轮仍未通过。`,
      }
    }
    return { replace: { ...judgment, falsifyRuns: [], falsifyUnverified: true } }
  }
  if (runnable.length === 0) {
    if (pending.falsifyVcsNudged !== true) {
      return {
        flag: 'falsifyVcsNudged',
        nudge: [
          '你的反例命令在看工作区状态（git status/diff/log）：交付的改动已经提交，它们在复核副本上读不到这次改动。',
          '换成看内容和行为的命令（读文件、比字节、跑一次就能结束的检查）。',
          INTERNAL_PROMPT_MARKER,
        ].join('\n'),
        expire: `${name} 的反例命令一直在看工作区状态，这一轮仍未通过。`,
      }
    }
    return { replace: { ...effective, falsifyRuns: [], falsifyUnverified: true } }
  }
  const effective = {
    ...judgment,
    ...(tooLong.length === 0 ? {} : { falsifyTooLong: tooLong.length }),
    ...(stateful.length === 0 ? {} : { falsifyIgnored: stateful.map(attempt => attempt.command) }),
  }
  const copy = room.worktrees?.[pending.verifier]
  const workspace = workspaceOf(current)
  const baseRef = current.stageBases?.[pending.stage] ?? current.startHead ?? null
  // 普通目录的 isolatedCopy 不认 ref；拿当前副本当 baseline 会把反例误判成两边都绿。
  const supportsBaseRef = workspace.capabilities?.().vcs === 'git'
  let baseCopy = null
  try {
    if (supportsBaseRef && typeof baseRef === 'string' && baseRef !== '' && typeof workspace.isolatedCopy === 'function') {
      baseCopy = workspace.isolatedCopy({ source: current.repoPath, ref: baseRef })
    }
  } catch {
    baseCopy = null
  }
  try {
    const runs = await Promise.all(runnable.map(async attempt => ({
      ...attempt,
      run: await runCommand({ cwd: copy, command: attempt.command }),
      base: baseCopy === null ? null : await runCommand({ cwd: baseCopy.path, command: attempt.command }),
    })))
    // 平台跑的反例和基线各写一张收据；receiptId 跟着 falsifyRuns 进判定。
    const attachReceipt = ({ run, command, origin, baselineStatus }) => {
      if (run === null || typeof run !== 'object') return run
      if (typeof pending.taskContentHash !== 'string' || pending.taskContentHash === '') return run
      const receipt = recordCheckReceipt({
        store,
        roomId,
        task: { taskContentHash: pending.taskContentHash },
        deliveryId: pending.evidenceId ?? null,
        grant: pending.grant ?? null,
        artifactSetHash: pending.artifactSetHash ?? null,
        artifactCount: pending.artifactCount ?? null,
        check: {
          origin,
          command,
          status: run.status,
          exit: run.exit,
          durationMs: run.durationMs,
          stdout: run.stdout,
          output: run.output,
          baseline: baselineStatus,
          mutation: 'unknown',
        },
      })
      return { ...run, receiptId: receipt.id }
    }
    for (const item of runs) {
      item.run = attachReceipt({
        run: item.run,
        command: item.command,
        origin: 'verifier',
        baselineStatus: item.base?.status ?? 'unknown',
      })
      if (item.base !== null && item.base !== undefined) {
        item.base = attachReceipt({
          run: item.base,
          command: item.command,
          origin: 'probe',
          baselineStatus: item.base.status,
        })
      }
    }
    // 跑红（命令跑完、非零退出）才是反例；超时、执行端口出错只是“没跑成”，
    // 不能拿平台的一次没跑完去否决交付。
    const failed = runs.filter(item => item.run.status === 'failed')
    // 执行端口没起来（403、边界拒绝、端口挂了）：平台没跑成，不是验收员的命令写得不对。
    // 不催、不改判，只把这条平台事实记进证据——冤枉一次会让验收员整轮重做。
    const blocked = runs.filter(item => item.run.status === 'error')
    if (blocked.length > 0) {
      return {
        replace: {
          ...effective,
          falsifyRuns: runs,
          falsifyUnverified: true,
          falsifyPlatformError: sanitizeUntrusted(String(blocked[0].run.output ?? '').slice(0, 300), 300),
        },
      }
    }
    const unrun = runs.filter(item => item.run.status !== 'passed' && item.run.status !== 'failed')
    if (failed.length > 0 && pending.falsifyRedNudged !== true) {
      return {
        flag: 'falsifyRedNudged',
        nudge: [
          '你的反例命令在交付上跑红了：',
          ...failed.slice(0, 3).map(item => `- ${sanitizeUntrusted(item.command, 300)}（${runLabelOf(item.run)}）${runFactOf(item.run)}`),
          '如果你是在故意测「坏输入要被抓住」（期待非零退出），把断言反过来写成通过条件，例如 `node check.mjs; test $? -ne 0`；',
          '如果交付真的坏了，请判不通过，并在 reason 里写清复现。',
          INTERNAL_PROMPT_MARKER,
        ].join('\n'),
        expire: `${name} 的反例在交付上仍跑红，这一轮仍未通过。`,
      }
    }
    if (failed.length > 0) {
      return {
        replace: {
          ...effective,
          decision: 'reject',
          platformRejected: 'falsify',
          reason: `验收员的反例在交付上跑红：${failed.slice(0, 3).map(item => `${sanitizeUntrusted(item.command, 200)}（${runLabelOf(item.run)}）${runFactOf(item.run)}`).join('；')}`,
          falsifyRuns: runs,
        },
      }
    }
    if (unrun.length > 0) {
      // 第一次先让验收员换一条能在时限内跑完的检查；第二次仍然没跑成，就照实收下判定，
      // 把“反例没跑成”记进证据，不用一次超时去否定交付。
      if (pending.falsifyUnrunNudged !== true) {
        return {
          flag: 'falsifyUnrunNudged',
          nudge: [
            '你的反例命令没有在时限内跑完（或执行端口没起来），这不算找到反例。',
            ...unrun.slice(0, 3).map(item => `- ${sanitizeUntrusted(item.command, 300)}（${runLabelOf(item.run)}）${runFactOf(item.run)}`),
            '换一条能在时限内跑完的检查；或者把它改成对交付内容的正向核对（读文件、比字节、跑一次就能结束）。',
            INTERNAL_PROMPT_MARKER,
          ].join('\n'),
          expire: `${name} 的反例命令一直没跑成，这一轮仍未通过。`,
        }
      }
      return { replace: { ...effective, falsifyRuns: runs, falsifyUnverified: true } }
    }
    // 改动前的结果照记不误，但不据此否决：命令可以自己构造两边状态，
    // 改动前就红也可能只是命令写错了。平台只认“在交付上跑红”。
    return { replace: { ...effective, falsifyRuns: runs } }
  } finally {
    if (baseCopy !== null) {
      try { workspaceOf(current).removeIsolatedCopy({ source: current.repoPath, copy: baseCopy }) } catch {}
    }
  }
}
