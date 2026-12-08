import { createElement as h, useEffect, useState } from 'react'
import { openPath as openTarget } from '../../system.js'
import { dateTimeOf } from '../../view-format.js'
import { errorSuffix } from '../../error-text.js'
import { ChecksLine, uniqueChecksOf } from './checks-view.js'
import { stepLabelAt, stepNumberAt, stepTitleOf } from '../../../../shared/step-label.js'
import { goalCoverageTextOf } from '../../../../shared/goal-coverage.js'
import { CodePanel, IconAction } from '../../primitives.js'
import { DeliveryPreview, kindOf, usePrimaryPreview } from './preview-data.js'
import { ChatIcon } from '../type-icons.js'
import { DownloadIcon } from '../../icons.js'

export { DeliveryPreview }

// 改版影响面：这一版改了什么、落在哪些步骤、几条旧检查作废。没有改版就不占一行。
const traceImpactLine = trace => {
  const changes = Array.isArray(trace?.changes) ? trace.changes.length : 0
  const impact = trace?.impact ?? null
  if (changes === 0 && impact === null) return ''
  const parts = []
  if (changes > 0) parts.push(`本版改了 ${changes} 处`)
  if (Array.isArray(impact?.stages) && impact.stages.length > 0) {
    parts.push(`影响第 ${impact.stages.map(index => index + 1).join('、')} 步`)
  }
  if (Array.isArray(impact?.invalidatedChecks) && impact.invalidatedChecks.length > 0) {
    parts.push(`${impact.invalidatedChecks.length} 条旧检查作废`)
  }
  return parts.join(' · ')
}

const isAbsolutePath = value => value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)
const joinPath = (base, file) => isAbsolutePath(file) ? file : `${base.replace(/\/$/, '')}/${file}`

const FileIcon = () => h('svg', {
  width: 14,
  height: 14,
  viewBox: '0 0 20 20',
  fill: 'none',
  'aria-hidden': 'true',
},
h('path', {
  d: 'M6 2.75h5l3 3v11.5H6z',
  stroke: 'currentColor',
  strokeWidth: 1.4,
  strokeLinejoin: 'round',
}),
h('path', {
  d: 'M11 2.75v3h3',
  stroke: 'currentColor',
  strokeWidth: 1.4,
  strokeLinejoin: 'round',
}))

// 一套图的结果直接摆出来：小图横排，名字放悬停，尺寸交给上面那行验收结论。
function ArtifactThumb({ roomId, artifact, onRead, onOpen }) {
  const [src, setSrc] = useState(null)
  useEffect(() => {
    if (typeof onRead !== 'function') return undefined
    let active = true
    void Promise.resolve(onRead(roomId, artifact.path))
      .then(result => {
        if (active && typeof result?.base64 === 'string' && result.base64 !== '') {
          setSrc(`data:${result.mime ?? 'image/png'};base64,${result.base64}`)
        }
      })
      .catch(() => {})
    return () => { active = false }
  }, [roomId, artifact.path, onRead])
  const label = artifact.relativePath ?? artifact.path
  return h('button', {
    type: 'button',
    className: 'studio-delivery-thumb',
    title: label,
    'aria-label': label,
    onClick: () => onOpen?.(),
  },
  src === null
    ? h('span', { className: 'studio-delivery-thumb-empty', 'aria-hidden': 'true' }, h(FileIcon))
    : h('img', { src, alt: label, loading: 'lazy' }))
}

