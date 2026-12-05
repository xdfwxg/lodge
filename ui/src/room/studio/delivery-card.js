import { createElement as h, useEffect, useState } from 'react'
import { Markdown } from '../../message-cards.js'
import { openPath as openTarget } from '../../system.js'
import { dateTimeOf } from '../../view-format.js'
import { errorSuffix } from '../../error-text.js'
import { artifactKindOf } from '../../../../shared/artifact.js'
import { ChecksLine, uniqueChecksOf } from './checks-view.js'
import { stripAttachmentTags } from '../../../../shared/attachments.js'
import { stepLabelAt, stepNumberAt, stepTitleOf } from '../../../../shared/step-label.js'
import { IconAction } from '../../primitives.js'
import { ChatIcon } from '../type-icons.js'
import { DownloadIcon, MoreIcon } from '../../icons.js'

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

export function DeliveryPreview({ kind, content, image, alt }) {
  if (image !== null) {
    return h('div', { className: 'studio-delivery-preview studio-delivery-preview-image' },
      h('img', { className: 'studio-delivery-image', src: image, alt }))
  }
  if (content === '') return null
  return h('div', {
    className: 'studio-delivery-preview',
    role: 'region',
    tabIndex: 0,
    'aria-label': '交付结果预览',
  },
  kind === 'document'
    ? h(Markdown, { text: content })
    : h('pre', { className: 'crew-code studio-delivery-text' }, content))
}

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
}) {
  const delivery = goalDelivery
  const stages = delivery.stages ?? []
  const verdicts = stages.flatMap(stage => stage.verdicts ?? [])
  // 结果卡只重复最后一轮交付的检查：前面各步在自己的判定卡里已经说过。
  const deliveredStage = [...stages].reverse().find(stage => (stage.verdicts ?? []).length > 0)
    ?? [...stages].reverse().find(stage => (stage.results ?? []).length > 0)
  const deliveredChecks = uniqueChecksOf(deliveredStage?.verdicts ?? [])
  // 交付时把“平台能自己判的”和“还要人判断的”分开说；数字只来自契约，不另算一份。
  const acceptance = delivery.acceptance ?? null
  const residualJudgments = Array.isArray(acceptance?.residual) ? acceptance.residual : []
  const acceptanceText = residualJudgments.length === 0
    ? ''
    : `${acceptance.machine ?? 0} 项已由平台检查 · ${residualJudgments.length} 件事要你判断`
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
  const failedVerdicts = byAuthor(verdicts.filter(verdict => verdict.pass !== true))
  const firstVerdict = passedVerdicts.find(verdict => typeof verdict.text === 'string' && verdict.text.trim() !== '') ?? null
  const [openError, setOpenError] = useState(null)
  // 已交付之后人看过才决定退回：要写清改什么，退回才有意义。
  const [rewindOpen, setRewindOpen] = useState(false)
  const [rewindNote, setRewindNote] = useState('')
  const [openNotice, setOpenNotice] = useState(null)
  const [moreOpen, setMoreOpen] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [prCopied, setPrCopied] = useState(false)
  const prDraft = delivery.prDraft ?? null
  const copyPrDraft = async () => {
    if (prDraft === null || typeof navigator === 'undefined' || navigator.clipboard === undefined) return
    try {
      await navigator.clipboard.writeText(prDraft.body)
      setPrCopied(true)
      setTimeout(() => setPrCopied(false), 2000)
    } catch {}
  }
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
  const goalText = typeof delivery.goal === 'string' ? stripAttachmentTags(delivery.goal).replace(/\*\*/g, '').trim() : ''
  const artifacts = delivery.artifacts ?? []
  const primaryArtifactPath = artifacts[0]?.relativePath ?? artifacts[0]?.path ?? ''
  const artifactLabel = typeof primaryArtifactPath === 'string' && primaryArtifactPath !== ''
    ? `${primaryArtifactPath.split('/').pop()}${artifacts.length > 1 ? ` 等 ${artifacts.length} 个文件` : ''}`
    : ''
  const nameText = artifactLabel || (typeof delivery.name === 'string' ? delivery.name.trim() : '')
  const kindOf = artifact => artifact?.kind ?? artifactKindOf(artifact?.path)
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
  const signoff = delivery.independenceLabel ?? ''
  // 平台截的渲染图优先上桌：先看结果，再看文件和规格。
  const primaryArtifact = artifacts.find(artifact => artifact.role === 'render') ??
    artifacts.find(artifact => kindOf(artifact) !== 'file') ?? artifacts[0] ?? null
  const primaryKind = primaryArtifact === null ? null : kindOf(primaryArtifact)
  const embeddedContent = typeof primaryArtifact?.content === 'string' ? primaryArtifact.content : ''
  const [loaded, setLoaded] = useState(null)
  useEffect(() => {
    if (primaryArtifact === null || primaryKind === 'file' || embeddedContent !== '' || typeof onRead !== 'function') {
      return undefined
    }
    let active = true
    void Promise.resolve(onRead(delivery.roomId, primaryArtifact.path))
      .then(result => {
        if (active && (typeof result?.text === 'string' || typeof result?.base64 === 'string')) setLoaded(result)
      })
      .catch(() => {})
    return () => { active = false }
  }, [delivery.roomId, primaryArtifact?.path, primaryKind, embeddedContent, onRead])
  const primaryContent = primaryKind === 'document' || primaryKind === 'text'
    ? (embeddedContent !== '' ? embeddedContent : (loaded?.text ?? ''))
    : ''
  const primaryImage = primaryKind === 'image' && typeof loaded?.base64 === 'string' && loaded.base64 !== ''
    ? `data:${loaded.mime ?? 'application/octet-stream'};base64,${loaded.base64}`
    : null
  const hasPreview = primaryContent !== '' || primaryImage !== null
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
  const showProof = verdicts.length > 0 || !hasPreview
  const prDraftNode = prDraft === null ? null : h('div', { className: 'studio-delivery-more-block' },
    h('p', { className: 'studio-delivery-more-title' }, '交付说明'),
    h('pre', { className: 'crew-code studio-pr-draft-body' }, prDraft.body),
    h('div', { className: 'studio-pr-draft-actions' },
      h('button', { type: 'button', className: 'crew-link', onClick: copyPrDraft }, prCopied ? '已复制' : '复制交付说明'),
      h('span', { className: 'crew-field-hint' }, '不会自动发到远端；确认后再走外部动作。')))
  const moreNode = prDraftNode === null
    ? null
    : h('details', {
      className: 'crew-fold studio-delivery-more',
      open: moreOpen || undefined,
      onToggle: event => setMoreOpen(event.currentTarget.open),
    },
    h('summary', { className: 'visually-hidden' }, '交付说明'),
    prDraftNode)
  const footerIcon = (Icon, label, open, toggle) => h('button', {
    type: 'button',
    className: 'crew-icon-action',
    'aria-label': label,
    title: label,
    'aria-expanded': open ? 'true' : 'false',
    onClick: toggle,
  }, h(Icon))
  return h('div', { className: 'crew-msg-conclusion', 'data-outcome': 'delivery' },
    h('div', { className: 'crew-card crew-conclusion', 'data-settled': 'true', 'aria-label': '结果' },
      h('div', { className: 'crew-card-body' },
        h('div', { className: 'studio-delivery-head' },
          h('span', { className: 'studio-delivery-kicker' }, '结果'),
          Number.isFinite(delivery.completedAt)
            ? h('span', { className: 'studio-delivery-at' }, dateTimeOf(delivery.completedAt))
            : null,
          delivery.sample === true ? h('span', { className: 'studio-delivery-sample' }, '示例') : null),
        h('h3', { className: 'studio-delivery-name' }, nameText === '' ? '这次做出来的' : nameText),
        goalText === ''
          ? null
          : h('details', { className: 'crew-fold studio-delivery-goal' },
            h('summary', null, '目标'),
            h('p', { className: 'crew-field-hint' }, goalText)),
        showProof
          ? h('div', { className: 'studio-delivery-proof', role: 'group', 'aria-label': '验收' },
            verdicts.length > 0
              ? h('p', {
                className: 'studio-delivery-proof-summary',
                'data-pass': failedVerdicts.length === 0,
              }, failedVerdicts.length === 0
                ? `${passedVerdicts.length} 位验收通过`
                : '有验收没通过')
              : h('span', { className: 'crew-field-hint' }, primaryArtifact !== null
                ? `结果在 ${primaryArtifact.relativePath ?? primaryArtifact.path}。`
                : '结果已交付'),
            h(ChecksLine, { checks: deliveredChecks }))
          : null,
        acceptanceText === '' ? null : h('details', { className: 'crew-fold studio-delivery-residual' },
          h('summary', null, acceptanceText),
          h('ul', null, residualJudgments.map(item => h('li', { key: item.id || item.statement },
            item.why === '' ? item.statement : `${item.statement}：${item.why}`)))),
        boundaryText === '' ? null : h('p', { className: 'studio-delivery-boundary crew-field-hint' }, boundaryText),
        egressText === '' ? null : h('p', { className: 'studio-delivery-boundary crew-field-hint' }, egressText),
        deliveredDenials.length === 0 ? null : h('details', { className: 'crew-fold' },
          h('summary', null, `中途被运行限制挡住 ${deliveredDenials.length} 次`),
          h('ul', null, deliveredDenials.map(fact => h('li', { key: fact.id }, fact.text)))),
        grantGaps.length === 0 ? null : h('details', { className: 'crew-fold' },
          h('summary', null, '哪些保护不完整'),
          h('ul', null, grantGaps.map(gap => h('li', { key: gap.id ?? gap.label }, gap.label ?? gap.id)))),
        metrics === '' || hasPreview ? null : h('p', { className: 'crew-delivery-metrics' }, metrics),
        (() => {
          const vision = delivery.vision ?? null
          if (vision === null) return null
          const text = vision.missing === true
            ? '这次验收只看了文字，效果图没有核对。'
            : vision.declared !== true
              ? '这间房没有能看图的验收员，效果图只做了截图比对。'
              : vision.checked === true && vision.seen === false
                ? '验收员这次没有看到效果图，结论来自截图比对。'
                : ''
          return text === '' ? null : h('p', { className: 'crew-field-hint' }, text)
        })(),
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
            ? h(DeliveryPreview, {
              kind: primaryKind,
              content: primaryContent,
              image: primaryImage,
              alt: primaryArtifact.relativePath ?? primaryArtifact.path,
            })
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
        firstVerdict === null ? null : h('details', { className: 'crew-fold studio-delivery-verdict-note' },
          h('summary', null, '验收理由'),
          h('p', { className: 'crew-field-hint' }, `验收：${firstVerdict.text}`)),
        openNotice === null ? null : h('p', { className: 'crew-field-hint', role: 'status' }, openNotice),
        openError === null ? null : h('p', { className: 'crew-field-hint', role: 'alert' }, openError),
        onKeepPromise === null
          ? null
          : h('button', { type: 'button', className: 'crew-link studio-delivery-keep', onClick: onKeepPromise }, '以后每周也这样'),
        moreNode,
        h('details', {
          className: 'crew-fold studio-delivery-details',
          open: detailsOpen || undefined,
          onToggle: event => setDetailsOpen(event.currentTarget.open),
        },
          // 详情是卡上的普通折叠，不藏在 hover 才出现的图标后面：复现包在这里。
          h('summary', null, '详情'),
          delivery.completedAt || delivery.commit || cost !== '' || delivery.workspacePath || signoff !== ''
            ? h('div', { className: 'studio-delivery-detail-meta' },
              delivery.completedAt
                ? h('div', { className: 'crew-kv' }, h('span', null, '完成时间'), h('span', null, dateTimeOf(delivery.completedAt)))
                : null,
              delivery.commit
                ? h('div', { className: 'crew-kv' }, h('span', null, '版本'), h('code', null, String(delivery.commit).slice(0, 8)))
                : null,
              cost === ''
                ? null
                : h('div', { className: 'crew-kv' }, h('span', null, '费用'), h('span', null, cost)),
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
                      h('pre', { className: 'crew-code' }, content))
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
                h('span', { className: 'crew-delivery-stage-kind' }, '已完成')),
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
        h('div', { className: 'crew-hover-actions crew-delivery-actions' },
          onDownload === null
            ? null
            : h(IconAction, { icon: DownloadIcon, label: '下载交付记录', onClick: onDownload }),
          onDiscussChat === null
            ? null
            : h(IconAction, { icon: ChatIcon, label: '聊一聊这次成果', onClick: onDiscussChat }),
          onRewind === null
            ? null
            : h('button', {
              type: 'button',
              className: 'crew-link studio-delivery-rewind',
              onClick: () => setRewindOpen(value => !value),
            }, '退回重做'),
          moreNode === null
            ? null
            : footerIcon(MoreIcon, '交付说明', moreOpen, () => setMoreOpen(value => !value)))))
  )
}
