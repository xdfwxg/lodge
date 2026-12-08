import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { frameIssue, helloOf } from '../shared/base-contract.js'
import { DEFAULT_BASE_URL } from '../shared/ports.js'

const DEFAULT_BASE = DEFAULT_BASE_URL

// 同步桥：工作区端口是同步的（guard/result 在同步调用栈里对账），Node 没有同步 fetch。
// 这一段只做一次 HTTP POST，真正的 git 由基座在边界里跑；没有第二条执行路径。
// Electron 里服务以 ELECTRON_RUN_AS_NODE 起动，同一个进程就是 node。
const SYNC_BRIDGE = [
  "const input = JSON.parse(require('node:fs').readFileSync(0, 'utf8'))",
  "const http = require('node:http')",
  'const url = new URL(input.url)',
  'const body = JSON.stringify(input.payload)',
  'const finish = value => process.stdout.write(JSON.stringify(value), () => process.exit(0))',
  'const request = http.request({',
  '  hostname: url.hostname, port: url.port, path: url.pathname, method: "POST",',
  '  headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) },',
  '  timeout: input.timeout,',
  '}, response => {',
  '  let text = ""',
  '  response.setEncoding("utf8")',
  '  response.on("data", chunk => { text += chunk })',
  '  response.on("end", () => finish({ status: response.statusCode, body: text }))',
  '})',
  'request.on("timeout", () => request.destroy(new Error("timeout")))',
  'request.on("error", error => finish({ status: 0, error: String((error && error.message) || error) }))',
  'request.end(body)',
].join('\n')

// 状态码是协议事实，随错误一起交上去：谁要判断“这个东西还在不在”，认状态，不认措辞。
// 基座换语言、改文案都不影响这个判断。
const failure = (response, path, body) => Object.assign(
  new Error(`base ${response.status} ${path}: ${body.slice(0, 200)}`),
  { status: response.status },
)

