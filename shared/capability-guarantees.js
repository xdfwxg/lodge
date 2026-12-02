// 能力的用户措辞与“硬保证”归属：产品判断，不放基座的能力表里。
// 基座只描述探针和状态（degradedOk 是状态语义）；这里决定叫什么、哪条硬到能拦计划。
export const CAPABILITY_GUARANTEES = Object.freeze({
  'write-boundary': Object.freeze({ label: '只能写工作副本', hard: true }),
  'credential-reads': Object.freeze({ label: '密码和密钥读不到', hard: true }),
  'foreign-copies': Object.freeze({ label: '别人的副本读不到', hard: true }),
  'strict-read-isolation': Object.freeze({ label: '仓库外读不到', hard: true }),
  egress: Object.freeze({ label: '上网只走允许的网站', hard: true }),
  'local-listen': Object.freeze({ label: '本机端口不开放', hard: true }),
  signals: Object.freeze({ label: '停得下进程', hard: true }),
  'env-scrub': Object.freeze({ label: '环境变量已清理', hard: true }),
  'file-cap': Object.freeze({ label: '单个文件有上限', hard: true }),
  'work-capability': Object.freeze({ label: '检查能在边界里跑', hard: true }),
})

export const capabilityLabelOf = id => CAPABILITY_GUARANTEES[id]?.label ?? String(id ?? '')

export const isHardCapability = id => CAPABILITY_GUARANTEES[id]?.hard === true
