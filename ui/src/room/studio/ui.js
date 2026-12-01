import { createElement as h } from 'react'
import { roomTypeMeta } from '../../../../shared/room-types.js'
import { PauseIcon, TargetIcon } from '../../icons.js'
import { StudioIcon } from '../type-icons.js'
import { buildStudioRequest, DEFAULT_STUDIO_MEMBERS, StudioPrimaryFields } from './create.js'

// 工作室在界面壳里的全部差异：图标和建房字段。
export const studioUi = {
  id: 'studio',
  owns: type => type === 'studio' || type === undefined || type === null || type === '',
  label: roomTypeMeta('studio').name,
  defaultMembers: DEFAULT_STUDIO_MEMBERS,
  icon: StudioIcon,
  teamMode: 'proposal',
  memberLabels: {},
  membersCanBeAdded: false,
  membersInSidebar: false,
  hasHistory: true,
  // 工作室的停止键停的是整轮，不是一次回复；继续会从断点接上。
  stopLabel: '暂停房间',
  stopIcon: PauseIcon,
  startMode: 'direct',
  cta: '开工',
  goalLabel: '要做什么？',
  goalPlaceholder: '例如：写一页新人能跑起来的启动说明。',
  goalIcon: TargetIcon,
  workspace: {
    show: () => true,
    // 不选文件夹也能开工：Lodge 会在工作区里准备一个，结果放在里面。
    required: () => false,
    label: '工作文件夹',
    hint: '',
  },
  // 工作室不再让人选成员；质检由规划师组队时保证。
  missingVerifier: () => false,
  readOnly: roomTypeMeta('studio').readOnly,
  // 成员、模型、验收方式都由规划师在 submit_plan 里决定，建房不再问。
  // 边界也只在开房时问一次：最稳 / 标准 / 放手，默认标准。
  primaryFields: props => h(StudioPrimaryFields, props),
  setupFields: () => null,
  buildRequest: buildStudioRequest,
}
