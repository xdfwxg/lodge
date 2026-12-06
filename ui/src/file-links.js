import { resolveFilePath } from '../../shared/file-path.js'
import { openPath } from './system.js'

// 界面里的相对路径都相对于房间工作文件夹；点开就是交给系统打开同一个文件。
export const fileOpenerOf = (room, onNotice = null) => {
  const root = typeof room?.repoPath === 'string' ? room.repoPath : ''
  return path => {
    const target = resolveFilePath(root, path)
    if (target === '') return
    void openPath(target).catch(() => {
      onNotice?.(`没能打开 ${path}。文件可能已经被移动或删除了。`)
    })
  }
}
