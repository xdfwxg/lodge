// 用户给自己起的名字：聊天记录和提示里用它指代用户，代替“用户”和“你”。
// 名字是全局资料，不是房间字段；UI 通过资料接口改名，房间只读当前值。
import { DEFAULT_HUMAN_NAME } from '../../shared/human-profile.js'

const LIMIT = 20

export const cleanHumanName = value => (
  typeof value === 'string' ? value.trim().slice(0, LIMIT) : ''
)

/// 用户资料里的名字 → 实际称呼。没设名字就是默认那个人；调用方不再各自兜底。
export const effectiveHumanName = value => cleanHumanName(value) || DEFAULT_HUMAN_NAME

let current = DEFAULT_HUMAN_NAME

export const setCurrentHumanName = value => {
  current = effectiveHumanName(value)
}

export const humanNameOf = () => current

export const humanLabelOf = (fallback = '用户') => current || fallback
