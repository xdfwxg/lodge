// 真实环境冒烟：只读检查 Lodge、基座和本机模型路由，不建房间、不调模型。
// 用法：npm run smoke:real（可设 LODGE_URL、CREW_BASE_URL）。
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareShapes, shapeEndpoints } from '../server/base-shape.js'
import { DEFAULT_LODGE_URL, DEFAULT_BASE_URL } from '../shared/ports.js'

const baseShape = JSON.parse(readFileSync(fileURLToPath(new URL('../server/fixtures/base-shape.json', import.meta.url)), 'utf8'))

const lodgeUrl = (process.env.LODGE_URL ?? DEFAULT_LODGE_URL).replace(/\/+$/, '')
const baseUrl = (process.env.CREW_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, '')

const getJson = async url => {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) })
  const body = await response.json().catch(() => null)
  return { status: response.status, body }
}

const modelRoute = () => {
  try {
    const settings = JSON.parse(readFileSync(join(homedir(), '.claude', 'settings.json'), 'utf8'))
    return {
      ok: true,
      base: settings.env?.ANTHROPIC_BASE_URL ?? 'anthropic',
      model: settings.env?.ANTHROPIC_MODEL ?? '(默认)',
    }
  } catch {
    return { ok: false, base: '未知（没有本机 Claude 配置）', model: '未知' }
  }
}

const checks = []
const check = (name, ok, detail) => checks.push({ name, ok, detail })

try {
  const lodge = await getJson(`${lodgeUrl}/api/health`)
  check('Lodge', lodge.status === 200 && lodge.body?.runtime?.ok === true, `${lodgeUrl} · 房间 ${lodge.body?.runtime?.rooms ?? '?'} 间`)
  if (lodge.status === 200) {
    const state = await getJson(`${lodgeUrl}/api/state`)
    check('状态接口', state.status === 200 && Array.isArray(state.body?.rooms), `${state.body?.rooms?.length ?? 0} 间可读`)
  }
} catch (error) {
  check('Lodge', false, `${lodgeUrl} · ${error?.message ?? error}`)
}

try {
  const base = await getJson(`${baseUrl}/api/health`)
  check('基座', base.status === 200 && base.body?.ok === true, `${baseUrl} · ${base.body?.version ?? '?'}`)
  if (base.status === 200) {
    const [instances, bootstrap, config] = await Promise.all([
      getJson(`${baseUrl}/api/instances`),
      getJson(`${baseUrl}/api/bots?messages=0`),
      getJson(`${baseUrl}/api/config`),
    ])
    const live = shapeEndpoints({ instances: instances.body, bootstrap: bootstrap.body, config: config.body })
    const missing = Object.entries(baseShape.endpoints ?? {})
      .flatMap(([name, expected]) => compareShapes(expected, live[name]).missing.map(path => `${name}:${path}`))
    check('基座形状', missing.length === 0, missing.length === 0
      ? `与 ${baseShape.recordedAt ?? '录制版本'} 一致`
      : `少了 ${missing.slice(0, 5).join('、')}${missing.length > 5 ? ` 等 ${missing.length} 处` : ''}`)
  }
} catch (error) {
  check('基座', false, `${baseUrl} · ${error?.message ?? error}`)
}

const route = modelRoute()
check('模型路由', route.ok === true, `${route.base} · ${route.model}`)

for (const item of checks) console.log(`${item.ok ? '✔' : '✘'} ${item.name}：${item.detail}`)
const failed = checks.some(item => !item.ok)
if (failed && process.argv.includes('--notify')) {
  spawnSync('osascript', ['-e', `display notification "Lodge 或基座没有响应，详情见 ~/Library/Logs/Lodge/smoke.log" with title "Lodge 真实冒烟失败"`])
}
if (failed) process.exit(1)
