import assert from 'node:assert/strict'
import test from 'node:test'
import { chooseDirectory, chooseFile, parsePicked, supportsPicker, windowsPickerScriptOf } from './system-dialog.js'

test('the picker is supported where it has an implementation', () => {
  assert.equal(supportsPicker('darwin'), true)
  assert.equal(supportsPicker('win32'), true)
  assert.equal(supportsPicker('linux'), false)
})

test('a Windows file picker runs PowerShell and returns the chosen path', async () => {
  const calls = []
  const exec = async (file, args) => {
    calls.push({ file, args })
    return { stdout: 'C:\\Tools\\Pi\\pi.exe\r\n' }
  }
  const picked = await chooseFile({ platform: 'win32', exec })
  assert.deepEqual(picked, { path: 'C:\\Tools\\Pi\\pi.exe' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].file, 'powershell.exe')
  const script = calls[0].args.at(-1)
  assert.match(script, /System\.Windows\.Forms\.OpenFileDialog/)
  assert.match(script, /OutputEncoding.*UTF8/)
  // 不弹控制台窗口，也不做交互式提示。
  assert.ok(calls[0].args.includes('-NonInteractive'))
})

test('a Windows folder picker uses the folder dialog', async () => {
  const calls = []
  const exec = async (file, args) => {
    calls.push({ file, args })
    return { stdout: 'D:\\Work\\project\r\n' }
  }
  const picked = await chooseDirectory({ platform: 'win32', exec })
  assert.deepEqual(picked, { path: 'D:\\Work\\project' })
  assert.match(calls[0].args.at(-1), /FolderBrowserDialog/)
  assert.match(windowsPickerScriptOf('directory'), /ShowNewFolderButton/)
})

test('cancelling a Windows picker is not an error', async () => {
  const exec = async () => ({ stdout: '' })
  assert.deepEqual(await chooseFile({ platform: 'win32', exec }), { canceled: true })
  assert.deepEqual(await chooseDirectory({ platform: 'win32', exec }), { canceled: true })
})

test('a platform without a picker says so instead of pretending', async () => {
  let called = false
  const exec = async () => {
    called = true
    return { stdout: '' }
  }
  await assert.rejects(() => chooseFile({ platform: 'linux', exec }), /还不支持从 web 选择程序/)
  await assert.rejects(() => chooseDirectory({ platform: 'linux', exec }), /还不支持从 web 选择目录/)
  assert.equal(called, false)
})

test('macOS keeps using osascript and trims the folder slash', async () => {
  const calls = []
  const exec = async (file, args) => {
    calls.push({ file, args })
    return { stdout: '/Users/me/project/\n' }
  }
  assert.deepEqual(await chooseDirectory({ platform: 'darwin', exec }), { path: '/Users/me/project' })
  assert.equal(calls[0].file, 'osascript')
  // 根目录不能变成空串。
  const root = async () => ({ stdout: '/\n' })
  assert.deepEqual(await chooseDirectory({ platform: 'darwin', exec: root }), { path: '/' })
})

test('a cancelled osascript dialog is not an error', async () => {
  const exec = async () => {
    const error = new Error('Command failed')
    error.stderr = 'execution error: User canceled. (-128)'
    throw error
  }
  assert.deepEqual(await chooseFile({ platform: 'darwin', exec }), { canceled: true })
})

test('picked output is trimmed, empty output means cancel', () => {
  assert.deepEqual(parsePicked('  C:\\a b\\tool.exe  '), { path: 'C:\\a b\\tool.exe' })
  assert.deepEqual(parsePicked('\r\n'), { canceled: true })
})
