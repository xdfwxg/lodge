// 一次成员回合的能力信封：从已有事实派生，不新增存储。
// 房间级、跨成员一致的部分（workspace / render）进任务内容 hash；
// 成员级或易变的部分（vision / role / checkedAt）只进这一回合的 gate-context。
import { CAPABILITY_STATE, renderStateOf, visionStateOf } from '../../shared/capability-state.js'

export const CAPABILITY_ENVELOPE_VERSION = 1

export const capabilityEnvelopeOf = ({ room, member = null, render = room?.render } = {}) => {
  const workspace = room?.workspace?.capabilities
  return {
    version: CAPABILITY_ENVELOPE_VERSION,
    workspace: workspace !== null && typeof workspace === 'object' ? { ...workspace } : {},
    render: renderStateOf(render),
    vision: visionStateOf(member),
    ...(member === null
      ? {}
      : {
        role: {
          toolSurface: Array.isArray(member.toolSurface) ? [...member.toolSurface] : [],
          permissions: member.permissions !== null && typeof member.permissions === 'object' ? { ...member.permissions } : {},
          approval: typeof member.approval === 'string' ? member.approval : '',
        },
      }),
  }
}

// 任务身份只认房间级、稳定的能力；同一阶段交给执行官和验收员必须得到同一个 hash。
export const stableCapabilitiesOf = capabilities => ({
  version: typeof capabilities?.version === 'number' ? capabilities.version : CAPABILITY_ENVELOPE_VERSION,
  workspace: capabilities?.workspace !== null && typeof capabilities?.workspace === 'object'
    ? { ...capabilities.workspace }
    : {},
  render: renderStateOf(capabilities?.render),
})

// 门禁工具面只在能力真的存在时出现；未知时看执行环境里有没有基座/渲染器。
// env 只判断“位置在不在”，不改变能力状态：测过没有就是没有。
export const renderToolAvailabilityOf = (capabilities, { hasBin = false, hasBase = false } = {}) => {
  const render = capabilities?.render ?? renderStateOf(undefined)
  const unknown = render.svg === CAPABILITY_STATE.unknown || render.html === CAPABILITY_STATE.unknown
  return {
    renderImage: render.svg === CAPABILITY_STATE.available ||
      render.html === CAPABILITY_STATE.available ||
      (unknown && (hasBin || hasBase)),
    compareImages: render.svg === CAPABILITY_STATE.available ||
      (render.svg === CAPABILITY_STATE.unknown && hasBin),
  }
}
