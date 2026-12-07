import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  agentTextFilesOf,
  kindOfAgentText,
  isAutoLoaded,
  readEventsOf,
  relativeReadOf,
  usageReportOf,
} from './agent-text-usage-lib.mjs'

test('agent text is inventoried without node_modules or human READMEs', () => {
  const root = mkdtempSync(join(tmpdir(), 'lodge-agent-text-'))
  try {
    mkdirSync(join(root, 'docs'), { recursive: true })
    mkdirSync(join(root, 'skills', 'demo'), { recursive: true })
    mkdirSync(join(root, '.cursor', 'rules'), { recursive: true })
    mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true })
    writeFileSync(join(root, 'CLAUDE.md'), '# rules')
    writeFileSync(join(root, 'README.md'), '# readme')
    writeFileSync(join(root, 'docs', 'architecture.md'), '# arch')
    writeFileSync(join(root, 'skills', 'demo', 'SKILL.md'), '# skill')
    writeFileSync(join(root, '.cursor', 'rules', 'style.md'), '# rule')
    writeFileSync(join(root, 'node_modules', 'pkg', 'AGENTS.md'), '# dependency')
    const files = agentTextFilesOf(root)
    assert.deepEqual(files.map(file => file.path).sort(), [
      '.cursor/rules/style.md',
      'CLAUDE.md',
      'docs/architecture.md',
      'skills/demo/SKILL.md',
    ])
    assert.equal(files.find(file => file.path === 'CLAUDE.md').autoLoaded, true)
    assert.equal(files.find(file => file.path === 'docs/architecture.md').kind, 'reference')
    assert.equal(kindOfAgentText('skills/demo/SKILL.md'), 'instruction')
    assert.equal(isAutoLoaded('skills/demo/SKILL.md'), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('read targets become repo-relative paths, from worktrees or relative input', () => {
  const worktree = '/tmp/crew/room/worker'
  assert.equal(relativeReadOf(`${worktree}/docs/bots.md`, [worktree]), 'docs/bots.md')
  assert.equal(relativeReadOf('CLAUDE.md', [worktree]), 'CLAUDE.md')
  assert.equal(relativeReadOf('/etc/passwd', [worktree]), null)
  const events = readEventsOf([
    { kind: 'activity', roomId: 'room-1', ts: 10, meta: { action: 'read', target: `${worktree}/CLAUDE.md` } },
    { kind: 'activity', roomId: 'room-1', ts: 20, meta: { action: 'read', target: 'docs/bots.md' } },
    { kind: 'activity', roomId: 'room-1', ts: 30, meta: { action: 'exec', target: 'ignored.js' } },
  ], [worktree])
  assert.deepEqual(events.map(event => event.path), ['CLAUDE.md', 'docs/bots.md'])
})

test('a file nobody read is never; an auto-loaded one is not judged by reads', () => {
  const rows = usageReportOf({
    files: [
      { path: 'CLAUDE.md', bytes: 100, autoLoaded: true },
      { path: 'docs/opened.md', bytes: 50, autoLoaded: false },
      { path: 'docs/dead.md', bytes: 80, autoLoaded: false },
    ],
    reads: [
      { path: 'docs/opened.md', roomId: 'room-1', ts: 10 },
      { path: 'docs/opened.md', roomId: 'room-2', ts: 20 },
      { path: 'docs/opened.md', roomId: 'room-2', ts: 30 },
    ],
  })
  const byPath = Object.fromEntries(rows.map(row => [row.path, row]))
  assert.equal(byPath['CLAUDE.md'].status, 'auto')
  assert.equal(byPath['docs/opened.md'].status, 'opened')
  assert.equal(byPath['docs/opened.md'].reads, 3)
  assert.equal(byPath['docs/opened.md'].rooms, 2)
  assert.equal(byPath['docs/dead.md'].status, 'never')
  // never 排在最前。
  assert.equal(rows[0].path, 'docs/dead.md')
})
