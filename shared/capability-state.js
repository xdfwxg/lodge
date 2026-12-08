// 能力只有三种状态：测过且可用、测过且不可用、还没测过。
// 未知不是“没有”：把它当 false 会让提示词或选人替引擎做决定。
export const CAPABILITY_STATE = Object.freeze({
  available: 'available',
  unavailable: 'unavailable',
  unknown: 'unknown',
})

// 正向声明（true）本身就是证据；false 只有在 checked 为 true 时才算“不可用”。
export const capabilityStateOf = ({ value, checked } = {}) => {
  if (value === true) return CAPABILITY_STATE.available
  return checked === true ? CAPABILITY_STATE.unavailable : CAPABILITY_STATE.unknown
}

export const visionStateOf = member => capabilityStateOf({
  value: member?.body?.capabilities?.images === true,
  checked: member?.body?.capabilities?.imagesChecked === true,
})

// 房间渲染事实：null 是“测过，没有”，undefined 是“还没测过”。
// 老房间没有 render 字段时保留未知，不把它改成“没有渲染器”。
// 已经是状态字符串的原样通过，让旧调用方传布尔值时也能读。
export const renderStateOf = render => {
  if (render === null) {
    return { svg: CAPABILITY_STATE.unavailable, html: CAPABILITY_STATE.unavailable, raster: CAPABILITY_STATE.unavailable }
  }
  if (render === undefined) {
    return { svg: CAPABILITY_STATE.unknown, html: CAPABILITY_STATE.unknown, raster: CAPABILITY_STATE.unknown }
  }
  const state = value => (
    value === CAPABILITY_STATE.available || value === CAPABILITY_STATE.unavailable || value === CAPABILITY_STATE.unknown
      ? value
      : value === undefined
        ? CAPABILITY_STATE.unknown
        : capabilityStateOf({ value: value === true, checked: true })
  )
  return { svg: state(render.svg), html: state(render.html), raster: state(render.raster) }
}
