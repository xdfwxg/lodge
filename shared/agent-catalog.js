// 还没装、但 Lodge 认得的 Agent：装什么、去哪看文档、装完怎么检查。
// 命令只写官方入口；会变的是版本号，不是入口。界面只展示，不自动执行。
export const AGENT_CATALOG = Object.freeze([
  {
    id: 'gemini',
    name: 'Gemini CLI',
    install: 'npm install -g @google/gemini-cli',
    docs: 'https://github.com/google-gemini/gemini-cli',
    note: '说 ACP，装好后点“检查并登记”就能进工作室。',
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    install: 'npm install -g opencode-ai',
    docs: 'https://opencode.ai/docs',
    note: '一次性 CLI；登记时会自动认它能做什么。',
  },
  {
    id: 'cursor-agent',
    name: 'Cursor Agent',
    docs: 'https://cursor.com/cli',
    note: '按官方文档安装；装好后回来点“检查并登记”。',
  },
  {
    id: 'aider',
    name: 'Aider',
    install: 'python3 -m pip install aider-install && aider-install',
    docs: 'https://aider.chat/docs/install.html',
    note: '一次性 CLI；登记时会自动认它能做什么。',
  },
])

// 本机还缺哪些：目录里、但确认列表里没有的。
export const missingAgentsOf = engines => {
  const present = new Set((engines ?? []).map(engine => engine?.id).filter(Boolean))
  return AGENT_CATALOG.filter(item => !present.has(item.id))
}
