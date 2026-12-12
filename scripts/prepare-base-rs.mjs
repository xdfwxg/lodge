// 打包只带我们自己构建的 Rust 基座：cargo build，然后把二进制放进 build/base-rs。
// 二进制按本机目标构建，不交叉编译：macOS 产 zip，Windows 产安装包，各自在本机构建。
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const profile = process.env.LODGE_BASE_RS_PROFILE === 'debug' ? 'debug' : 'release'
// 基座二进制要和它自带的渲染器一起发：健康检查按“同一个目录”找 lodge-render。
const suffix = process.platform === 'win32' ? '.exe' : ''
const names = ['lodge-base-slice', 'lodge-render'].map(name => `${name}${suffix}`)
const cargo = process.env.CARGO_BIN ?? 'cargo'
const path = [
  join(process.env.HOME ?? '', '.cargo', 'bin'),
  '/usr/local/bin',
  '/opt/homebrew/bin',
  process.env.PATH ?? '',
].filter(Boolean).join(':')

execFileSync(cargo, [
  'build',
  '--manifest-path', join(root, 'base-rs', 'Cargo.toml'),
  ...(profile === 'release' ? ['--release'] : []),
], { stdio: 'inherit', env: { ...process.env, PATH: path } })

const destRoot = join(root, 'build', 'base-rs')
rmSync(destRoot, { recursive: true, force: true })
mkdirSync(destRoot, { recursive: true })
for (const name of names) {
  const built = join(root, 'base-rs', 'target', profile, name)
  if (!existsSync(built)) {
    console.error(`没有找到构建产物：${built}`)
    process.exit(1)
  }
  const dest = join(destRoot, name)
  copyFileSync(built, dest)
  // Windows 不看可执行位；chmod 在那里没有意义。
  if (process.platform !== 'win32') chmodSync(dest, 0o755)
}
console.log(`base bundled: ${destRoot} (${profile})`)
