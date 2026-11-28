import { createElement as h, useState } from 'react'
import { useOverlay } from '../overlay.js'
import { Segmented } from '../segmented.js'
import { ROOM_POLICY_OPTIONS, roomPolicyOf } from '../../../shared/room-policy.js'
import { uiKindOfRoom } from './kinds.js'

// 房间的三项权限：改文件、上网、外部动作。一行一个决定，右边一条滑块，默认是最稳的那一列。
// 文字只描述用户能感觉到的后果，不出现内部机制词。
export function PermissionDialog({ room, busy = false, onSave, onClose }) {
  const [policy, setPolicy] = useState(() => roomPolicyOf(room))
  const overlay = useOverlay({ label: '房间权限', onClose, active: true })
  const choose = (key, value) => setPolicy(current => ({ ...current, [key]: value }))
  // 聊天室不碰文件，改文件那一行不展示，也不假装能设。
  const chat = uiKindOfRoom(room).id === 'chat'
  // “只连模型”靠基座的按成员边界；有成员用的模型收不到这个声明时，这一档不能选。
  const boundaryReady = (room.members ?? []).every(member => !member.body?.engine || member.body.engine === 'pi')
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
  h('div', { className: 'crew-permission-groups' }, rows.map(row => rowOf(row))),
  h('div', { className: 'crew-dialog-foot' },
    h('button', { type: 'button', className: 'crew-ghost', disabled: busy, onClick: onClose }, '取消'),
    h('button', {
      type: 'button',
      className: 'crew-accept crew-dialog-primary',
      disabled: busy,
      onClick: () => onSave(policy),
    }, busy ? '正在保存…' : '保存'))))
}
