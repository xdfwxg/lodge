import { createElement as h, useState } from 'react'
import { MERGE_STATE, mergeStateOf } from '../../../../shared/merge-state.js'
import { stepLabelAt } from '../../../../shared/step-label.js'
import { CodePanel } from '../../primitives.js'

export const mergeConflictOf = room => {
  const merge = mergeStateOf(room)
  if (merge.state !== MERGE_STATE.CONFLICT) return null
  const conflict = room.mergeConflict
  const path = typeof conflict.path === 'string' && conflict.path !== '' ? conflict.path : room.repoPath
  return {
    stage: Number.isInteger(conflict.stage) ? conflict.stage : null,
    files: merge.files,
    versions: merge.versions,
    path: typeof path === 'string' ? path : '',
  }
}

export function MergeConflictCard({ room, onRework = null }) {
  const conflict = mergeConflictOf(room)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  if (conflict === null || onRework === null) return null
  const rework = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    const result = await onRework(conflict.stage)
    setBusy(false)
    if (result?.ok === false) setError(result?.error ?? '这一步没能重做')
  }
  const where = stepLabelAt(room?.stages, conflict.stage) || '这一步'
  return h('div', {
    className: 'crew-merge-card',
    role: 'group',
    'aria-label': '合并冲突',
    'data-room-decision': '',
  },
  h('b', null, `${where}有合并冲突`),
  h('p', null, conflict.files.length > 0
    ? `冲突文件：${conflict.files.join('、')}。执行官自己合了两次没成功；重做这一步会重新合并，你不用碰文件。`
    : '执行官自己合了两次没成功；重做这一步会重新合并，你不用碰文件。'),
  conflict.versions.length > 0
    ? h('details', { className: 'crew-fold' },
      h('summary', null, '看两边改了什么'),
      ...conflict.versions.map(version => h('div', { key: version.path, className: 'crew-merge-version' },
        h('b', null, version.path),
        ...[
          ['房间当前', version.ours],
          ['成员改动', version.theirs],
          ['共同基准', version.base],
        ].map(([label, text]) => h('div', { key: `${version.path}-${label}`, className: 'crew-merge-version-part' },
          h(CodePanel, {
            label,
            text: text === '' ? '（这一边没有内容）' : text,
            wrap: true,
            copyAriaLabel: `复制${label}`,
          }))))))
    : null,
  h('div', { className: 'crew-merge-actions' },
    h('button', {
      type: 'button',
      className: 'crew-accept',
      disabled: busy,
      onClick: () => void rework(),
    }, busy ? '正在重做…' : '重做这一步')),
  error === null ? null : h('p', { className: 'crew-field-hint', role: 'alert' }, error))
}