export function createBaseClient({ baseUrl = process.env.CREW_BASE_URL ?? DEFAULT_BASE } = {}) {
  const json = async (path, { timeout = 5_000, ...init } = {}) => {
    const response = await fetch(new URL(path, baseUrl), { ...init, signal: AbortSignal.timeout(timeout) })
    const body = await response.text()
    if (!response.ok) throw failure(response, path, body)
    return body === '' ? null : JSON.parse(body)
  }

  const raw = async (path, { timeout = 30_000, ...init } = {}) => {
    const response = await fetch(new URL(path, baseUrl), { ...init, signal: AbortSignal.timeout(timeout) })
    if (!response.ok) {
      const body = await response.text()
      throw failure(response, path, body)
    }
    return {
      bytes: Buffer.from(await response.arrayBuffer()),
      mime: response.headers.get('content-type') ?? 'application/octet-stream',
    }
  }

  // 基座自带哪些渲染能力（SVG → PNG 的二进制路径随健康检查回来）。短缓存：建房时才用，
  // 基座晚起来也不会把一次失败记成“没有这个能力”。
  const renderInfo = (() => {
    let cached = null
    let at = 0
    return async () => {
      if (cached !== null && Date.now() - at < 5_000) return cached
      try {
        const health = await json('/api/health')
        cached = health?.render ?? null
        at = Date.now()
        return cached
      } catch {
        return cached
      }
    }
  })()

  const runSandboxed = ({ work, command, timeoutMs = 120_000, roots = [] } = {}) => json('/api/sandbox/run', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ work, command, timeoutMs, roots }),
    timeout: timeoutMs + 5_000,
  })
  const shellQuote = value => `'${String(value).replaceAll("'", "'\\''")}'`

  return {
    baseUrl,
    bootstrap: () => json('/api/bots?messages=0'),
    health: () => json('/api/health'),
    renderInfo,
    // 预览用的 SVG 渲染：调用基座声明的渲染器。渲染器不存在就如实回 null，
    // 预览是可选的，不能让验收因此开不了场。
    renderSvg: async ({ root, file, out, width, height, scale = 1, background = null, timeoutMs = 120_000 } = {}) => {
      if (typeof file !== 'string' || typeof out !== 'string' || file === '' || out === '') return null
      const args = [file, out]
      if (Number.isInteger(width)) args.push('--width', String(width))
      if (Number.isInteger(height)) args.push('--height', String(height))
      if (scale !== 1) args.push('--scale', String(scale))
      if (typeof background === 'string' && background !== '') args.push('--background', background)
      args.push('--json')
      // 工作区里有基座放进来的渲染器时，走基座的受限执行：进程树、内存、磁盘和断网都由基座守。
      // 没有这份副本（测试/老房间）才回退到基座目录里的二进制。
      const localBin = typeof root === 'string' && root !== ''
        ? join(root, '.lodge', 'bin', process.platform === 'win32' ? 'lodge-render.exe' : 'lodge-render')
        : ''
      if (localBin !== '' && existsSync(localBin)) {
        const command = [localBin, ...args].map(shellQuote).join(' ')
        const result = await runSandboxed({ work: root, command, roots: [root], timeoutMs })
        if (result?.code !== 0) {
          throw new Error(`SVG 渲染失败：${String(result?.stderr ?? result?.stdout ?? '').trim().slice(-400)}`)
        }
        const line = String(result?.stdout ?? '').trim().split('\n').filter(Boolean).at(-1) ?? ''
        try {
          return JSON.parse(line)
        } catch {
          return null
        }
      }
      const info = await renderInfo()
      if (info?.svg !== true || typeof info.bin !== 'string' || !existsSync(info.bin)) return null
      const result = spawnSync(info.bin, args, { encoding: 'utf8', timeout: timeoutMs })
      if (result.status !== 0) {
        throw new Error(`SVG 渲染失败：${String(result.stderr ?? result.stdout ?? '').trim().slice(-400)}`)
      }
      const line = String(result.stdout ?? '').trim().split('\n').filter(Boolean).at(-1) ?? ''
      try {
        return JSON.parse(line)
      } catch {
        return null
      }
    },
    // 图片审计由基座做：PNG 解码和像素统计不依赖 macOS sips，也不在 Lodge 里 spawn 二进制。
    // 基座不在或没有这个端点时返回 null，预览仍然继续，只是没有审计数字。
    auditPng: async ({ file, roots = [], timeoutMs = 10_000 } = {}) => {
      if (typeof file !== 'string' || file === '') return null
      try {
        return await json('/api/render/audit', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ file, roots }),
          timeout: timeoutMs,
        })
      } catch {
        return null
      }
    },
    // 发现只读记录；要跑探针必须显式开口——列表不会替用户执行程序。
    probeInstances: (kinds = []) => json('/api/instances/probe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kinds }),
      timeout: 30_000,
    }),

    // 图片能力要真看一眼：只在图片任务/用户明确检查时跑，不混进普通列表。
    probeVision: kind => json('/api/instances/vision', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind }),
      timeout: 90_000,
    }),

    // 自动注册：跑冒烟回合、写出画像。会执行用户机器上的命令，只在用户点了“注册”时调。
    registerInstance: (payload = {}) => json('/api/instances/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      timeout: 180_000,
    }),

    // 基座自己的附件库：图片走原生视觉输入，文件按路径交给能读文件的人。
    uploadImage: (bytes, mime) => json('/api/attachments', {
      method: 'POST',
      headers: { 'content-type': mime },
      body: bytes,
      timeout: 30_000,
    }),

    uploadFile: (bytes, name, mime) => json(`/api/files?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { 'content-type': mime || 'application/octet-stream' },
      body: bytes,
      timeout: 60_000,
    }),

    attachment: name => raw(`/api/attachments/${encodeURIComponent(name)}`, { timeout: 15_000 }),
    deleteAttachment: name => json(`/api/attachments/${encodeURIComponent(name)}`, { method: 'DELETE', timeout: 15_000 }),

    // 输入组：产品给组 id 和附件名，基座只把字节物化到引擎可读的只读根。
    // 产品层叫 inputId；基座端点叫 groupId，映射只在这一层。
    materializeInputs: async ({ inputId, files }) => {
      const result = await json('/api/inputs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ groupId: inputId, files }),
        timeout: 30_000,
      })
      return {
        ...result,
        inputId: typeof result?.groupId === 'string' ? result.groupId : inputId,
      }
    },
    deleteInputs: inputId => json(`/api/inputs/${encodeURIComponent(inputId)}`, {
      method: 'DELETE',
      timeout: 15_000,
    }),

    config: () => json('/api/config'),

    patchConfig: payload => json('/api/config', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      timeout: 10_000,
    }),

    skillsLibrary: () => json('/api/skills-library'),

    readLibrarySkill: name => json(`/api/skills-library/${encodeURIComponent(name)}`),

    importLibrarySkill: text => json('/api/skills-library', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
      timeout: 15_000,
    }),

    deleteLibrarySkill: name => json(`/api/skills-library/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    }),
    approveLibrarySkill: name => json(`/api/skills-library/${encodeURIComponent(name)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
      timeout: 10_000,
    }),

    instances: () => json('/api/instances'),

    threadMessages: (threadId, limit = 1000) => json(`/api/threads/${threadId}/messages?limit=${limit}`),

    sendGroupMessage: (groupId, text, { sendId, mentions = [], sessionScope = '', inputGroups = [] } = {}) => json(`/api/groups/${groupId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text,
        ...(sendId === undefined ? {} : { sendId }),
        ...(mentions.length === 0 ? {} : { mentions }),
        // 产品给的会话范围：基座只比较，不解释；空串保持旧行为（按线程续跑）。
        ...(sessionScope === '' ? {} : { sessionScope }),
        // 输入组：基座只解析组和文件，不认房间。
        ...(inputGroups.length === 0 ? {} : { inputGroups }),
      }),
      timeout: 15_000,
    }),

    setGroupHold: (groupId, botId, held) => json(`/api/groups/${groupId}/holds`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ botId, held }),
      timeout: 10_000,
    }),

    steerGroupQueue: (groupId, queueId) => json(`/api/groups/${groupId}/queue/${queueId}/steer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      timeout: 10_000,
    }),

    cancelGroupQueue: (groupId, queueId) => json(`/api/groups/${groupId}/queue/${queueId}`, {
      method: 'DELETE',
      timeout: 10_000,
    }),

    respondToCard: (threadId, requestId, behavior, message) => json(`/api/threads/${threadId}/respond`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId,
        behavior,
        ...(typeof message === 'string' && message !== '' ? { message } : {}),
      }),
      timeout: 10_000,
    }),

    createBot: payload => json('/api/bots', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      timeout: 20_000,
    }),

    patchBot: (botId, payload) => json(`/api/bots/${botId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      timeout: 20_000,
    }),

    mcpServers: () => json('/api/mcp/servers'),

    createMcpServer: payload => json('/api/mcp/servers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      timeout: 10_000,
    }),

    updateMcpServer: (name, payload) => json(`/api/mcp/servers/${encodeURIComponent(name)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      timeout: 10_000,
    }),

    patchMcpServer: (name, payload) => json(`/api/mcp/servers/${encodeURIComponent(name)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      timeout: 10_000,
    }),

    deleteMcpServer: name => json(`/api/mcp/servers/${encodeURIComponent(name)}`, {
      method: 'DELETE',
      timeout: 10_000,
    }),

    deleteBot: botId => json(`/api/bots/${botId}`, { method: 'DELETE', timeout: 10_000 }),

    setBotSkills: (botId, skills) => json(`/api/bots/${botId}/skills-library`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ skills }),
      timeout: 10_000,
    }),

    interruptBot: (botId, body = {}) => json(`/api/bots/${botId}/interrupt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      timeout: 10_000,
    }),

    // 受限执行：证明/反例由基座在边界里跑。work 必须在基座声明的工作根下，整轮不出网。
    // roots 与 git/截图同一条规则：这次要碰的目录由调用方声明，基座不猜。
    runSandboxed,

    // 受控 git：工作区的同步调用栈走这里。桥只发一次 HTTP；git 由基座在边界里跑
    // （进程树、RLIMIT、不出网、超时杀进程组）。roots 是这次调用要碰的目录声明。
    runGitSync: ({ work, args, roots = [], timeoutMs = 120_000 } = {}) => {
      const bridged = spawnSync(process.execPath, ['-e', SYNC_BRIDGE], {
        input: JSON.stringify({
          url: new URL('/api/sandbox/git', baseUrl).href,
          payload: { work, args, roots, timeoutMs },
          timeout: timeoutMs + 5_000,
        }),
        encoding: 'utf8',
        timeout: timeoutMs + 20_000,
        maxBuffer: 32 * 1024 * 1024,
      })
      if (bridged.error !== undefined) throw new Error(`base 同步请求失败：${bridged.error.message}`)
      if (bridged.status !== 0) {
        throw new Error(`base 同步请求失败（exit ${bridged.status}）：${String(bridged.stderr ?? '').slice(0, 200)}`)
      }
      let answer = null
      try {
        answer = JSON.parse(String(bridged.stdout ?? ''))
      } catch {}
      if (answer === null || typeof answer.status !== 'number') {
        throw new Error(`base 同步请求没有可读的回答：${String(bridged.stdout ?? '').slice(0, 200)}`)
      }
      if (answer.status === 0) {
        throw new Error(`base 同步请求失败：${String(answer.error ?? '连不上')}`)
      }
      if (answer.status === 404) {
        // 基座比产品旧：这个端点不存在是部署事实，不是临时故障——重试一万次也不会变。
        throw Object.assign(
          new Error('基座版本比产品旧：没有 /api/sandbox/git；重建并重启基座后再继续'),
          { code: 'base-outdated', status: 404 },
        )
      }
      if (answer.status < 200 || answer.status >= 300) {
        throw failure({ status: answer.status }, '/api/sandbox/git', String(answer.body ?? answer.error ?? ''))
      }
      return JSON.parse(answer.body === '' ? 'null' : answer.body)
    },

    // 受控 git 在不在：404 是部署事实（后台比应用旧），连不上是另一件事。
    // 三态，不把“没连上”说成“版本旧”。
    sandboxGitState: async () => {
      try {
        const response = await fetch(new URL('/api/sandbox/git', baseUrl), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
          signal: AbortSignal.timeout(3_000),
        })
        return response.status === 404 ? 'outdated' : 'ok'
      } catch {
        return 'unreachable'
      }
    },

    // 截图渲染：基座登记过的平台执行者；本机没有浏览器时回 {out: null}。
    // roots 是这次调用要碰的目录（页面和输出所在的工作副本）：由调用方声明，基座不猜。
    // bundle 让基座先把本地 CSS/图片/字体内联；view=bottom 截页底。
    capture: ({ file, out, width = 1200, height = 900, timeoutMs = 120_000, roots = [], bundle = false, view = null } = {}) => json('/api/sandbox/capture', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        file,
        out,
        width,
        height,
        timeoutMs,
        roots,
        ...(bundle ? { bundle: true } : {}),
        ...(view ? { view } : {}),
      }),
      timeout: timeoutMs + 10_000,
    }),

    createGroup: payload => json('/api/groups', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      timeout: 15_000,
    }),

    patchGroup: (groupId, payload) => json(`/api/groups/${groupId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      timeout: 15_000,
    }),

    setupGroup: (groupId, payload) => json(`/api/groups/${groupId}/setup`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      timeout: 15_000,
    }),

    patchGroupTask: (groupId, threadId, payload) => json(`/api/groups/${groupId}/tasks/${threadId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      timeout: 15_000,
    }),

    deleteGroup: groupId => json(`/api/groups/${groupId}`, { method: 'DELETE', timeout: 10_000 }),

    // since：上一次拿到的游标（`streamId:seq`）。基座认同一个 streamId 才续传；
    // 换了基座进程就从头开始，并在 hello 里如实说 `resumed:false`。
    // onHello / onCursor 让调用方知道“接着上次了没有”，以及游标走到哪了。
    async watchEvents({ onFrame, onFrameError = null, onState, onHello = null, onCursor = null, since = null, threads = null, signal, retryMs = 2_000 }) {
      // 退避计时器不能自己把进程钉住：停机时这条循环已经该结束了，等它的 5 秒没有意义。
      const wait = ms => new Promise(resolve => {
        const timer = setTimeout(resolve, ms)
        timer.unref?.()
      })
      let lastEventId = typeof since === 'string' && since !== '' ? since : null
      // 重连退避：连接断了先等 2 秒，连着断就翻倍，封顶 30 秒，连上之后恢复。
      // 每 2 秒一条新连接会在基座忙碌时堆成连接风暴（真实现场：30 分钟 800 多个 socket）。
      let failures = 0
      while (!signal?.aborted) {
        // 每条连接自己的 AbortController：断开、出错、重连之前都要把它读的一端关掉。
        // 只靠外面那一个 signal，重连时旧连接的 body 没人取消，socket 会一直挂在进程里
        // （真实现场：一次半小时的会话攒了 800 多个 CLOSED socket，最后把监听挤死）。
        const connection = new AbortController()
        const stop = () => connection.abort()
        signal?.addEventListener?.('abort', stop, { once: true })
        let reader = null
        try {
          const url = new URL('/api/events', baseUrl)
          // 只要这些线程的帧：不写就收整条火线，由调用方自己过滤。
          if (Array.isArray(threads) && threads.length > 0) url.searchParams.set('threads', threads.join(','))
          const response = await fetch(url, {
            signal: connection.signal,
            headers: {
              accept: 'text/event-stream',
              ...(lastEventId === null ? {} : { 'last-event-id': lastEventId }),
            },
          })
          if (!response.ok || response.body === null) throw new Error(`events ${response.status}`)
          failures = 0
          // “已连接”等第一块到齐再说：基座的第一块是 hello，里面有“接着上次没有”。
          // 先报 connected 会让调用方在还不知道是否续上的时候就做一次全量同步。
          let announced = false
          const announce = resumed => {
            if (announced) return
            announced = true
            onState?.({ connected: true, error: null, resumed })
          }
          reader = response.body.getReader()
          const decoder = new TextDecoder()
          let buffer = ''
          while (true) {
            const { value, done } = await reader.read()
            if (done) {
              // 基座重启时先关连接再退：对读端就是一次干净的结束，不是异常。
              // 这也是断线，必须报出去——否则界面一直显示“已连接”，直到重连失败才发现。
              if (signal?.aborted) return
              onState?.({ connected: false, error: 'stream ended' })
              break
            }
            buffer += decoder.decode(value, { stream: true })
            let cut
            while ((cut = buffer.indexOf('\n\n')) >= 0) {
              const block = buffer.slice(0, cut)
              buffer = buffer.slice(cut + 2)
              const lines = block.split('\n')
              const eventId = lines.find(line => line.startsWith('id:'))?.slice(3).trim() ?? null
              const eventName = lines.find(line => line.startsWith('event:'))?.slice(6).trim() ?? ''
              const data = lines
                .filter(line => line.startsWith('data:'))
                .map(line => line.slice(5).trimStart())
                .join('\n')
              // 基座每条流开头的 hello：带游标与“是不是接着上次”。它没有 id，必须先拦下来，
              // 否则会被当成一条普通帧喂给业务。
              if (eventName === 'hello') {
                let parsed = null
                try {
                  parsed = data === '' ? null : JSON.parse(data)
                } catch (error) {
                  onFrameError?.({ kind: 'hello', error: String(error?.message ?? error) })
                }
                // 形状只有一份定义（shared/base-contract.js）：hello 就是 kind=hello 的对象。
                const hello = helloOf(parsed)
                if (parsed !== null && hello === null) onFrameError?.({ kind: 'hello', error: 'not a hello frame', data: data.slice(0, 200) })
                announce(hello?.resumed === true)
                onHello?.(hello)
                continue
              }
              announce(null)
              if (data === '') {
                if (eventId !== null && eventId !== '') {
                  lastEventId = eventId
                  try { onCursor?.(eventId) } catch {}
                }
                continue
              }
              // 游标先推进再看内容：一帧读不懂也不能让它卡住后续所有帧。
              if (eventId !== null && eventId !== '') {
                lastEventId = eventId
                try { onCursor?.(eventId) } catch {}
              }
              let frame
              try {
                frame = JSON.parse(data)
              } catch (error) {
                onFrameError?.({ kind: 'parse', error: String(error?.message ?? error) , data: data.slice(0, 200) })
                continue
              }
              // 接缝的形状在这里一次校验：缺 kind、缺 threadId 的帧不送业务，留一条事实。
              const issue = frameIssue(frame)
              if (issue !== null) {
                onFrameError?.({ kind: 'contract', error: issue, data: data.slice(0, 200) })
                continue
              }
              try {
                onFrame?.(frame)
              } catch (error) {
                // 一个房间的处理函数出错，不能拆掉整条流、把所有房间拖进重连。
                onFrameError?.({ kind: 'handler', error: String(error?.message ?? error), frame })
              }
            }
          }
        } catch (error) {
          if (signal?.aborted) return
          failures += 1
          onState?.({ connected: false, error: String(error?.message ?? error) })
        } finally {
          signal?.removeEventListener?.('abort', stop)
          try {
            await reader?.cancel()
          } catch {}
          connection.abort()
          reader = null
        }
        if (signal?.aborted) return
        await wait(Math.min(30_000, retryMs * 2 ** Math.min(failures, 4)))
      }
    },
  }
}
