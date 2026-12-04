// 本机默认端口只在这一个地方定义：界面/API 的 Lodge、基座的控制面。
// 服务入口、桌面外壳和脚本都读这里；换默认端口只改这一处。
export const DEFAULT_LODGE_PORT = 8787
export const DEFAULT_BASE_PORT = 8799
export const DEFAULT_LODGE_URL = `http://127.0.0.1:${DEFAULT_LODGE_PORT}`
export const DEFAULT_BASE_URL = `http://127.0.0.1:${DEFAULT_BASE_PORT}`
