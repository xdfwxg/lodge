import { createBaseSurface } from './surfaces/base.js'
import { envelopeFor } from './members/delivery.js'
import { createSurfaceRegistry } from './surface-port.js'
import { taskPackageOf } from './task-package.js'

export const createSurfaces = ({ engine, store, extra = [] }) => createSurfaceRegistry({
  surfaces: [createBaseSurface({ engine }), ...extra],
})

// 业务只认识“交给哪个成员”。身体由房间成员决定；默认是基座，测试可注入回声。
export const deliverToMember = async ({
  engine,
  store,
  roomId,
  room = null,
  memberId,
  surfaces = null,
  envelope = null,
  task = null,
  ...message
}) => {
  const current = store.readRoom(roomId) ?? room
  const registry = surfaces ?? createSurfaces({ engine, store })
  const surface = registry.of(current, memberId)
  // 派发层已经投影过就用同一份；其它入口（聊天、复核）在这里补投影。
  // 任务包只带输入身份，本地路径仍由 surface 解析。
  const pkg = task ?? taskPackageOf({
    room: current,
    memberId,
    messages: typeof store.readMessages === 'function' ? store.readMessages(roomId) : [],
    inputs: message.inputs ?? null,
  })
  return surface.send({
    engine,
    store,
    roomId,
    room: current,
    memberId,
    ...message,
    task: pkg,
    environment: { ...pkg.environment, inputs: pkg.inputs },
    envelope: envelope ?? envelopeFor(current, message.from ?? '', message.intent ?? 'handoff'),
  })
}
