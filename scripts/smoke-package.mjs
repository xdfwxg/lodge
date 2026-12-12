import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { packageArgs, packageLayout } from './package-layout.mjs'
import { DEFAULT_BASE_URL } from '../shared/ports.js'

const { app: appPath, clean } = packageArgs(process.argv.slice(2))
const app = resolve(appPath)
const layout = packageLayout({ app, runtimes: !clean })
for (const file of layout.required) {
  if (!existsSync(join(layout.resources, file))) throw new Error(`missing packaged file: ${file}`)
}

const dataDir = mkdtempSync(join(tmpdir(), 'lodge-package-smoke-'))
const port = await new Promise((resolvePort, reject) => {
  const probe = createServer()
  probe.once('error', reject)
  probe.listen(0, '127.0.0.1', () => {
    const chosen = probe.address().port
    probe.close(() => resolvePort(chosen))
  })
})
const child = spawn(layout.binary, [join(layout.resources, 'app', 'server', 'index.js')], {
  env: {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    CREW_PORT: String(port),
    CREW_DATA_DIR: dataDir,
    CREW_BASE_URL: DEFAULT_BASE_URL,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let output = ''
child.stdout.on('data', chunk => { output += chunk.toString() })
child.stderr.on('data', chunk => { output += chunk.toString() })

try {
  const deadline = Date.now() + 30_000
  let healthy = false
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`)
      const body = await response.json().catch(() => ({}))
      if (response.ok && body.server === 'lodge') {
        healthy = true
        break
      }
    } catch {}
    await new Promise(resolveWait => setTimeout(resolveWait, 500))
  }
  if (!healthy) throw new Error(`packaged server did not answer\n${output}`)
  console.log('package smoke: ok')

  // --gui 直接启动打包后的桌面程序：窗口能连上它自己的服务并渲染，才算这个包能用。
  if (process.argv.includes('--gui')) {
    const { _electron: electron } = await import('@playwright/test')
    const { startFakeBase } = await import('./fake-base.mjs')
    const base = await startFakeBase()
    let launched = null
    try {
      launched = await electron.launch({
        executablePath: layout.binary,
        args: [],
        env: {
          ...process.env,
          LODGE_SMOKE: '1',
          LODGE_USER_DATA_DIR: join(dataDir, 'userData'),
          CREW_BASE_URL: base.url,
        },
        timeout: 60_000,
      })
      const page = await launched.firstWindow({ timeout: 60_000 })
      await page.waitForFunction(() => {
        const rootNode = document.querySelector('#root')
        return rootNode !== null && rootNode.children.length > 0
      }, null, { timeout: 60_000 })
      const title = await page.title()
      if (title !== 'Lodge') throw new Error(`packaged window title: ${title}`)
      console.log('package gui smoke: ok')
    } finally {
      try { await launched?.close() } catch {}
      await base.close()
    }
  }
} finally {
  child.kill('SIGTERM')
  rmSync(dataDir, { recursive: true, force: true })
}
