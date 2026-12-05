export const chooseDirectory = async () => {
  const picker = globalThis.lodge?.chooseDirectory
  if (typeof picker === 'function') {
    const picked = await picker()
    return typeof picked === 'string' && picked.trim() !== '' ? picked : null
  }
  const response = await fetch('/api/system/choose-directory', { method: 'POST' })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error ?? '文件夹没能选上')
  return typeof data.path === 'string' && data.path.trim() !== '' ? data.path : null
}

export const chooseFile = async () => {
  const picker = globalThis.lodge?.chooseFile
  if (typeof picker === 'function') {
    const picked = await picker()
    return typeof picked === 'string' && picked.trim() !== '' ? picked : null
  }
  const response = await fetch('/api/system/choose-file', { method: 'POST' })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error ?? '程序没能选上')
  return typeof data.path === 'string' && data.path.trim() !== '' ? data.path : null
}

// 接入一台没接的引擎：跑一次冒烟、把画像写进用户目录。只由用户主动触发。
export const registerEngine = async ({ id = '', path = '' } = {}) => {
  const target = '/api/engines/register'
  const payload = {
    ...(typeof id === 'string' && id.trim() !== '' ? { id: id.trim() } : {}),
    ...(typeof path === 'string' && path.trim() !== '' ? { path: path.trim() } : {}),
  }
  const bridge = globalThis.lodge?.request
  const response = typeof bridge === 'function'
    ? await bridge(target, payload).then(result => ({
      ok: result?.ok === true,
      status: Number(result?.status ?? 0),
      body: result?.body ?? {},
    }))
    : await fetch(target, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }).then(async raw => ({
      ok: raw.ok,
      status: raw.status,
      body: await raw.json().catch(() => ({})),
    }))
  if (!response.ok) {
    throw new Error(response.body?.error ?? `没能接入这台程序（HTTP ${response.status}）`)
  }
  return Array.isArray(response.body.engines) ? response.body.engines : []
}

// 检查本机引擎：会执行用户机器上的命令，所以只在真实需要时调（打开建房流程、登录后）。
// 桌面版的写操作必须走主进程桥：动作令牌只在主进程里，渲染层直接 fetch 会被拒绝。
export const checkEngines = async (kinds = []) => {
  const path = '/api/engines/check'
  const payload = { kinds }
  const bridge = globalThis.lodge?.request
  const response = typeof bridge === 'function'
    ? await bridge(path, payload).then(result => ({
      ok: result?.ok === true,
      status: Number(result?.status ?? 0),
      body: result?.body ?? {},
    }))
    : await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }).then(async raw => ({
      ok: raw.ok,
      status: raw.status,
      body: await raw.json().catch(() => ({})),
    }))
  if (!response.ok) {
    throw new Error(response.body?.error ?? `没能检查这台电脑上的 Agent（HTTP ${response.status}）`)
  }
  return Array.isArray(response.body.engines) ? response.body.engines : []
}

export const loginRuntime = async id => {
  const login = globalThis.lodge?.loginRuntime
  if (typeof login !== 'function') throw new Error('内置 Agent 登录只支持 Lodge 桌面版')
  const result = await login(id)
  if (result?.ok === false) throw new Error(result.error ?? '没能打开登录')
}

export const openPath = async target => {
  const opener = globalThis.lodge?.openPath
  if (typeof opener === 'function') {
    const result = await opener(target)
    if (result?.ok === false) throw new Error(result.error ?? '没能打开')
    return
  }
  const response = await fetch('/api/system/open-path', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: target }),
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error ?? '没能打开')
}

// 桌面桥的窄口：界面只通过这里发通知、同步菜单和订阅系统命令。
export const requestAttention = payload => globalThis.lodge?.attention?.(payload)
export const syncRoomMenu = rooms => globalThis.lodge?.syncRooms?.(rooms)
export const onOpenRoom = handler => globalThis.lodge?.onOpenRoom?.(handler) ?? null
export const onCommand = handler => globalThis.lodge?.onCommand?.(handler) ?? null
