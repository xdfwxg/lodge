import { createElement as h, useState } from 'react'
import { useOverlay } from '../overlay.js'
import { Segmented } from '../segmented.js'
import { ROOM_POLICY_OPTIONS, roomPolicyOf } from '../../../shared/room-policy.js'
import { TRUST_LEVELS, levelOfPolicy, policyOfLevel, trustLevelOf } from '../../../shared/trust-level.js'
import { uiKindOfRoom } from './kinds.js'

// 房间的边界只有一个决定：最稳 / 标准 / 放手；改过任意一项就是自定义，再把三项单独摆出来。
// 文字只描述用户能感觉到的后果，不出现内部机制词。
export function PermissionDialog({ room, busy = false, onSave, onClose }) {
  const initial = roomPolicyOf(room)
  const [policy, setPolicy] = useState(initial)
  const [custom, setCustom] = useState(() => levelOfPolicy(initial) === null)
  const overlay = useOverlay({ label: '房间权限', onClose, active: true })
  const choose = (key, value) => setPolicy(current => ({ ...current, [key]: value }))
  const level = custom ? null : levelOfPolicy(policy)
  // 聊天室不碰文件，改文件那一行不展示，也不假装能设；它只有上网这一项。
  const chat = uiKindOfRoom(room).id === 'chat'
  // “只连模型”靠基座的按成员边界；有成员的身体没有声明 exact 时，这一档不能选。
  const boundaryReady = (room.members ?? []).every(member => member.body?.capabilities?.scope === 'exact')
  const rows = [
    ...(chat ? [] : [{ key: 'files', title: '改文件' }]),
    { key: 'network', title: '上网' },
    ...(chat ? [] : [{ key: 'external', title: '外部动作' }]),
  ]
  const rowOf = row => h('div', { key: row.key, className: 'crew-permission-row' },
    h('span', { className: 'crew-permission-row-label' }, row.title),
    h(Segmented, {
      label: row.title,
      options: ROOM_POLICY_OPTIONS[row.key].map(option => {
        const blocked = row.key === 'network' && option.value === 'model' && !boundaryReady
        return {
          value: option.value,
          label: option.seg ?? option.label,
          disabled: blocked,
          title: blocked ? '这间房里有成员的模型不支持这项限制' : undefined,
        }
      }),
      value: policy[row.key],
      disabled: busy,
      onChange: value => choose(row.key, value),
    }))
  const levelOptions = [
    ...TRUST_LEVELS.map(item => {
      const blocked = item.policy.network === 'model' && !boundaryReady
      return {
        value: item.id,
        label: item.name,
        disabled: blocked,
        title: blocked ? '这间房里有成员的模型不支持这项限制' : undefined,
      }
    }),
    { value: 'custom', label: '自定义' },
  ]
  const chooseLevel = value => {
    if (value === 'custom') {
      setCustom(true)
      return
    }
    setCustom(false)
    setPolicy(policyOfLevel(value))
  }
  const body = chat
    ? rows.map(rowOf)
    : [
      h('div', { key: 'level', className: 'crew-permission-row' },
        h('span', { className: 'crew-permission-row-label' }, '权限'),
        h(Segmented, {
          label: '权限',
          options: levelOptions,
          value: custom ? 'custom' : level,
          disabled: busy,
          onChange: chooseLevel,
        })),
      custom
        ? rows.map(rowOf)
        : h('p', { key: 'hint', className: 'crew-field-hint' }, trustLevelOf(level)?.hint ?? ''),
    ]
  return h('div', {
    className: 'crew-overlay crew-overlay-center',
    onClick: () => { if (!busy) onClose() },
    ...overlay,
  },
  h('div', {
    className: 'crew-dialog crew-permission',
    onClick: event => event.stopPropagation(),
  },
  h('div', { className: 'crew-dialog-heading' },
    h('h2', null, '权限')),
  h('div', { className: 'crew-permission-groups' }, body),
  h('div', { className: 'crew-dialog-foot' },
    h('button', { type: 'button', className: 'crew-ghost', disabled: busy, onClick: onClose }, '取消'),
    h('button', {
      type: 'button',
      className: 'crew-accept crew-dialog-primary',
      disabled: busy,
      onClick: () => onSave(policy),
    }, busy ? '正在保存…' : '保存'))))
}
