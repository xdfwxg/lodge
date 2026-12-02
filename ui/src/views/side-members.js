import { createElement as h, useState } from 'react'
import { bodyStatuses } from '../room/body-status.js'
import { uiKindOfRoom } from '../room/kinds.js'
import { engineBlockLabel, engineBlockReason, engineReadiness, engineSelectable } from '../../../shared/engine-readiness.js'
import { engineFitReason } from '../../../shared/engine-fit.js'
import { policySummaryOf, roomPolicyOf } from '../../../shared/room-policy.js'

const IDLE = 'idle'

// 房间菜单里的成员面板：每位成员就地选机器人、拨静音，改完按一次完成一起保存。
export function SideMembers({ room, engines = [], onHold = null, onSwapBody = null }) {
  const members = Array.isArray(room?.members) ? room.members : []
  const [drafts, setDrafts] = useState({})
  const [saving, setSaving] = useState(false)
  const [errors, setErrors] = useState({})
  if (members.length === 0) return null
  const kind = uiKindOfRoom(room)
  const statuses = bodyStatuses(room, members, { labels: kind.memberLabels })
  // 静音是聊天室的事；工作室成员由规划师派活，不在这里按住谁。
  const canHold = kind.id === 'chat' &&
    room.state === 'active' && room.live === true && typeof onHold === 'function'
  const held = new Set(Array.isArray(room.heldMembers) ? room.heldMembers : [])
  const available = engineReadiness(engines, { requireActing: false }).found
  const policy = roomPolicyOf(room)
  const roleOf = item => members.find(member => member.id === item.memberId)?.role ?? ''
  const selectable = (item, entry) => entry !== undefined
    && engineSelectable(entry, { requireActing: false })
    && engineFitReason(entry, policy, { role: roleOf(item) === 'verifier' ? 'verifier' : '' }) === ''
  const engineOf = item => drafts[item.memberId] ?? item.engine
  const changed = statuses.filter(item => engineOf(item) !== item.engine)
  // 只要有一处改成了跑不起来的选项，就在保存前拦住，不把半截改动送出去。
  const readyToSave = typeof onSwapBody === 'function' && changed.length > 0 && !saving &&
    changed.every(item => {
      const engine = available.find(entry => entry.id === engineOf(item))
      return selectable(item, engine)
    })
  const choose = (item, engineId) => {
    setDrafts(current => ({ ...current, [item.memberId]: engineId }))
    setErrors(current => ({ ...current, [item.memberId]: null }))
  }
  const saveAll = async () => {
    if (!readyToSave) return
    setSaving(true)
    const failed = {}
    for (const item of changed) {
      const result = await onSwapBody(room.id, item.memberId, engineOf(item))
      if (result?.ok !== true) {
        failed[item.memberId] = result?.error ?? '没能保存'
        continue
      }
      setDrafts(current => {
        const next = { ...current }
        delete next[item.memberId]
        return next
      })
    }
    setErrors(failed)
    setSaving(false)
  }

  const memberRow = item => {
    const engineId = engineOf(item)
    const engine = available.find(entry => entry.id === engineId)
    return h('div', {
      key: item.memberId,
      className: 'crew-side-member-edit',
      role: 'group',
      'aria-label': item.name,
    },
    item.state === IDLE ? null : h('span', { className: 'crew-side-member-dot', 'data-tone': item.tone, 'aria-hidden': true }),
    h('span', { className: 'crew-side-member-name' }, item.name),
    item.state === IDLE ? null : h('span', { className: 'crew-side-member-state', 'data-tone': item.tone }, item.label),
    h('select', {
      className: 'crew-member-menu',
      'aria-label': `${item.name}的机器人`,
      value: engineId,
      disabled: saving,
      onChange: event => choose(item, event.target.value),
    },
    engineId === '' ? h('option', { value: '' }, '选一个') : null,
    available.map(entry => {
      const reason = engineBlockReason(entry, { requireActing: false })
      const fits = engineFitReason(entry, policy, { role: roleOf(item) === 'verifier' ? 'verifier' : '' })
      const usable = selectable(item, entry)
      const label = entry.state === 'unsupported'
        ? '还没接入'
        : entry.state === 'unknown'
          ? '没检查过'
          : reason !== '' ? engineBlockLabel(reason) : fits !== '' ? '不能放这个位置' : ''
      return h('option', {
        key: entry.id,
        value: entry.id,
        disabled: !usable,
      }, `${entry.name ?? entry.id}${label === '' ? '' : ` · ${label}`}`)
    }),
    engineId !== '' && engine === undefined
      ? h('option', { value: engineId, disabled: true }, `${item.engine} · 现在不可用`)
      : null),
    canHold
      ? h('button', {
        type: 'button',
        role: 'switch',
        className: 'crew-side-member-mute',
        'aria-checked': held.has(item.memberId) ? 'false' : 'true',
        'aria-label': `${item.name}说话`,
        title: held.has(item.memberId) ? '已静音，点一下恢复' : '可以说话，点一下静音',
        onClick: () => onHold(room.id, item.memberId, !held.has(item.memberId)),
      })
      : null,
    errors[item.memberId] === null || errors[item.memberId] === undefined
      ? null
      : h('p', { className: 'crew-side-member-edit-note', role: 'alert' }, errors[item.memberId]))
  }

  return h('div', { className: 'crew-side-members', role: 'group', 'aria-label': '房间成员' },
    h('span', { className: 'crew-side-members-label' }, '成员'),
    statuses.map(memberRow),
    h('button', {
      type: 'button',
      className: 'crew-accept crew-side-member-edit-done',
      disabled: !readyToSave,
      onClick: () => void saveAll(),
    }, saving ? '正在保存…' : '完成'),
    h('p', { className: 'crew-side-members-policy' }, `这间房：${policySummaryOf(roomPolicyOf(room), { files: kind.id !== 'chat', external: kind.id !== 'chat' })}`))
}
