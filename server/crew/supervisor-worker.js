// 监督面的独立事件循环：worker 自己跑定时器，主循环只收发消息。
// 影子阶段仍然只发事实，不取消回合、不写业务消息。
import { parentPort, workerData } from 'node:worker_threads'
import { createSupervisor, SUPERVISOR_WINDOW_MS } from './supervisor.js'

if (parentPort === null) throw new Error('supervisor worker 需要 parentPort')

const supervisor = createSupervisor({
  windowMs: Number(workerData?.windowMs) > 0 ? Number(workerData.windowMs) : SUPERVISOR_WINDOW_MS,
  onFact: fact => parentPort.postMessage({ type: 'fact', fact }),
})
supervisor.start()

parentPort.on('message', message => {
  if (message?.type === 'observe') {
    const alive = supervisor.observe(message.roomId, message.event)
    if (alive) {
      parentPort.postMessage({
        type: 'alive',
        roomId: message.roomId,
        turnId: message.event?.turnId ?? message.event?.heartbeat?.turnId ?? '',
      })
    }
    return
  }
  if (message?.type === 'expect') {
    supervisor.expectDispatch(message.expectation)
    return
  }
  if (message?.type === 'settle') {
    supervisor.settle(message.settle)
    return
  }
  if (message?.type === 'forget') {
    supervisor.forget(message.roomId)
    return
  }
  if (message?.type === 'stop') {
    supervisor.stop()
    parentPort.close()
  }
})
