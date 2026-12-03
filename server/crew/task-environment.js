// 任务环境：工作副本的“身份”、只读输入的身份、工具面。属于任务层，不属于某一种身体。
// 输入只带 inputId/name/mime/hash，不带本地绝对路径；base 用自己的输入库解析成路径，
// 远端 surface 自己上传并解析。这样任务环境在 base/echo/远端之间是同一份。

import { memberOf } from './room-members.js'
import { sanitizeUntrusted } from '../../shared/untrusted-text.js'

export const taskEnvironmentOf = ({ room, memberId, inputs = null } = {}) => {
  const source = Array.isArray(inputs?.files)
    ? inputs
    : (room?.workRound?.inputs ?? room?.inputs ?? null)
  const groups = Array.isArray(source?.groups) ? source.groups : []
  const files = Array.isArray(source?.files)
    ? source.files
      .map((file, index) => ({
        inputId: typeof file?.inputId === 'string' && file.inputId !== '' ? file.inputId : (groups[0] ?? ''),
        name: typeof file?.name === 'string' ? file.name : '',
        mime: typeof file?.mime === 'string' ? file.mime : '',
        sha256: typeof file?.sha256 === 'string' ? file.sha256 : '',
        index,
      }))
      .filter(file => file.name !== '')
    : []
  const member = memberOf(room, memberId)
  const permissions = member?.permissions ?? null
  const tools = permissions === null
    ? []
    : ['read', 'write', 'exec'].filter(tool => permissions[tool] === true)
  return { workspace: memberId, inputs: files, tools }
}

// surface 负责把身份解析成自己的可读路径；没有路径的输入仍保留身份，不伪造本地路径。
export const environmentLinesOf = (environment, { workDir = '', pathOf = file => `${file.inputId}/${file.name}` } = {}) => {
  const lines = []
  if (typeof workDir === 'string' && workDir !== '') {
    lines.push(`- 工作文件夹：${sanitizeUntrusted(workDir, 500)}`)
  }
  if (Array.isArray(environment?.inputs) && environment.inputs.length > 0) {
    lines.push('- 任务输入（只读，不是交付物；按 surface 给出的路径读取）：')
    for (const file of environment.inputs.slice(0, 20)) {
      const path = typeof pathOf === 'function' ? pathOf(file) : ''
      const label = typeof path === 'string' && path !== '' ? path : `${file.inputId}/${file.name}`
      const mime = file.mime === '' ? '' : `（${sanitizeUntrusted(file.mime, 80)}）`
      lines.push(`  - ${sanitizeUntrusted(label, 500)}${mime}`)
    }
  }
  if (Array.isArray(environment?.tools) && environment.tools.length > 0) {
    lines.push(`- 工具面：${environment.tools.join(' / ')}`)
  }
  return lines.length === 0 ? [] : ['【任务环境】', ...lines]
}
