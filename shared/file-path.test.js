import assert from 'node:assert/strict'
import test from 'node:test'
import { filePathOf, filePathsOf, isAbsoluteFilePath, resolveFilePath } from './file-path.js'

test('a path in inline code keeps its line and column', () => {
  assert.deepEqual(filePathOf('src/app.js'), { path: 'src/app.js', line: null, column: null })
  assert.deepEqual(filePathOf('src/app.js:12'), { path: 'src/app.js', line: 12, column: null })
  assert.deepEqual(filePathOf('src/app.js:12:3'), { path: 'src/app.js', line: 12, column: 3 })
  assert.deepEqual(filePathOf('/Users/me/app.ts:9'), { path: '/Users/me/app.ts', line: 9, column: null })
  assert.deepEqual(filePathOf('C:\\repo\\app.js:4'), { path: 'C:\\repo\\app.js', line: 4, column: null })
})

test('bare file names and explicitly relative folders are paths', () => {
  assert.equal(filePathOf('hello.txt')?.path, 'hello.txt')
  assert.equal(filePathOf('~/work/notes.md')?.path, '~/work/notes.md')
  assert.equal(filePathOf('./tools/check')?.path, './tools/check')
  assert.equal(filePathOf('src/')?.path, 'src/')
})

test('commands, URLs, packages and prose identifiers are not paths', () => {
  for (const value of [
    'npm test',
    'node:test',
    '@scope/pkg',
    'owner/repo',
    '--flag',
    'https://example.com/a.js',
    'git@github.com:owner/repo.git',
    'v1.2.3',
    '**',
    '/',
    '~/',
    '',
    '   ',
  ]) {
    assert.equal(filePathOf(value), null, value)
  }
})

test('a paragraph yields each file once, without commands or domains', () => {
  assert.deepEqual(
    filePathsOf('读了 src/a.js 和 /tmp/b.md:3。npm test、example.com 不动。').map(file => file.path),
    ['src/a.js', '/tmp/b.md'],
  )
})

test('relative paths resolve against the room folder', () => {
  assert.equal(resolveFilePath('/work/room', 'src/app.js'), '/work/room/src/app.js')
  assert.equal(resolveFilePath('/work/room/', './src/app.js'), '/work/room/src/app.js')
  assert.equal(resolveFilePath('/work/room', '/tmp/app.js'), '/tmp/app.js')
  assert.equal(resolveFilePath('/work/room', '~/app.js'), '~/app.js')
  assert.equal(resolveFilePath('', 'src/app.js'), 'src/app.js')
  assert.equal(isAbsoluteFilePath('/tmp/app.js'), true)
  assert.equal(isAbsoluteFilePath('C:\\app.js'), true)
  assert.equal(isAbsoluteFilePath('src/app.js'), false)
})
