import { createBaseSurface } from './surfaces/base.js'
import { envelopeFor } from './members/delivery.js'
import { createSurfaceRegistry } from './surface-port.js'
import { taskEnvironmentOf } from './task-environment.js'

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
  ...message
}) => {
  const current = store.readRoom(roomId) ?? room
  const registry = surfaces ?? createSurfaces({ engine, store })
  const surface = registry.of(current, memberId)
  // 任务环境是 surface-neutral 的身份：输入只带 inputId/name/mime，本地路径由 surface 解析。
  const environment = taskEnvironmentOf({ room: current, memberId, inputs: message.inputs ?? null })
  return surface.send({
    engine,
    store,
    roomId,
    room: current,
    memberId,
    ...message,
    environment,
    envelope: envelope ?? envelopeFor(current, message.from ?? '', message.intent ?? 'handoff'),
  })
}
