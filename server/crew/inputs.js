// 运行时输入：把附件身份变成引擎可读的文件组，并跟着房间/轮次投递。
// 附件本身的校验和文本提取留在 attachments.js；这里只管“怎么交给引擎”。

// 输入组是产品给基座的不透明 id：一条消息一组；同一条消息重发时沿用同一组。
export const inputGroupsOf = room => {
  const inputs = room?.workRound?.inputs ?? room?.inputs
  const groups = Array.isArray(inputs?.groups)
    ? inputs.groups.filter(id => typeof id === 'string' && id !== '')
    : []
  return [...new Set(groups)]
}

// 把附件身份变成运行时路径：产品只说组和名字，路径由基座物化后返回。
// 提示词和 sendTurn 用同一份结果，避免“提示词里有路径、沙箱里却没有根”。
export const materializeAttachments = async ({ port = null, inputId, attachments = [] } = {}) => {
  const items = Array.isArray(attachments) ? attachments : []
  if (items.length === 0) return { inputs: { groups: [], files: [] }, attachments: [] }
  if (typeof port?.materializeInputs !== 'function') {
    return { error: '附件功能还没有接上' }
  }
  if (typeof inputId !== 'string' || inputId === '') return { error: '附件没有组 id' }
  try {
    const result = await port.materializeInputs({
      inputId,
      files: items.map(item => ({ name: item.name, mime: item.mime })),
    })
    const inputIdOf = typeof result?.inputId === 'string' && result.inputId !== '' ? result.inputId : inputId
    const files = (Array.isArray(result?.files) ? result.files : [])
      .map(file => ({ ...file, inputId: typeof file?.inputId === 'string' && file.inputId !== '' ? file.inputId : inputIdOf }))
    const byName = new Map(files.map(file => [file?.name, file]).filter(([name]) => typeof name === 'string'))
    const resolved = items.map(item => {
      const file = byName.get(item.name)
      if (file === undefined || typeof file.path !== 'string' || file.path === '') return null
      return { ...item, path: file.path, mime: file.mime ?? item.mime }
    })
    if (resolved.some(item => item === null)) {
      return { error: '附件没有准备好；稍后再试' }
    }
    return {
      inputs: { groups: [inputIdOf], files },
      attachments: resolved,
    }
  } catch {
    return { error: '附件没有准备好；稍后再试' }
  }
}

// 房间里可能有多条带附件的消息：保留最近的组和文件，去重后交给下一回合。
export const mergeInputs = (current, next) => {
  const groups = [...new Set([
    ...(Array.isArray(current?.groups) ? current.groups : []),
    ...(Array.isArray(next?.groups) ? next.groups : []),
  ].filter(id => typeof id === 'string' && id !== ''))].slice(-8)
  const files = [...(Array.isArray(current?.files) ? current.files : []), ...(Array.isArray(next?.files) ? next.files : [])]
    .filter(file => typeof file?.path === 'string' && file.path !== '')
    .filter((file, index, list) => list.findIndex(other => other.name === file.name && other.path === file.path) === index)
    .slice(-40)
  return groups.length === 0 ? null : { groups, files }
}
