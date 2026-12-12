import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

// 系统选择器只在有实现的平台上可用：macOS 用 osascript 调 Finder，
// Windows 用 PowerShell 的 WinForms 对话框。其它平台如实说不支持，让界面退回粘贴路径。
export const supportsPicker = (platform = process.platform) => platform === 'darwin' || platform === 'win32'

// Windows 对话框脚本：跑在 Windows PowerShell 5.1 里，取消时不输出任何东西。
// 输出统一成 UTF-8，中文路径不会变成乱码；选择器没有父窗口，但会自己抢到前台。
export const windowsPickerScriptOf = kind => {
  const lines = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  ]
  if (kind === 'directory') {
    lines.push(
      '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
      "$dialog.Description = '选择 Lodge 的项目目录'",
      '$dialog.ShowNewFolderButton = $true',
      'if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dialog.SelectedPath) }',
    )
  } else {
    lines.push(
      '$dialog = New-Object System.Windows.Forms.OpenFileDialog',
      "$dialog.Title = '选择要接入的 Agent 程序'",
      '$dialog.CheckFileExists = $true',
      'if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dialog.FileName) }',
    )
  }
  return lines.join('; ')
}

// 没有输出就是取消：两个平台的取消都不会给路径。
export const parsePicked = stdout => {
  const path = String(stdout ?? '').trim()
  return path === '' ? { canceled: true } : { path }
}

const pickWindows = async (kind, exec) => {
  try {
    const { stdout } = await exec('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-STA',
      '-Command',
      windowsPickerScriptOf(kind),
    ], { timeout: 120_000, maxBuffer: 64 * 1024, windowsHide: true })
    return parsePicked(stdout)
  } catch (error) {
    const detail = String(error?.stderr ?? '').trim() || String(error?.message ?? error).trim()
    throw new Error(`打开${kind === 'directory' ? '目录' : '文件'}选择器失败：${detail}`)
  }
}

const pickMac = async (kind, exec) => {
  const script = kind === 'directory'
    ? 'POSIX path of (choose folder with prompt "选择 Lodge 的项目目录")'
    : 'POSIX path of (choose file with prompt "选择要接入的 Agent 程序")'
  try {
    const { stdout } = await exec('osascript', ['-e', script], { timeout: 120_000, maxBuffer: 64 * 1024 })
    const raw = stdout.trim()
    // 目录选择器回的是带尾斜杠的路径；根目录的 "/" 要留着。
    const path = kind === 'directory' && raw.length > 1 ? raw.replace(/\/$/, '') : raw
    return path === '' ? { canceled: true } : { path }
  } catch (error) {
    const output = `${error?.stderr ?? ''} ${error?.message ?? ''}`
    if (output.includes('User canceled') || output.includes('-128')) return { canceled: true }
    throw new Error(`打开${kind === 'directory' ? '目录' : '文件'}选择器失败：${String(error?.message ?? error).trim()}`)
  }
}

export const chooseDirectory = async ({ platform = process.platform, exec = run } = {}) => {
  if (platform === 'win32') return pickWindows('directory', exec)
  if (platform !== 'darwin') throw new Error('当前系统还不支持从 web 选择目录；请粘贴目录路径')
  return pickMac('directory', exec)
}

export const chooseFile = async ({ platform = process.platform, exec = run } = {}) => {
  if (platform === 'win32') return pickWindows('file', exec)
  if (platform !== 'darwin') throw new Error('当前系统还不支持从 web 选择程序；请粘贴程序路径')
  return pickMac('file', exec)
}
