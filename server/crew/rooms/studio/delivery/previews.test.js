import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ensurePreviews, verifierShotsOf, visualFilesOf } from './previews.js'

test('html, svg and raster deliverables become visual evidence', () => {
  assert.deepEqual(
    visualFilesOf(['a.html', 'design.md', 'b.htm', 'c.svg', 'd.png', 'e.jpg', 'f.webp', 'g.css']),
    ['a.html', 'b.htm', 'c.svg', 'd.png', 'e.jpg', 'f.webp'],
  )
})

test('a changed file that is a symlink outside the copy is not previewed', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'lodge-preview-link-'))
  const outside = mkdtempSync(join(tmpdir(), 'lodge-preview-outside-'))
  try {
    writeFileSync(join(outside, 'secret.png'), Buffer.from([1, 2, 3]))
    writeFileSync(join(outside, 'secret.html'), '<html><body>secret</body></html>')
    mkdirSync(join(repo, 'out'), { recursive: true })
    symlinkSync(join(outside, 'secret.png'), join(repo, 'out', 'link.png'))
    symlinkSync(join(outside, 'secret.html'), join(repo, 'out', 'link.html'))
    const uploads = []
    const result = await ensurePreviews({
      room: { id: 'room-p', repoPath: repo, previews: [] },
      stageIndex: 0,
      evidence: { id: 'ev-link', meta: { changedFiles: ['out/link.png', 'out/link.html'] } },
      capture: async ({ out }) => { writeFileSync(out, Buffer.from([1])); return { out } },
      attachments: { uploadImage: async bytes => { uploads.push(bytes.length); return { path: '/tmp/a.png' } } },
      updateRound: (id, mutate) => mutate({ id: 'room-p', previews: [] }),
    })
    assert.deepEqual(result, [])
    assert.deepEqual(uploads, [])
  } finally {
    rmSync(repo, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test('a preview source symlink is copied as-is, not followed', () => {
  const worktree = mkdtempSync(join(tmpdir(), 'lodge-preview-shot-'))
  const outside = mkdtempSync(join(tmpdir(), 'lodge-preview-shot-outside-'))
  try {
    writeFileSync(join(outside, 'secret.png'), Buffer.from([1, 2, 3]))
    const source = join(outside, 'secret.png')
    symlinkSync(source, join(outside, 'link.png'))
    const shots = verifierShotsOf({
      shots: [{ local: join(outside, 'link.png'), path: '/base/link.png' }],
      worktree,
    })
    assert.equal(shots[0].path, '/base/link.png')
    // 没有复制出预览文件。
    assert.equal(existsSync(join(worktree, '.lodge', 'previews')), false)
  } finally {
    rmSync(worktree, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test('an html deliverable is captured once and remembered on the room', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'lodge-preview-'))
  try {
    mkdirSync(join(repo, 'out'), { recursive: true })
    writeFileSync(join(repo, 'out', 'members.html'), '<html><head><link rel="stylesheet" href="https://cdn.example.com/app.css"></head><body><script type="module" src="app.mjs"></script></body></html>')
    let room = { id: 'room-p', repoPath: repo, previews: [] }
    const evidence = { id: 'ev-1', meta: { changedFiles: ['out/members.html'] } }
    const uploads = []
    const result = await ensurePreviews({
      room,
      stageIndex: 1,
      evidence,
      capture: async ({ out, roots, bundle }) => {
        // 页面和输出都在这一份副本里：根由这里声明，基座才允许读写。
        assert.deepEqual(roots, [repo])
        assert.equal(bundle, true)
        writeFileSync(out, Buffer.from([1, 2, 3]))
        return { out, bundle: { missing: ['https://cdn.example.com/app.css', 'app.mjs'] } }
      },
      attachments: {
        uploadImage: async bytes => {
          uploads.push(bytes.length)
          return { path: '/tmp/attachments/00000000-0000-4000-8000-000000000000.png', mime: 'image/png', bytes: bytes.length }
        },
      },
      updateRound: (id, mutate) => {
        mutate(room)
        return room
      },
    })
    assert.equal(result.length, 1)
    assert.equal(result[0].label, 'out/members.html')
    // 外链和 module 脚本没有内联：预览记下缺口，复核时才不会把缺样式当成交付错。
    assert.deepEqual(result[0].missing, ['https://cdn.example.com/app.css', 'app.mjs'])
    assert.deepEqual(uploads, [3])
    assert.equal(room.previews.length, 1)
    // 同一份证据不重复截。
    const again = await ensurePreviews({
      room,
      stageIndex: 1,
      evidence,
      capture: async () => null,
      attachments: { uploadImage: async () => null },
      updateRound: () => room,
    })
    assert.equal(again.length, 1)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('the base audit facts become the preview audit with product-readable notes', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'lodge-preview-audit-'))
  try {
    mkdirSync(join(repo, 'out'), { recursive: true })
    writeFileSync(join(repo, 'out', 'page.png'), Buffer.from([1, 2, 3]))
    const result = await ensurePreviews({
      room: { id: 'room-p', repoPath: repo, previews: [] },
      stageIndex: 1,
      evidence: { id: 'ev-audit', meta: { changedFiles: ['out/page.png'] } },
      audit: async ({ file, roots }) => {
        assert.match(file, /out\/page\.png$/)
        assert.deepEqual(roots, [repo])
        return { width: 1200, height: 900, colors: 120, contrast: 5, blank: false }
      },
      attachments: { uploadImage: async () => ({ path: '/tmp/attachments/page.png' }) },
      updateRound: (id, mutate) => { mutate({ id: 'room-p', previews: [] }); return null },
    })
    assert.equal(result.length, 1)
    assert.deepEqual(result[0].audit, {
      width: 1200,
      height: 900,
      colors: 120,
      contrast: 5,
      blank: false,
      notes: ['画面有 120 种颜色、明暗对比 5', '尺寸 1200×900'],
    })
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('an svg deliverable is rendered by the base renderer before review', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'lodge-preview-'))
  try {
    mkdirSync(join(repo, 'out'), { recursive: true })
    writeFileSync(join(repo, 'out', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>')
    const room = { id: 'room-p', repoPath: repo, previews: [] }
    const uploads = []
    const result = await ensurePreviews({
      room,
      stageIndex: 1,
      evidence: { id: 'ev-svg', meta: { changedFiles: ['out/logo.svg'] } },
      render: async ({ file, out, width, background, timeoutMs }) => {
        assert.equal(width, 1200)
        assert.equal(background, 'checker')
        assert.equal(timeoutMs, 30_000)
        writeFileSync(out, Buffer.from([9, 8, 7]))
        return { out, ok: true }
      },
      attachments: {
        uploadImage: async (bytes, mime) => {
          uploads.push({ bytes: bytes.length, mime })
          return { path: '/tmp/attachments/00000000-0000-4000-8000-000000000001.png', mime }
        },
      },
      updateRound: (id, mutate) => {
        mutate(room)
        return room
      },
    })
    assert.equal(result.length, 1)
    assert.equal(result[0].label, 'out/logo.svg')
    assert.equal(result[0].mime, 'image/png')
    assert.deepEqual(uploads, [{ bytes: 3, mime: 'image/png' }])
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('a parallel evidence is rendered from its own worktree', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'lodge-preview-'))
  const worktree = mkdtempSync(join(tmpdir(), 'lodge-preview-worker-'))
  try {
    mkdirSync(join(worktree, 'out'), { recursive: true })
    writeFileSync(join(worktree, 'out', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>')
    const room = { id: 'room-p', repoPath: repo, previews: [] }
    const result = await ensurePreviews({
      room,
      stageIndex: 1,
      evidence: { id: 'ev-parallel', meta: { changedFiles: ['out/logo.svg'], repoPath: worktree } },
      render: async ({ file, out }) => {
        assert.equal(file, join(worktree, 'out', 'logo.svg'))
        writeFileSync(out, Buffer.from([9, 8, 7]))
        return { out, ok: true }
      },
      attachments: { uploadImage: async () => ({ path: '/tmp/attachments/a.png' }) },
      updateRound: (id, mutate) => {
        mutate(room)
        return room
      },
    })
    assert.equal(result.length, 1)
  } finally {
    rmSync(repo, { recursive: true, force: true })
    rmSync(worktree, { recursive: true, force: true })
  }
})

test('previews from another evidence of the same stage are kept', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'lodge-preview-'))
  try {
    mkdirSync(join(repo, 'out'), { recursive: true })
    writeFileSync(join(repo, 'out', 'a.png'), Buffer.from([1]))
    writeFileSync(join(repo, 'out', 'b.png'), Buffer.from([2]))
    const room = { id: 'room-p', repoPath: repo, previews: [] }
    const deps = {
      room,
      stageIndex: 1,
      attachments: { uploadImage: async () => ({ path: '/tmp/attachments/x.png' }) },
      updateRound: (id, mutate) => {
        mutate(room)
        return room
      },
    }
    await ensurePreviews({ ...deps, evidence: { id: 'ev-1', meta: { changedFiles: ['out/a.png'] } } })
    await ensurePreviews({ ...deps, evidence: { id: 'ev-2', meta: { changedFiles: ['out/b.png'] } } })
    assert.deepEqual(room.previews.map(item => item.evidenceId), ['ev-1', 'ev-2'])
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('a raster deliverable is uploaded as-is', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'lodge-preview-'))
  try {
    mkdirSync(join(repo, 'out'), { recursive: true })
    writeFileSync(join(repo, 'out', 'photo.jpg'), Buffer.from([1, 2, 3, 4]))
    const room = { id: 'room-p', repoPath: repo, previews: [] }
    const uploads = []
    const result = await ensurePreviews({
      room,
      stageIndex: 0,
      evidence: { id: 'ev-img', meta: { changedFiles: ['out/photo.jpg'] } },
      attachments: {
        uploadImage: async (bytes, mime) => {
          uploads.push({ bytes: bytes.length, mime })
          return { path: '/tmp/attachments/00000000-0000-4000-8000-000000000002.jpg', mime }
        },
      },
      updateRound: (id, mutate) => {
        mutate(room)
        return room
      },
    })
    assert.equal(result.length, 1)
    assert.equal(result[0].label, 'out/photo.jpg')
    assert.equal(result[0].mime, 'image/jpeg')
    assert.deepEqual(uploads, [{ bytes: 4, mime: 'image/jpeg' }])
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('a capture that fails is a skipped preview, not a blocked review', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'lodge-preview-'))
  try {
    mkdirSync(join(repo, 'out'), { recursive: true })
    writeFileSync(join(repo, 'out', 'members.html'), '<html></html>')
    const room = { id: 'room-p', repoPath: repo, previews: [] }
    const result = await ensurePreviews({
      room,
      stageIndex: 0,
      evidence: { id: 'ev-2', meta: { changedFiles: ['out/members.html'] } },
      capture: async () => { throw new Error('base 403 /api/sandbox/capture: 要截的页面不在声明范围内') },
      attachments: { uploadImage: async () => null },
      updateRound: () => room,
    })
    assert.deepEqual(result, [])
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('a tall html deliverable also gets a bottom-screen preview', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'lodge-preview-'))
  try {
    mkdirSync(join(repo, 'out'), { recursive: true })
    writeFileSync(join(repo, 'out', 'long.html'), '<html><body><div style="height:2000px">x</div></body></html>')
    const room = { id: 'room-p', repoPath: repo, previews: [] }
    const seen = []
    const result = await ensurePreviews({
      room,
      stageIndex: 0,
      evidence: { id: 'ev-b', meta: { changedFiles: ['out/long.html'] } },
      capture: async ({ file, out, view }) => {
        seen.push({ file, view })
        writeFileSync(out, Buffer.from(seen.length === 1 ? [1, 2, 3] : [4, 5, 6]))
        return { out }
      },
      attachments: {
        uploadImage: async bytes => ({
          path: `/tmp/attachments/00000000-0000-4000-8000-00000000000${bytes[0]}.png`,
          mime: 'image/png',
          bytes: bytes.length,
        }),
      },
      updateRound: (id, mutate) => {
        mutate(room)
        return room
      },
    })
    assert.equal(seen.length, 2)
    // 首屏不动；页底由基座在同一份布局里把 body 上移，窗口高度不变。
    assert.deepEqual(seen, [
      { file: join(repo, 'out', 'long.html'), view: undefined },
      { file: join(repo, 'out', 'long.html'), view: 'bottom' },
    ])
    assert.equal(result.length, 2)
    assert.equal(result[1].view, 'bottom')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('an input image is attached as a reference next to the delivered preview', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'lodge-preview-'))
  try {
    mkdirSync(join(repo, 'out'), { recursive: true })
    mkdirSync(join(repo, 'assets'), { recursive: true })
    writeFileSync(join(repo, 'out', 'page.html'), '<html><body>hi</body></html>')
    writeFileSync(join(repo, 'assets', 'ref.png'), Buffer.from([9, 9, 9]))
    const room = { id: 'room-p', repoPath: repo, previews: [] }
    const uploads = []
    const result = await ensurePreviews({
      room,
      stageIndex: 0,
      evidence: { id: 'ev-i', meta: { changedFiles: ['out/page.html'] } },
      capture: async ({ out }) => {
        writeFileSync(out, Buffer.from([1, 2, 3]))
        return { out }
      },
      attachments: {
        uploadImage: async bytes => {
          uploads.push(bytes.length)
          return { path: `/tmp/attachments/00000000-0000-4000-8000-00000000000${uploads.length}.png`, mime: 'image/png' }
        },
      },
      updateRound: (id, mutate) => {
        mutate(room)
        return room
      },
      inputs: ['assets/ref.png'],
    })
    assert.equal(result.length, 2)
    assert.equal(result[0].reference, true)
    assert.equal(result[0].label, '输入 · assets/ref.png')
    assert.equal(result[1].reference, undefined)
    assert.equal(uploads.length, 2)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('preview images are copied into the verifier copy before the prompt', () => {
  const root = mkdtempSync(join(tmpdir(), 'lodge-verifier-shots-'))
  try {
    const worktree = join(root, 'verifier')
    const first = join(root, 'first.png')
    const second = join(root, 'second.png')
    writeFileSync(first, 'first')
    writeFileSync(second, 'second')
    const shots = [
      { local: first, name: 'first.png', path: '/base/attachments/first.png' },
      { local: second, name: 'second.png', path: '/base/attachments/second.png' },
    ]
    const out = verifierShotsOf({ shots, worktree })
    assert.equal(out[0].path, join(worktree, '.lodge', 'previews', '1-first.png'))
    assert.equal(out[1].path, join(worktree, '.lodge', 'previews', '2-second.png'))
    assert.equal(readFileSync(out[0].path, 'utf8'), 'first')
    assert.equal(readFileSync(out[1].path, 'utf8'), 'second')

    // 没有可复制的本地文件、或没有验收员副本时，保持原路径，不让复核因此开不了场。
    const missing = verifierShotsOf({ shots: [{ local: join(root, 'missing.png'), path: '/base/x.png' }], worktree })
    assert.equal(missing[0].path, '/base/x.png')
    assert.equal(verifierShotsOf({ shots, worktree: '' })[0].path, '/base/attachments/first.png')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
