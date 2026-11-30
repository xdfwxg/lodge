import * as directWorkspace from './direct.js'
import * as gitWorkspace from './git.js'
import * as plainWorkspace from './plain.js'
import * as desktopWorkspace from './desktop.js'

// Workspace 端口：业务只认 provider，不直接调用 git。git 是默认实现。
const providers = new Map()

export const registerWorkspaceProvider = (id, provider) => {
  providers.set(id, provider)
}

registerWorkspaceProvider(gitWorkspace.id, gitWorkspace)
registerWorkspaceProvider(directWorkspace.id, directWorkspace)
registerWorkspaceProvider(plainWorkspace.id, plainWorkspace)
registerWorkspaceProvider(desktopWorkspace.id, desktopWorkspace)

export const defaultWorkspace = gitWorkspace

export const workspaceById = id => providers.get(id)

// 注册表的唯一清单：一致性测试遍历它，新 provider 漏登记或漏实现副本端口都会红。
export const workspaceProviderIds = () => [...providers.keys()]

export const workspaceProvider = room => {
  const id = room?.workspace?.provider ?? gitWorkspace.id
  const provider = providers.get(id)
  if (provider === undefined) throw new Error(`未知的工作区 provider：${id}`)
  return provider
}
