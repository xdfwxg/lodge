import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { artifactOfCall } from './worker-result.js'

const files = { exists: existsSync, read: readFileSync }
const call = filePath => ({ input: JSON.stringify({ file_path: filePath }) })

test('evidence reads only files inside the member’s own work copy', () => {
  const root = mkdtempSync(join(tmpdir(), 'lodge-artifact-root-'))
  const other = mkdtempSync(join(tmpdir(), 'lodge-artifact-other-'))
  try {
    writeFileSync(join(root, 'inside.txt'), 'hello\n')
    writeFileSync(join(other, 'secret.txt'), 'secret\n')
    symlinkSync(join(other, 'secret.txt'), join(root, 'link.txt'))

    const inside = artifactOfCall({ call: call(join(root, 'inside.txt')), root, files })
    assert.equal(inside.path, join(root, 'inside.txt'))
    assert.match(inside.content, /hello/)
    // 相对路径也按这一回合的工作副本解析。
    assert.equal(artifactOfCall({ call: call('inside.txt'), root, files }).path, join(root, 'inside.txt'))

    // 别人的文件、工作区外的绝对路径、指到外面的软链、缺失文件：都不读进证据。
    assert.equal(artifactOfCall({ call: call(join(other, 'secret.txt')), root, files }), null)
    assert.equal(artifactOfCall({ call: call('../escape.txt'), root, files }), null)
    assert.equal(artifactOfCall({ call: call(join(root, 'link.txt')), root, files }), null)
    assert.equal(artifactOfCall({ call: call(join(root, 'missing.txt')), root, files }), null)
    // 没有工具入参或没有路径：不是证据。
    assert.equal(artifactOfCall({ call: { input: 'not json' }, root, files }), null)
    assert.equal(artifactOfCall({ call: call(''), root, files }), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(other, { recursive: true, force: true })
  }
})
