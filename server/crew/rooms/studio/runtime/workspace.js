import { workspaceProvider } from '../../../workspace/index.js'

export const workspaceOf = room => workspaceProvider(room)

export const vcsOf = room => workspaceOf(room).capabilities().vcs ?? 'none'
