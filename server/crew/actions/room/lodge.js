import { randomUUID } from 'node:crypto'
import { fail, ok } from '../../result.js'
import { withAttachments } from '../../../../shared/attachments.js'
import { materializeAttachments } from '../../inputs.js'
import { shortTitleOf } from '../../rounds/record.js'

// 主持说“开房”之后真正建房的那一步。用户消息只有一条入口（普通发消息），
// 决定开房就在这里落地；不另留一个只给 Lodge 用的动作，避免决定在一侧被丢掉。
export const openRoomFromIntent = async ({ deps, room, decision, text = '', attachments = [], inputs = null }) => {
  const { createRoom, appendMessage, emit, readRoom } = deps
  // 附件跟着目标一起进新房：给模型的是带标记的目标，界面上仍只显示人写的那句话。
  // 目标优先用主持从上下文里整理出的 goal；最后一句常常只是“找人一起评”这类动作。
  const goalText = decision.goal || (text === '' ? (attachments[0]?.title ?? '看看这个附件') : text)
  // 发消息入口已经物化过附件（promptAttachments + inputs）；直接沿用，别在基座里再建一组输入。
  const prepared = inputs === null
    ? await materializeAttachments({
      port: deps.attachments ?? null,
      inputId: randomUUID(),
      attachments,
    })
    : { attachments, inputs }
  if (prepared.error !== undefined) {
    // 附件没准备好也不能吞掉主持的话：它至少说明了要开什么房。
    if (decision.reply !== '') {
      appendMessage(room.id, { kind: 'chat', authorId: 'lodge', text: decision.reply })
      emit('room', readRoom(room.id) ?? room)
    }
    return fail('upstream', prepared.error)
  }
  const created = await createRoom({
    goal: withAttachments(goalText, prepared.attachments),
    ...(prepared.inputs.groups.length === 0 ? {} : { inputs: prepared.inputs }),
    name: shortTitleOf(goalText, { ellipsis: false }),
    // 主持开房和界面建房同一条规则：合同由人看过再开始。
    approval: 'human',
    sourceRoomId: room.id,
    sourceName: room.name ?? '',
    ...(decision.room === 'chat' ? { roomType: 'chat' } : {}),
  })
  if (created?.ok !== true) {
    // 建房失败时主持说过的话不能丢：用户至少要知道它为什么没开成。
    if (decision.reply !== '') {
      appendMessage(room.id, { kind: 'chat', authorId: 'lodge', text: decision.reply })
      emit('room', readRoom(room.id) ?? room)
    }
    return created
  }
  const createdRoom = created.body?.room ?? null
  if (decision.reply !== '') {
    appendMessage(room.id, { kind: 'chat', authorId: 'lodge', text: decision.reply })
  }
  appendMessage(room.id, {
    kind: 'chat',
    authorId: 'lodge',
    text: `开好了：${createdRoom?.name ?? '一间工作室'}`,
    ...(createdRoom === null ? {} : {
      meta: {
        openRoomId: createdRoom.id,
        openRoomName: createdRoom.name,
      },
    }),
  })
  emit('room', readRoom(room.id) ?? room)
  return ok({ room: readRoom(room.id) ?? room, createdRoom })
}
