// 越界事实的界面措辞：基座只报“什么操作、碰了哪里”，房间说人话。
// 一个概念一处文案；文案门禁扫这里（shared/denial-copy.test.js）。
const LOCAL_HOSTS = new Set(['*', 'localhost', '127.0.0.1', '::1', '[::1]'])

// 网络目标形如 `remote:localhost:8080`：只留用户能认的“哪个端口/哪台机器”。
const networkWhereOf = target => {
  const raw = String(target).trim().replace(/^remote:/, '')
  const match = raw.match(/^([^:[\]]+|\[[^\]]+\]):(\d+)$/)
  if (match === null) return raw
  const [, host, port] = match
  if (host === '*') return `端口 ${port}`
  if (LOCAL_HOSTS.has(host)) return `本机端口 ${port}`
  return `${host}:${port}`
}

export const denialTextOf = ({ operation = '', target = '' } = {}) => {
  const op = String(operation)
  const network = op === 'network-outbound' || op === 'network-bind'
  const verb = op.startsWith('file-read')
    ? '读'
    : op.startsWith('file-write') || op.startsWith('file-create') || op.startsWith('file-unlink')
      ? '写'
      : op === 'network-outbound'
        ? '连到'
        : op === 'network-bind'
          ? '监听'
          : op.startsWith('process-exec')
            ? '启动'
            : ''
  const raw = String(target).trim()
  const where = network ? networkWhereOf(raw) : raw
  if (verb === '') {
    return where === '' ? '被运行限制挡住' : `被运行限制挡住：${op} ${where}`.trim()
  }
  if (where === '') return `被运行限制挡住：试过${verb === '连到' ? '连网' : verb}`
  // “连到本机端口 8080”连写；机器地址和文件/进程路径空一格。
  const tight = network && /^(本机)?端口 /.test(where)
  return `被运行限制挡住：试过${verb}${tight ? '' : ' '}${where}`
}
