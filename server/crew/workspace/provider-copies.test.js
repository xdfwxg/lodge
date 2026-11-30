// 副本端口的契约：每个注册的工作区实现都必须回答三件事，并且副本落在自己的根里——
//   probeWorktree({path}) → 'ok' | 'missing' | 'broken' | 'skip'
//   refreshReviewCopy({path, branch, source, from}) → 刷到这一拍，失败可抛
//   repairReviewCopy({path, source, from}) → 坏了/没了就地重建，返回能否可用
// “什么时候刷新、什么时候重建”只在 workspace/copies.js 写一遍；provider 只实现机制。
// 新加一个 provider 而没补这三只脚，这里直接红——漂移从“没人发现”变成“提交前失败”。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { workspaceById, workspaceProviderIds } from './index.js'

const temp = tag => mkdtempSync(join(tmpdir(), `lodge-copies-${tag}-`))

const gitSource = () => {
  const dir = temp('git-src')
  execFileSync('git', ['init', '-q'], { cwd: dir })
  writeFileSync(join(dir, 'hello.txt'), 'hello\n')
  execFileSync('git', ['add', 'hello.txt'], { cwd: dir })
  execFileSync('git', ['-c', 'user.name=Lodge', '-c', 'user.email=lodge@localhost', 'commit', '-qm', 'base'], { cwd: dir })
  return dir
}

const folderSource = () => {
  const dir = temp('folder-src')
  writeFileSync(join(dir, 'hello.txt'), 'hello\n')
  return dir
}

// 每个注册的 provider 一条用例。git 和别的实现的差别只在机制（checkout vs 整树拷贝），
// 所以调用形状一样：多给的参数各自忽略。
const CASES = {
  git: gitSource,
  plain: folderSource,
  direct: folderSource,
  desktop: folderSource,
}

test('every registered provider is covered by the copy port table', () => {
  assert.deepEqual(workspaceProviderIds().sort(), Object.keys(CASES).sort())
})

for (const [id, makeSource] of Object.entries(CASES)) {
  test(`${id}: copies can be probed, created, rebuilt and refreshed`, () => {
    const provider = workspaceById(id)
    assert.equal(typeof provider.scratchRoot, 'function', `${id} 要说清副本根`)
    assert.equal(typeof provider.probeWorktree, 'function', `${id} 缺探活`)
    assert.equal(typeof provider.refreshReviewCopy, 'function', `${id} 缺刷新`)
    assert.equal(typeof provider.repairReviewCopy, 'function', `${id} 缺重建`)

    const source = makeSource()
    const root = provider.scratchRoot()
    mkdirSync(root, { recursive: true })
    const path = join(root, `conformance-${process.pid}-${id}`)
    const args = { path, branch: 'HEAD', source, from: source }
    try {
      rmSync(path, { recursive: true, force: true })
      assert.equal(provider.probeWorktree({ path }), 'missing')
      // 从无到有：返回 true 才算重建成功，回来再问一次也必须是 ok。
      assert.equal(provider.repairReviewCopy(args), true)
      assert.equal(provider.probeWorktree({ path }), 'ok')
      // 副本被删掉：探活如实说没有，重建能把它拿回来。
      rmSync(path, { recursive: true, force: true })
      assert.equal(provider.probeWorktree({ path }), 'missing')
      provider.refreshReviewCopy(args)
      assert.equal(provider.probeWorktree({ path }), 'ok')
      // 刷新幂等：已经在的副本再刷一次仍然可用。
      provider.refreshReviewCopy(args)
      assert.equal(provider.probeWorktree({ path }), 'ok')
      // 没有路径不是“坏了”：跳过，别让调用方把它当成可修的东西。
      assert.equal(provider.probeWorktree({ path: '' }), 'skip')
      assert.equal(provider.repairReviewCopy({ ...args, path: '' }), false)
    } finally {
      rmSync(path, { recursive: true, force: true })
      rmSync(source, { recursive: true, force: true })
    }
  })
}
