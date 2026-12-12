// 打包时把 server 的运行时依赖复制到 resources/app/node_modules。
// server 在 asar 外运行，Node 的模块解析不会进 app.asar；只把依赖装进 asar 不够，
// 装到别处（/Applications 等）就会 ERR_MODULE_NOT_FOUND。
// 依赖集合从源码的静态导入推导，递归带上包自己的 dependencies，漏一个就让打包失败。
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const destRoot = join(root, 'build', 'server-deps', 'node_modules')
const SOURCE = /\.(?:js|mjs)$/

// 静态 import / export ... from 的裸包名；内置模块、相对路径和 URL 不算。
const STATIC = /(?:^|[\s;{}])import\s+(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]|(?:^|[\s;{}])export\s+[^'"]*?\sfrom\s+['"]([^'"]+)['"]/gm

export const bareImportsOf = source => {
  const found = new Set()
  for (const match of String(source).matchAll(STATIC)) {
    const specifier = match[1] ?? match[2] ?? ''
    if (specifier === '' || specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('node:') || specifier.includes(':')) continue
    const parts = specifier.split('/')
    found.add(specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0])
  }
  return [...found].sort()
}

const sourceFilesOf = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const path = join(dir, entry.name)
  if (entry.isDirectory()) return sourceFilesOf(path)
  return SOURCE.test(entry.name) && !entry.name.endsWith('.test.js') ? [path] : []
})

const packageOf = name => {
  const dir = join(root, 'node_modules', name)
  const manifest = join(dir, 'package.json')
  if (!existsSync(manifest)) {
    console.error(`server 依赖没有安装：${name}（先 npm ci）`)
    process.exit(1)
  }
  return { dir, pkg: JSON.parse(readFileSync(manifest, 'utf8')) }
}

const main = () => {
  const names = new Set()
  for (const file of sourceFilesOf(join(root, 'server'))) {
    for (const name of bareImportsOf(readFileSync(file, 'utf8'))) names.add(name)
  }
  // 包自己的运行时依赖也要跟着走；devDependencies 不进包。
  const copied = new Map()
  const queue = [...names]
  while (queue.length > 0) {
    const name = queue.shift()
    if (copied.has(name)) continue
    const { dir, pkg } = packageOf(name)
    copied.set(name, dir)
    for (const dep of Object.keys(pkg.dependencies ?? {})) {
      if (!copied.has(dep)) queue.push(dep)
    }
  }
  rmSync(destRoot, { recursive: true, force: true })
  mkdirSync(destRoot, { recursive: true })
  for (const [name, dir] of copied) cpSync(dir, join(destRoot, name), { recursive: true })
  console.log(`server deps bundled: ${[...copied.keys()].join(', ')}`)
}

// 被测试导入时不执行；只有直接跑这个文件才打包。
const invoked = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invoked) main()