// 交付是房间的最后一次发言：外壳与聊天结论卡一致，完整明细收在卡内。
export function DeliveryCard({ delivery: goalDelivery, onDiscussChat = null, onKeepPromise = null, onDownload = null, onDownloadRepro = null, onRead = null,
  onRewind = null,
  onContinue = null,
}) {
  const delivery = goalDelivery
  const stages = delivery.stages ?? []
  const verdicts = stages.flatMap(stage => stage.verdicts ?? [])
  // 结果卡只重复最后一轮交付的检查：前面各步在自己的判定卡里已经说过。
  const deliveredStage = [...stages].reverse().find(stage => (stage.verdicts ?? []).length > 0)
    ?? [...stages].reverse().find(stage => (stage.results ?? []).length > 0)
  const deliveredChecks = uniqueChecksOf(deliveredStage?.verdicts ?? [])
  // 最后这一步算不算过：人放行覆盖退回；验收员判过就是过。
  // 只读这一步，不把前面某一步的退回算到结果头上。
  const released = deliveredStage?.released === true
  const deliveredVerdicts = deliveredStage?.verdicts ?? []
  const accepted = released || (typeof deliveredStage?.accepted === 'boolean'
    ? deliveredStage.accepted
    : deliveredVerdicts.length > 0 && deliveredVerdicts.every(verdict => verdict.pass === true))
  // 交付时把“平台能自己判的”和“还要人判断的”分开说；数字只来自契约，不另算一份。
  const acceptance = delivery.acceptance ?? null
  const residualJudgments = Array.isArray(acceptance?.residual) ? acceptance.residual : []
  const acceptanceTotal = Number.isFinite(acceptance?.total)
    ? acceptance.total
    : (Number(acceptance?.machine ?? 0) + Number(acceptance?.judgment ?? residualJudgments.length))
  // 契约强度只读这四个数：几条靠检查、几条只能人判断。
  const acceptanceText = acceptanceTotal === 0
    ? ''
    : `${acceptance?.machine ?? 0} 条可重跑检查 · ${acceptance?.judgment ?? residualJudgments.length} 条只能人判断`
  // 这一轮实际跑在什么限制里：结果卡只说用户能感知的三件事。
  const deliveredResult = (deliveredStage?.results ?? []).at(-1) ?? null
  const deliveredGrant = deliveredResult?.grant ?? null
  const grantGaps = Array.isArray(deliveredGrant?.capabilities?.gaps) ? deliveredGrant.capabilities.gaps : []
  const boundaryText = deliveredGrant === null
    ? ''
    : `运行限制：${[
      deliveredGrant.work === 'read-write' ? '只写这个包' : '只能读',
      deliveredGrant.network === 'none' ? '不出网' : deliveredGrant.network === 'proxy' ? '只走代理' : '可出网',
      ...(grantGaps.length > 0 ? [`${grantGaps.length} 项保护不完整`] : []),
    ].join(' · ')}`
  // 这一回合实际去过的远程主机：平台报上来的事实，不补。
  const usedHosts = [...new Set((Array.isArray(deliveredResult?.egress) ? deliveredResult.egress : [])
    .filter(entry => entry !== null && typeof entry === 'object' && entry.verdict !== 'denied' && typeof entry.host === 'string' && entry.host !== '')
    .map(entry => entry.host))]
  const egressText = usedHosts.length === 0
    ? ''
    : `这轮只连过 ${usedHosts.slice(0, 4).join('、')}${usedHosts.length > 4 ? ` 等 ${usedHosts.length} 个网站` : ''}`
  // 中途真被边界挡过什么：只列平台报上来的拒绝，不补。
  const deliveredDenials = Array.isArray(delivery.denials) ? delivery.denials : []
  // 一个人只算一位；同一验收员的多次判定不能把“几位通过”抬高。
  const byAuthor = list => [...new Map(list.map(verdict => [
    verdict.authorId ?? verdict.id ?? '',
    verdict,
  ])).values()]
  const passedVerdicts = byAuthor(verdicts.filter(verdict => verdict.pass === true))
  const firstVerdict = passedVerdicts.find(verdict => typeof verdict.text === 'string' && verdict.text.trim() !== '') ?? null
  const [openError, setOpenError] = useState(null)
  // 已交付之后人看过才决定退回：要写清改什么，退回才有意义。
  const [rewindOpen, setRewindOpen] = useState(false)
  const [rewindNote, setRewindNote] = useState('')
  const [openNotice, setOpenNotice] = useState(null)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const prDraft = delivery.prDraft ?? null
  const open = async target => {
    try {
      setOpenError(null)
      await openTarget(target)
      setOpenNotice('已打开')
      setTimeout(() => setOpenNotice(null), 2000)
    } catch (error) {
      setOpenError(`没能打开${errorSuffix(error)}`)
    }
  }
  const artifacts = delivery.artifacts ?? []
  const primaryArtifactPath = artifacts[0]?.relativePath ?? artifacts[0]?.path ?? ''
  const artifactLabel = typeof primaryArtifactPath === 'string' && primaryArtifactPath !== ''
    ? `${primaryArtifactPath.split('/').pop()}${artifacts.length > 1 ? ` 等 ${artifacts.length} 个文件` : ''}`
    : ''
  const nameText = artifactLabel || (typeof delivery.name === 'string' ? delivery.name.trim() : '')
  const artifactPaths = new Set(artifacts.map(artifact => artifact.relativePath ?? artifact.path))
  const changedFiles = delivery.changedFiles ?? []
  const otherChangedFiles = changedFiles.filter(file => !artifactPaths.has(file))
  const fileCount = new Set([...artifactPaths, ...changedFiles]).size
  const usage = delivery.usage ?? null
  const micro = usage?.costMicroUsd ?? 0
  const money = micro >= 10_000 ? `$${(micro / 1_000_000).toFixed(2)}` : `$${(micro / 1_000_000).toFixed(4)}`
  const cost = usage === null
    ? ''
    : usage.costStatus === 'unknown'
      // 这一行左边已经写了“费用”，值不再重复这个词。
      ? '未知'
      : usage.costStatus === 'partial' ? `至少 ${money}` : money
  const metrics = fileCount > 0 ? `${fileCount} 个文件` : ''
  // 上一轮只给四组事实；说清差在哪，不让用户自己算。
  const previousText = (() => {
    const previous = delivery.previous
    if (previous === null || previous === undefined) return ''
    const parts = []
    if (previous.status !== null && previous.status !== undefined && previous.status !== 'completed') parts.push('上次没做完')
    if (Number(previous.files) > 0) parts.push(`${previous.files} 个文件`)
    if (Number(previous.reworks) > 0) parts.push(`重做 ${previous.reworks} 次`)
    if (Number(previous.durationMs) > 0) parts.push(`用时 ${Math.max(1, Math.round(previous.durationMs / 60_000))} 分钟`)
    if (previous.costStatus !== 'unknown' && Number(previous.costMicroUsd) > 0) {
      parts.push(`$${(Number(previous.costMicroUsd) / 1_000_000).toFixed(4)}`)
    }
    return parts.join(' · ')
  })()
  const signoff = delivery.independenceLabel ?? ''
  // 平台截的渲染图优先上桌：先看结果，再看文件和规格。
  const preview = usePrimaryPreview(delivery, onRead)
  const primaryArtifact = preview.artifact
  const hasPreview = preview.hasPreview
  const primaryTarget = primaryArtifact === null
    ? null
    : isAbsolutePath(primaryArtifact.path)
      ? primaryArtifact.path
      : delivery.workspacePath ? joinPath(delivery.workspacePath, primaryArtifact.path) : null
  const targetOf = artifact => (
    artifact === null || artifact === undefined
      ? null
      : isAbsolutePath(artifact.path)
        ? artifact.path
        : delivery.workspacePath ? joinPath(delivery.workspacePath, artifact.path) : null
  )
  const imageArtifacts = artifacts.filter(artifact => kindOf(artifact) === 'image')
  const gallery = imageArtifacts.length > 1 ? imageArtifacts.slice(0, 8) : []
  const prDraftNode = prDraft === null ? null : h('div', { className: 'studio-delivery-more-block' },
    h(CodePanel, {
      label: '交付说明',
      text: prDraft.body,
      wrap: true,
      bodyClassName: 'studio-pr-draft-body',
      copyAriaLabel: '复制交付说明',
    }),
    h('div', { className: 'studio-pr-draft-actions' },
      h('span', { className: 'crew-field-hint' }, '不会自动发到远端；确认后再走外部动作。')))
  // 结果卡只说结果；过程、证据、边界和检查都在“详情”里，不再汇总到卡片正面。
  const vision = delivery.vision ?? null
  const unloadedCaveat = vision !== null && vision.unloaded > 0
    ? ` 效果图有 ${vision.unloaded} 个外部资源没有加载，可能缺样式或字体。`
    : ''
  const visionCaveat = vision === null
    ? ''
    : vision.judgedBy === 'human'
      ? `这一步的效果图由你看；验收员只判文字和检查。${unloadedCaveat}`
      : vision.judgedBy === 'mixed'
        ? `机器核对了一部分效果，另一部分由你看。${unloadedCaveat}`
        : vision.missing === true
          ? '这次验收只看了文字，效果图没有核对。'
          : vision.declared === null
            ? '验收员能不能看图还没确认；效果图没有机器核对。'
            : vision.declared === false
              ? '这间房的验收员看不到图，效果图没有核对。'
              : vision.checked === true && vision.seen === false
                ? '验收员这次没有看到效果图，结论只按文字和检查数据。'
                : vision.unloaded > 0
                  ? `效果图有 ${vision.unloaded} 个外部资源没有加载，可能缺样式或字体。`
                  : ''
  const acceptanceNode = acceptanceText === ''
    ? null
    : h('div', { className: 'studio-delivery-audit' },
      h('p', { className: 'studio-delivery-more-title' }, acceptanceText),
      h('ul', null, residualJudgments.map(item => h('li', { key: item.id || item.statement },
        item.why === '' ? item.statement : `${item.statement}：${item.why}`))))
  // 目标覆盖也只占一行：目标里有没有句子没被契约接住，交付时给人看。
  const coverageText = goalCoverageTextOf(delivery.goalCoverage ?? null)
  const coverageNode = coverageText === ''
    ? null
    : h('p', { className: 'studio-delivery-boundary crew-field-hint' }, coverageText)
  const boundaryNode = boundaryText === ''
    ? null
    : h('p', { className: 'studio-delivery-boundary crew-field-hint' }, boundaryText)
  const egressNode = egressText === ''
    ? null
    : h('p', { className: 'studio-delivery-boundary crew-field-hint' }, egressText)
  const denialsNode = deliveredDenials.length === 0
    ? null
    : h('details', { className: 'crew-fold' },
      h('summary', null, `中途被运行限制挡住 ${deliveredDenials.length} 次`),
      h('ul', null, deliveredDenials.map(fact => h('li', { key: fact.id }, fact.text))))
  const gapsNode = grantGaps.length === 0
    ? null
    : h('details', { className: 'crew-fold' },
      h('summary', null, '哪些保护不完整'),
      h('ul', null, grantGaps.map(gap => h('li', { key: gap.id ?? gap.label }, gap.label ?? gap.id))))
  const metricsNode = metrics === '' || hasPreview
    ? null
    : h('p', { className: 'crew-delivery-metrics' }, metrics)
  const verdictNode = firstVerdict === null
    ? null
    : h('details', { className: 'crew-fold studio-delivery-verdict-note' },
      h('summary', null, '验收理由'),
      h('p', { className: 'crew-field-hint' }, `验收：${firstVerdict.text}`))
  return h('div', { className: 'crew-msg-conclusion', 'data-outcome': 'delivery' },
    h('div', { className: 'crew-card crew-conclusion', 'data-settled': 'true', 'aria-label': '结果' },
      h('div', { className: 'crew-card-body' },
        h('div', { className: 'studio-delivery-head' },
          h('span', { className: 'studio-delivery-kicker' }, '结果'),
          delivery.sample === true ? h('span', { className: 'studio-delivery-sample' }, '示例') : null),
        h('h3', { className: 'studio-delivery-name' }, nameText === '' ? '这次做出来的' : nameText),
        h('p', {
          className: 'studio-delivery-status',
          ...((deliveredStage?.verdicts ?? []).length === 0 && released !== true ? {} : { 'data-pass': accepted }),
        }, released
          ? '你放行了这一步'
          : (deliveredStage?.verdicts ?? []).length === 0
            ? '已交付 · 未验收'
            : accepted ? '验收员判通过' : '验收员判退回'),
        visionCaveat === '' ? null : h('p', { className: 'studio-delivery-qualified crew-field-hint' }, visionCaveat),
        gallery.length > 0
          ? h('div', { className: 'studio-delivery-gallery', role: 'group', 'aria-label': '结果图片' },
            gallery.map(artifact => h(ArtifactThumb, {
              key: artifact.path,
              roomId: delivery.roomId,
              artifact,
              onRead,
              onOpen: () => {
                const target = targetOf(artifact)
                if (target !== null) void open(target)
              },
            })),
            imageArtifacts.length > gallery.length
              ? h('span', { className: 'crew-field-hint' }, `还有 ${imageArtifacts.length - gallery.length} 个，在文件夹里`)
              : null)
          : hasPreview
            ? h(DeliveryPreview, preview)
            : primaryArtifact !== null
            ? h('div', { className: 'studio-delivery-file' },
              h('span', { className: 'studio-delivery-file-icon' }, h(FileIcon)),
              h('code', { title: primaryArtifact.relativePath ?? primaryArtifact.path }, primaryArtifact.relativePath ?? primaryArtifact.path),
              primaryTarget === null
                ? null
                : h('button', {
                  type: 'button',
                  className: 'crew-link',
                  onClick: () => void open(primaryTarget),
                }, '打开'))
            : null,
        delivery.workspacePath
          ? h('div', { className: 'studio-delivery-open' },
            h('button', {
              type: 'button',
              className: 'crew-link',
              onClick: () => void open(delivery.workspacePath),
            }, '在文件夹打开'))
          : null,
        openNotice === null ? null : h('p', { className: 'crew-field-hint', role: 'status' }, openNotice),
        openError === null ? null : h('p', { className: 'crew-field-hint', role: 'alert' }, openError),
        h('details', {
          className: 'crew-fold studio-delivery-details',
          open: detailsOpen || undefined,
          onToggle: event => setDetailsOpen(event.currentTarget.open),
        },
          // 详情是卡上的普通折叠，不藏在 hover 才出现的图标后面：复现包在这里。
          h('summary', null, '详情'),
          acceptanceNode,
          coverageNode,
          deliveredChecks.length === 0 ? null : h('div', { className: 'studio-delivery-audit' },
            h('p', { className: 'studio-delivery-more-title' }, '检查'),
            h(ChecksLine, { checks: deliveredChecks })),
          verdictNode,
          boundaryNode,
          egressNode,
          denialsNode,
          gapsNode,
          metricsNode,
          prDraftNode,
          delivery.completedAt || delivery.commit || cost !== '' || delivery.workspacePath || signoff !== '' || previousText !== ''
            ? h('div', { className: 'studio-delivery-detail-meta' },
              delivery.completedAt
                ? h('div', { className: 'crew-kv' }, h('span', null, '完成时间'), h('span', null, dateTimeOf(delivery.completedAt)))
                : null,
              previousText === ''
                ? null
                : h('div', { className: 'crew-kv' }, h('span', null, '上次'), h('span', null, previousText)),
              delivery.commit
                ? h('div', { className: 'crew-kv' }, h('span', null, '版本'), h('code', null, String(delivery.commit).slice(0, 8)))
                : null,
              cost === ''
                ? null
                : h('div', { className: 'crew-kv' }, h('span', null, '费用'), h('span', null, cost)),
              Number(delivery.summary?.durationMs) > 0
                ? h('div', { className: 'crew-kv' }, h('span', null, '用时'), h('span', null, `${Math.max(1, Math.round(delivery.summary.durationMs / 60_000))} 分钟`))

                : null,
              delivery.workspacePath
                ? h('div', { className: 'studio-delivery-row' },
                  h('span', { className: 'studio-delivery-label' }, '位置'),
                  h('code', { title: delivery.workspacePath }, delivery.workspacePath))
                : null,
              delivery.workspacePath && delivery.workspace?.vcs === 'none' && delivery.sourcePath
                ? h('div', { className: 'crew-kv' }, h('span', null, '原目录'), h('code', null, delivery.sourcePath))
                : null,
              signoff === ''
                ? null
                : h('div', { className: 'crew-kv' }, h('span', null, '复核方式'), h('span', null, signoff)))
            : null,
          // 复现包是给排查和复核的 JSON：藏在详情里，不抢结果的位置。
          onDownloadRepro === null
            ? null
            : h('div', { key: 'repro', className: 'studio-delivery-row' },
              h('button', { type: 'button', className: 'crew-link', onClick: onDownloadRepro }, '下载复现包')),
          delivery.artifacts?.length > 0
            ? h('div', { className: 'crew-delivery-artifacts' },
              h('div', { className: 'studio-delivery-file-head' },
                h('b', null, '文件'),
                h('span', null, delivery.artifacts.length)),
              h('ul', null, delivery.artifacts.map(artifact => {
                const content = typeof artifact.content === 'string' && artifact.content !== '' ? artifact.content : null
                const target = isAbsolutePath(artifact.path)
                  ? artifact.path
                  : delivery.workspacePath
                    ? joinPath(delivery.workspacePath, artifact.path)
                    : null
                return h('li', { key: artifact.path, className: 'crew-hover-row' },
                  h('span', { className: 'studio-delivery-file-icon' }, h(FileIcon)),
                  h('code', { title: artifact.path }, artifact.path.split('/').pop() || artifact.path),
                  content !== null
                    ? h('details', { className: 'crew-fold studio-delivery-file-view' },
                      h('summary', { 'aria-label': `查看 ${artifact.path}` }, '查看'),
                      h(CodePanel, {
                        label: artifact.path.split(/[/\\]/).pop() || '内容',
                        text: content,
                        wrap: true,
                        copyAriaLabel: '复制文件内容',
                      }))
                    : target === null
                      ? null
                      : h('div', { className: 'crew-hover-actions' },
                        h('button', {
                          type: 'button',
                          className: 'crew-ghost',
                          'aria-label': `打开 ${artifact.path}`,
                          onClick: () => void open(target),
                        }, '打开')))
              })))
            : null,
          // 合同要求 → 证据 → 判定：交付卡最该被记得的那一层，放在阶段明细之前。
          (Array.isArray(delivery.trace?.clauses) && delivery.trace.clauses.length > 0)
            ? h('div', { className: 'crew-delivery-trace' },
              h('div', { className: 'studio-delivery-file-head' },
                h('b', null, '合同要求'),
                h('span', null, `v${delivery.trace.contractRevision ?? 1}`)),
              traceImpactLine(delivery.trace) === ''
                ? null
                : h('p', { className: 'crew-field-hint' }, traceImpactLine(delivery.trace)),
              ...delivery.trace.clauses.map(clause => {
                // 需求 → 归属步骤 → 结果/判定/检查：展开就能看到这条要求凭什么算做到。
                const owners = (delivery.trace.stages ?? [])
                  .filter(item => (Array.isArray(clause.stages) ? clause.stages : []).includes(item.index))
                return h('details', { key: clause.id, className: 'crew-fold crew-delivery-clause' },
                  h('summary', null,
                    h('div', { className: 'crew-delivery-fact' },
                      h('span', null, clause.id),
                      h('span', null, clause.statement),
                      h('b', { 'data-pass': clause.passed === true }, clause.passed === true ? '已验' : '未验'))),
                  clause.observable
                    ? h('p', { className: 'crew-field-hint' }, `看到：${clause.observable}`)
                    : null,
                  ...owners.map(owner => {
                    const stage = stages.find(item => item.index === owner.index) ?? null
                    const result = stage?.results?.find(item => item.evidenceId === owner.evidenceId) ?? stage?.results?.at(-1) ?? null
                    const verdicts = stage?.verdicts ?? []
                    const checks = uniqueChecksOf(verdicts)
                    const verdictText = verdicts.map(item => item.text).filter(Boolean).join('；')
                    return h('div', { key: owner.index, className: 'crew-delivery-clause-stage' },
                      h('div', { className: 'crew-delivery-fact' },
                        h('span', null, stepLabelAt(stages, owner.index) || '这一步'),
                        h('span', null, stepTitleOf(owner.title ?? stage?.title ?? '')),
                        h('b', { 'data-pass': owner.passed === true }, owner.passed === true ? '已验' : '未验')),
                      result?.resultText
                        ? h('p', { className: 'crew-field-hint' }, result.resultText)
                        : null,
                      ...verdicts.map(verdict => h('div', { key: verdict.id, className: 'crew-delivery-fact' },
                        h('span', null, '验收'),
                        h('span', null, delivery.memberNames?.[verdict.authorId] ?? verdict.authorId),
                        h('b', { 'data-pass': verdict.pass }, verdict.pass ? '通过' : '退回'))),
                      verdictText === '' ? null : h('p', { className: 'crew-field-hint' }, verdictText),
                      checks.length === 0 ? null : h(ChecksLine, { checks }))
                  }))
              }))
            : null,
          h('div', { className: 'crew-delivery-stages' },
            ...stages.map(stage => h('div', { key: stage.index, className: 'crew-delivery-stage' },
              h('div', { className: 'crew-delivery-stage-head' },
                h('span', { className: 'crew-delivery-stage-index' }, stepNumberAt(stages, stage.index) ?? ''),
                h('b', null, stepTitleOf(stage.title)),
                h('span', { className: 'crew-delivery-stage-kind' },
                  Number(stage.passedAt) > Number(stage.activatedAt)
                    ? `用时 ${Math.max(1, Math.round((stage.passedAt - stage.activatedAt) / 60_000))} 分钟`
                    : '已完成')),
              h('div', { className: 'crew-delivery-stage-body' },
                stage.deliverable
                  ? h('p', { className: 'crew-field-hint' }, `交付物：${stage.deliverable}`)
                  : null,
                stage.proof === null || stage.proof === undefined || stage.proof.status === 'missing' || stage.proof.status === 'unsupported'
                  ? null
                  : h('div', { className: 'crew-delivery-fact' },
                    h('span', null, '检查'),
                    h('span', null, stage.proof.entry === undefined || stage.proof.entry === '' ? '交付时带的检查' : stage.proof.entry),
                    h('b', { 'data-pass': stage.proof.status === 'verified' && stage.proof.weak !== true },
                      stage.proof.status !== 'verified'
                        ? '没通过'
                        : stage.proof.weak === true ? '改动前也绿' : '通过')),
                ...(stage.verdicts ?? []).map(verdict => h('div', { key: verdict.id, className: 'crew-delivery-fact' },
                  h('span', null, '验收'),
                  h('span', null, delivery.memberNames?.[verdict.authorId] ?? verdict.authorId),
                  h('b', { 'data-pass': verdict.pass }, verdict.pass ? '通过' : '退回'))),
                stage.changedFiles?.length
                  ? h('details', { className: 'crew-fold' },
                    h('summary', null, `改动文件 ${stage.changedFiles.length}`),
                    h('ul', null, stage.changedFiles.map(file => h('li', { key: file }, h('code', null, file)))))
                  : null)))),
          otherChangedFiles.length > 0
            ? h('details', { className: 'crew-fold crew-delivery-files' },
              h('summary', null, `${artifactPaths.size > 0 ? '其他改动' : '改动文件'} · ${otherChangedFiles.length}`),
              h('ul', null, otherChangedFiles.map(file => h('li', { key: file, className: 'crew-hover-row' },
                h('code', null, file),
                delivery.workspacePath
                  ? h('div', { className: 'crew-hover-actions' },
                    h('button', {
                      type: 'button',
                      className: 'crew-ghost',
                      'aria-label': `打开 ${file}`,
                      onClick: () => void open(joinPath(delivery.workspacePath, file)),
                    }, '打开'))
                  : null))))
            : null,
          )),
      rewindOpen && onRewind !== null
        ? h('div', { className: 'studio-delivery-rewind-form' },
          h('input', {
            type: 'text',
            autoFocus: true,
            value: rewindNote,
            placeholder: '要改什么？',
            'aria-label': '要改什么',
            onChange: event => setRewindNote(event.currentTarget.value),
          }),
          h('button', {
            type: 'button',
            className: 'crew-link',
            disabled: rewindNote.trim() === '',
            onClick: () => { onRewind(rewindNote.trim()); setRewindOpen(false); setRewindNote('') },
          }, '退回这一步'))
        : null,
      h('div', { className: 'crew-card-foot crew-delivery-foot' },
        h('div', { className: 'crew-delivery-actions crew-delivery-actions-visible' },
          onContinue === null
            ? null
            : h('button', {
              type: 'button',
              className: 'crew-link studio-delivery-continue',
              onClick: onContinue,
            }, '接着做'),
          onRewind === null
            ? null
            : h('button', {
              type: 'button',
              className: 'crew-link studio-delivery-rewind',
              onClick: () => setRewindOpen(value => !value),
            }, '退回重做'),
          onKeepPromise === null
            ? null
            : h('button', {
              type: 'button',
              className: 'crew-link studio-delivery-keep',
              onClick: onKeepPromise,
            }, '以后每周也这样')),
        h('div', { className: 'crew-hover-actions crew-delivery-actions' },
          onDownload === null
            ? null
            : h(IconAction, { icon: DownloadIcon, label: '下载交付记录', onClick: onDownload }),
          onDiscussChat === null
            ? null
            : h(IconAction, { icon: ChatIcon, label: '聊一聊这次成果', onClick: onDiscussChat }))))
  )
}
