import net from 'node:net'
import * as logger from './crew/log.js'

// 启动时监听失败的那句话：端口被占是最常见的一种，直接告诉人换哪个变量、下一步做什么。
export const listenFailureText = (error, port) => (
  error?.code === 'EADDRINUSE'
    ? `端口 ${port} 已被占用；换一个：CREW_PORT=${Number(port) + 1} npm start，或先停掉旧进程。`
    : `服务监听失败：${String(error?.message ?? error)}`
)

// 连一次端口，分清“没人接”和“循环忙”：拒连说明端口后面真的没了；
// 超时说明连接堆在队列里没人处理，那是负载，不是监听丢了。
const tcpProbe = (host, port, timeoutMs) => new Promise(resolve => {
  const socket = net.connect({ host, port })
  let settled = false
  const done = value => {
    if (settled) return
    settled = true
    socket.destroy()
    resolve(value)
  }
  socket.setTimeout(timeoutMs)
  socket.once('connect', () => done('open'))
  socket.once('timeout', () => done('busy'))
  socket.once('error', error => done(error?.code === 'ECONNREFUSED' ? 'refused' : 'busy'))
})

// 监听消失的自检：出现过多次「进程还在、端口已经不接连接」——界面全白，房间照跑。
// 判据只看「连上去还是被拒」：被拒才是端口没了；连上了但没回答，是循环忙，不判死。
// 监听丢失时**换一个 server 对象**，而不是在同一具尸体上再 listen 一次：
// 现场里 socket 已经在内核侧 CLOSED，Node 的句柄却还在、listening 仍是 true；
// 这种 handle 复用只会得到“回调成功、实际不能接连接”的僵尸。
// 这里只负责造新的、绑上、自证；旧 server 的拆除和连接清理由调用方做。
export const rebuildOnce = ({
  createServer,
  host = '127.0.0.1',
  port,
  timeoutMs = 8_000,
  verify = () => tcpProbe(host, port, 1_500).then(state => state === 'open'),
}) => new Promise(resolve => {
  let settled = false
  let timer = null
  const next = createServer()
  const finish = value => {
    if (settled) return
    settled = true
    if (timer !== null) clearTimeout(timer)
    next.off('error', onError)
    if (value.ok !== true) {
      try { next.close() } catch {}
    }
    resolve(value)
  }
  const onError = error => finish({ ok: false, error: String(error?.message ?? error) })
  timer = setTimeout(() => finish({ ok: false, error: 'listen 超时' }), timeoutMs)
  timer.unref?.()
  next.once('error', onError)
  try {
    next.listen(port, host, () => {
      // 绑上了不等于能服务：再自连一次，确认端口真的在接连接。
      void verify()
        .then(ok => finish(ok === true ? { ok: true, server: next } : { ok: false, error: '自连没有通过' }))
        .catch(error => finish({ ok: false, error: String(error?.message ?? error) }))
    })
  } catch (error) {
    finish({ ok: false, error: String(error?.message ?? error) })
  }
})

export const createListenerWatch = ({
  port,
  host = '127.0.0.1',
  intervalMs = 30_000,
  failures = 2,
  probe = null,
  onLost = null,
  log = message => logger.warn(message),
}) => {
  // 探活分两步，先问“端口还接不接连接”，再问“后面是不是 Lodge 自己”：
  // 被拒 = 监听没了；连上了却没回答 = 循环忙，不判死；别人占住端口 = 也算没了。
  const attempt = probe ?? (async () => {
    const state = await tcpProbe(host, port, 2_000)
    if (state === 'refused') return false
    if (state !== 'open') return true
    try {
      const response = await fetch(`http://${host}:${port}/api/ping`, { signal: AbortSignal.timeout(2_000) })
      if (!response.ok) return false
      // 答上来了但不是 Lodge：端口被别的服务占了，也算监听没了。
      const body = await response.json().catch(() => null)
      return body?.server === 'lodge'
    } catch {
      // 连得上、只是没来得及回答：先当作还活着，别把忙碌当成端口没了。
      return true
    }
  })
  let misses = 0
  let timer = null
  let stopped = false
  let reported = false

  const tick = async () => {
    if (stopped) return
    const ok = await attempt().catch(() => false)
    if (stopped) return
    if (ok) {
      misses = 0
      return
    }
    misses += 1
    if (misses < failures || reported) return
    reported = true
    log(`[lodge] 监听没了：${host}:${port} 连不上（连续 ${misses} 次）；进程还在，但已经不能服务。`)
    if (typeof onLost === 'function') onLost()
  }

  return {
    start() {
      if (timer !== null || stopped) return
      // 启动后先等一个间隔：listen 回调之后立刻连自己有时会抢在就绪前。
      timer = setInterval(() => { void tick() }, intervalMs)
      timer.unref?.()
    },
    stop() {
      stopped = true
      if (timer !== null) clearInterval(timer)
      timer = null
    },
    // 重建成功之后从头算：不清掉标记的话，下一次抖动再也不会叫人了。
    reset() {
      misses = 0
      reported = false
    },
    // 测试和排查用：手动跑一次。
    tick,
    get misses() { return misses },
  }
}
