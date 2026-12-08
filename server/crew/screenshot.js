// 截图端口：产品只说“截哪份页面、放到哪里”。
// 渲染由基座登记过的平台执行者跑（浏览器、边界和断网都在那里）；
// 组合根注入基座客户端，测试进程注入本地替身。没有配置端口就拒绝，不在本地驱动浏览器。
let runner = null

export const setCaptureRunner = fn => {
  runner = typeof fn === 'function' ? fn : null
}

// 没有页面、没有输出路径、或者基座如实回“没有图”时返回 null——视觉证据跳过，交付不因此失败。
// roots 是这次要碰的目录（页面、输出所在的副本）；基座只让它读声明过的根。
// 成功时回基座的事实（out、bundle 缺口等），产品只读它，不自己解析页面。
export const captureHtml = async ({ file, out, width = 1200, height = 900, roots = [], timeoutMs = 30_000, bundle = false, view = null } = {}) => {
  if (typeof file !== 'string' || typeof out !== 'string' || file === '' || out === '') return null
  if (typeof runner !== 'function') throw new Error('没有配置截图端口')
  const result = await runner({
    file,
    out,
    width,
    height,
    roots,
    timeoutMs,
    ...(bundle ? { bundle: true } : {}),
    ...(view ? { view } : {}),
  })
  return typeof result?.out === 'string' && result.out !== '' ? result : null
}
