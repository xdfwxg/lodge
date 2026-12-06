import { desktopMcpAvailable } from '../../../desktop-mcp.js'

export const resolveWorkspaceProvider = ({ body, workspace, requestedRepo, sourceRepo, workspacePort, preferPlainForEmpty = false }) => {
  const explicitWorkspace = typeof body.workspaceProvider === 'string' ? body.workspaceProvider.trim() : ''
  let provider = workspace
  if (provider === null) {
    if (explicitWorkspace !== '') {
      provider = workspacePort.byId(explicitWorkspace)
      if (provider === undefined) return { error: '这个工作文件夹类型还不支持' }
      if (requestedRepo !== '') {
        const probe = provider.probeSource({ source: sourceRepo })
        if (!probe.ok) return { error: probe.error }
      }
    } else if (requestedRepo === '') {
      // 工作室可以没选文件夹：用空目录 + 复制隔离，不为日常任务先造一个 git 仓库。
      provider = preferPlainForEmpty ? (workspacePort.byId('plain') ?? workspacePort.default) : workspacePort.default
    } else {
      const gitProbe = workspacePort.default.probeSource({ source: sourceRepo })
      const directProbe = workspacePort.byId('direct').probeSource({ source: sourceRepo })
      provider = gitProbe.ok ? workspacePort.default : directProbe.ok ? workspacePort.byId('direct') : workspacePort.default
    }
  }
  if (provider === undefined) return { error: '这个工作文件夹类型还不支持' }
  if (provider.capabilities?.().desktop === true && !desktopMcpAvailable()) {
    return { error: '这台电脑还没有接上电脑操作的提供方；先配置 LODGE_DESKTOP_MCP_URL' }
  }
  if (requestedRepo !== '' && provider.id === 'plain') {
    const probe = provider.probeSource({ source: sourceRepo })
    if (!probe.ok) return { error: probe.error }
  }
  return { provider }
}

export const prepareWorkspace = async ({ provider, sourceRepo, short, roster, workspacePort }) => {
  let workspaces
  try {
    workspaces = provider.prepareRoom({ source: sourceRepo, short, members: roster })
  } catch (error) {
    // git / 磁盘 / 权限问题不是用户的业务拒绝；交给组合根显式 500。
    throw new Error(`工作文件夹不可用：${error?.message ?? error}`)
  }
  const roomId = `room-${short}`
  try {
    for (const member of roster) {
      const memberPath = workspaces.members[member.id]?.path
      if (typeof memberPath !== 'string' || memberPath === '') {
        throw new Error(`工作文件夹没有为「${member.name ?? member.id}」准备好`)
      }
      await workspacePort.writeMemberEnv({ room: { id: roomId }, memberId: member.id, path: memberPath, port: workspaces.ports?.[member.id] })
    }
    if (workspaces.integration?.path !== undefined) {
      await workspacePort.writeMemberEnv({ room: { id: roomId }, memberId: 'integration', path: workspaces.integration.path, port: workspaces.ports?.integration })
    }
  } catch (error) {
    try { provider.cleanupRoom?.({ source: sourceRepo, workspaces }) } catch {}
    throw error
  }
  return workspaces
}
