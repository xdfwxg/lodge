// 交回时点名的文件，得真的在交付提交里。
// 只挑“检查命令用到了它”的那几个：那才是会让验收副本跑不起来、却又说不清为什么的情形。
export const missingSubmittedFilesOf = ({ submitted = [], checks = [], files = [] } = {}) => {
  const delivered = new Set(Array.isArray(files) ? files : [])
  const commands = (Array.isArray(checks) ? checks : [])
    .map(check => (typeof check?.command === 'string' ? check.command : ''))
    .filter(command => command !== '')
  return [...new Set(
    (Array.isArray(submitted) ? submitted : [])
      .map(file => String(file ?? '').trim())
      .filter(file => file !== '' && !delivered.has(file))
      .filter(file => commands.some(command => command.includes(file))),
  )]
}
