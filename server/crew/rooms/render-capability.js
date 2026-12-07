// 房间记的渲染能力只有一个来源：基座健康检查。建房时记一次，每轮派发前再对一次；
// 能力会随机器变化（装了浏览器、换了基座），提示词不该承诺上一台机器的事实。
export const renderFactsOf = info => {
  if (info === null || info === undefined) return undefined
  const facts = {
    svg: info.svg === true,
    html: info.html === true,
    raster: info.raster === true,
  }
  return facts.svg || facts.html || facts.raster ? facts : null
}

// info 读不到（基座暂时连不上）时保留旧事实；读到“什么都不能渲染”时清掉，
// 不让提示词继续承诺一个不存在的能力。
export const refreshRenderCapability = ({ store, room, info }) => {
  const facts = renderFactsOf(info)
  if (facts === undefined || room === null || room === undefined) return room
  const current = room.render
  const same = (current === null || current === undefined)
    ? facts === null
    : facts !== null && current.svg === facts.svg && current.html === facts.html && current.raster === facts.raster
  if (same) return room
  const saved = store.updateRoom(room.id, value => {
    value.render = facts
    return { events: [] }
  })
  return saved ?? room
}
