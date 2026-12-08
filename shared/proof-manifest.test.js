import assert from 'node:assert/strict'
import test from 'node:test'
import { proofManifestProblem, vcsStateCommandOf } from './proof-manifest.js'

test('commands that read the working-tree state are refused', () => {
  assert.notEqual(vcsStateCommandOf('git status --porcelain'), '')
  assert.notEqual(vcsStateCommandOf('cd repo && git diff --stat'), '')
  assert.notEqual(vcsStateCommandOf('git log --oneline -1'), '')
  // 前置参数不改变性质：换目录、关分页仍然是在读工作区状态。
  assert.notEqual(vcsStateCommandOf('git -C repo status'), '')
  assert.notEqual(vcsStateCommandOf('git --no-pager diff --exit-code'), '')
  // 参数和 shell 包装都不能绕过：读写工作区状态的仍是同一条命令。
  assert.notEqual(vcsStateCommandOf('git -c core.pager=cat diff'), '')
  assert.notEqual(vcsStateCommandOf('git --git-dir=.git status'), '')
  assert.notEqual(vcsStateCommandOf("bash -c 'git status'"), '')
  assert.notEqual(vcsStateCommandOf('sh -c "git log -1"'), '')
  assert.notEqual(vcsStateCommandOf('$(git rev-parse HEAD)'), '')
  assert.equal(vcsStateCommandOf('git archive HEAD | tar -x -C old'), '')
  assert.equal(vcsStateCommandOf('node tools/check.mjs'), '')
  assert.equal(vcsStateCommandOf('npm test'), '')
  // 子串不算：一个叫 git-status 的脚本不是 git 命令。
  assert.equal(vcsStateCommandOf('node tools/git-status.mjs'), '')
})

test('a proof manifest is refused when its entry or a step reads VCS state', () => {
  assert.match(proofManifestProblem({ entry: 'git status', steps: [] }), /工作区状态/)
  assert.match(proofManifestProblem({ entry: 'npm test', steps: ['git diff'] }), /工作区状态/)
  assert.equal(proofManifestProblem({ entry: 'npm test', steps: ['node check.mjs'] }), '')
})

test('a proof that references the member private directory is refused', () => {
  assert.match(proofManifestProblem({ entry: 'node .lodge/work/check.mjs', steps: [] }), /私有目录/)
  assert.match(proofManifestProblem({ entry: 'npm test', steps: ['cat .lodge/env'] }), /私有目录/)
  assert.equal(proofManifestProblem({ entry: 'node tools/check.mjs', steps: ['npm test'] }), '')
})
