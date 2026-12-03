// 交回时点名的文件，得真的在交付提交里。
// 只挑“证明命令用到了它”的那几个：那才是会让验收副本跑不起来、却又说不清为什么的情形。
export const missingSubmittedFilesOf = ({ submitted = [], commands = [], files = [] } = {}) => {
  const delivered = new Set(Array.isArray(files) ? files : [])
  const commandList = (Array.isArray(commands) ? commands : [])
    .map(command => (typeof command === 'string' ? command : ''))
    .filter(command => command !== '')
  return [...new Set(
    (Array.isArray(submitted) ? submitted : [])
      .map(file => String(file ?? '').trim())
      .filter(file => file !== '' && !delivered.has(file))
      .filter(file => commandList.some(command => command.includes(file))),
  )]
}
