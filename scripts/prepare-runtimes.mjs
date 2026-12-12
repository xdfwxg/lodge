import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// 纯净包：不随包带任何 agent runtime，用用户自己装好的 CLI。目录要留着，
// electron-builder 的 extraResources 需要一个存在的来源。
if (process.argv.includes('--none')) {
  rmSync(join(process.cwd(), 'build', 'runtimes'), { recursive: true, force: true })
  mkdirSync(join(process.cwd(), 'build', 'runtimes'), { recursive: true })
  console.log('runtimes: clean build (none bundled)')
  process.exit(0)
}

const PLATFORM = process.env.LODGE_RUNTIME_PLATFORM ?? process.platform
const ARCH = process.env.LODGE_RUNTIME_ARCH ?? process.arch
const FORCE = process.argv.includes('--force')
const platformName = PLATFORM === 'win32' ? 'windows' : PLATFORM
const ext = PLATFORM === 'win32' ? 'zip' : 'tar.gz'
const root = process.cwd()
const cacheRoot = join(root, 'build', 'runtime-cache')
const runtimesRoot = join(root, 'build', 'runtimes')

const RUNTIMES = [
  {
    id: 'pi',
    name: 'Pi',
    // 1.10.0 用真实回合验过：普通回复、严格档 shell、用量回执都成立；判定工具那步的冒烟
    // 在本机和 1.6.1 一样超时（环境问题），不是版本差异。
    version: '1.10.0',
    release: 'https://github.com/earendil-works/pi/releases/download/v{version}',
    checksums: 'SHA256SUMS',
    asset: 'pi-{platform}-{arch}.{ext}',
    // macOS/Linux 的包把二进制放在 pi/ 下；Windows 的 zip 直接以 pi.exe 为根。
    archiveRoot: PLATFORM === 'win32' ? '' : 'pi',
    binary: PLATFORM === 'win32' ? 'pi.exe' : 'pi',
    license: 'third_party/pi-LICENSE.txt',
  },
]

const expand = (template, runtime, version) => template
  .replaceAll('{version}', version)
  .replaceAll('{platform}', platformName)
  .replaceAll('{arch}', ARCH)
  .replaceAll('{ext}', ext)

const download = async (url, file) => {
  const response = await fetch(url, { redirect: 'follow' })
  if (!response.ok) throw new Error(`download ${url}: HTTP ${response.status}`)
  writeFileSync(file, Buffer.from(await response.arrayBuffer()))
}

const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex')

for (const runtime of RUNTIMES) {
  const version = process.env[`LODGE_RUNTIME_${runtime.id.toUpperCase()}_VERSION`] ?? runtime.version
  const destDir = join(runtimesRoot, runtime.id)
  const destBinary = join(destDir, runtime.binary)

  let current = null
  try {
    if (existsSync(destBinary)) current = JSON.parse(readFileSync(join(destDir, 'runtime.json'), 'utf8')).version
  } catch {}
  if (!FORCE && current === version) {
    if (runtime.license && !existsSync(join(destDir, 'LICENSE'))) {
      cpSync(join(root, runtime.license), join(destDir, 'LICENSE'))
    }
    writeFileSync(join(destDir, 'runtime.json'), JSON.stringify({
      id: runtime.id,
      name: runtime.name,
      version,
      binary: runtime.binary,
    }, null, 2) + '\n')
    console.log(`${runtime.id}: already bundled ${version}`)
    continue
  }

  // 缓存按版本分开：同名资产在不同版本里内容不同，混用会拿旧文件去对新的 SHA256SUMS。
  const cacheDir = join(cacheRoot, runtime.id, version)
  const asset = expand(runtime.asset, runtime, version)
  const baseUrl = expand(runtime.release, runtime, version)
  const assetPath = join(cacheDir, asset)
  const sumsPath = join(cacheDir, runtime.checksums)
  mkdirSync(cacheDir, { recursive: true })
  if (!existsSync(assetPath) || !existsSync(sumsPath)) {
    console.log(`${runtime.id}: downloading ${version} (${asset})`)
    await download(`${baseUrl}/${runtime.checksums}`, sumsPath)
    await download(`${baseUrl}/${asset}`, assetPath)
  }

  const expected = readFileSync(sumsPath, 'utf8')
    .split('\n')
    .map(line => line.trim().split(/\s+/))
    .find(parts => parts[1] === asset)?.[0]
  if (expected === undefined) throw new Error(`${runtime.id}: ${runtime.checksums} does not list ${asset}`)
  const actual = sha256(assetPath)
  if (actual !== expected) throw new Error(`${runtime.id}: checksum mismatch for ${asset}`)

  const tmpDir = join(cacheDir, 'extract')
  rmSync(tmpDir, { recursive: true, force: true })
  mkdirSync(tmpDir, { recursive: true })
  execFileSync('tar', ['-xf', assetPath, '-C', tmpDir], { stdio: 'inherit' })
  const extracted = runtime.archiveRoot ? join(tmpDir, runtime.archiveRoot) : tmpDir
  if (!existsSync(join(extracted, runtime.binary))) {
    throw new Error(`${runtime.id}: ${asset} does not contain ${runtime.binary}`)
  }
  rmSync(destDir, { recursive: true, force: true })
  cpSync(extracted, destDir, { recursive: true })
  if (PLATFORM !== 'win32') chmodSync(destBinary, 0o755)
  if (runtime.license) cpSync(join(root, runtime.license), join(destDir, 'LICENSE'))
  writeFileSync(join(destDir, 'runtime.json'), JSON.stringify({
    id: runtime.id,
    name: runtime.name,
    version,
    binary: runtime.binary,
  }, null, 2) + '\n')
  rmSync(tmpDir, { recursive: true, force: true })
  console.log(`${runtime.id}: bundled ${version} at ${destDir}`)
}
