// 主循环侧的监督面客户端：只负责把心跳送进 worker、把事实收回来。
// worker 有自己的事件循环；主循环不跑监督定时器。
import { Worker } from 'node:worker_threads'
import { SUPERVISOR_WINDOW_MS } from './supervisor.js'

const defaultWorker = windowMs => new Worker(
  new URL('./supervisor-worker.js', import.meta.url),
  { workerData: { windowMs } },
)

export const createSupervisorRunner = ({
  windowMs = SUPERVISOR_WINDOW_MS,
  onFact = () => {},
  onAlive = () => {},
  onAction = () => {},
  onError = () => {},
  workerFactory = null,
} = {}) => {
  let worker = null
  const ensure = () => {
    if (worker !== null) return worker
    worker = (workerFactory ?? defaultWorker)(windowMs)
    worker.on('message', message => {
      if (message?.type === 'fact') {
        onFact(message.fact)
        if (message.fact?.kind === 'nudge' || message.fact?.kind === 'pause' || message.fact?.kind === 'dispatch-missing') {
          Promise.resolve(onAction(message.fact)).catch(error => onError(error))
        }
      } else if (message?.type === 'alive') onAlive(message.roomId, message)
    })
    worker.on('error', error => onError(error))
    // 监督面是影子：worker 和它的消息端口都不能拖住主进程退出。
    // 注册完监听再 unref，否则端口会重新把进程挂住。
    worker.unref?.()
    return worker
  }

  const post = message => {
    try {
      ensure().postMessage(message)
    } catch {
      // 影子监督面失败不能影响房间；接管前这里只丢一条诊断。
    }
  }

  return {
    observe: (roomId, event) => post({ type: 'observe', roomId, event }),
    expect: expectation => post({ type: 'expect', expectation }),
    settle: settle => post({ type: 'settle', settle }),
    forget: roomId => {
      if (worker === null) return
      post({ type: 'forget', roomId })
    },
    stop: () => {
      if (worker === null) return
      post({ type: 'stop' })
      void worker.terminate?.()
      worker = null
    },
  }
}
