// 提交和推送前的门禁按本次改动裁剪：只跳过与改动无关的重步骤，其余照跑。
// 不裁剪“能不能过”的判定，只裁剪“有没有必要跑”：看不懂的改动一律跑全套。
import { gatesFor } from './gates.mjs'

const under = (paths, prefix) => {
  const base = prefix.replace(/\/+$/, '')
  return paths.some(path => path === base || path.startsWith(`${base}/`))
}
const anyOf = (paths, list) => list.some(prefix => under(paths, prefix))
const exact = (paths, names) => paths.some(path => names.includes(path))

const BUILD_FILES = [
  'package.json',
  'package-lock.json',
  'vite.config.js',
  'vite.config.mjs',
  'playwright.config.js',
  'playwright.config.mjs',
  'index.html',
]

// 每一步在什么改动下必须跑。没列出的步骤永远跑——省的是几十秒，
// 漏一次真 bug 代价更高，所以规则只覆盖依赖关系明确的几步。
const RELEVANT = {
  // 界面端到端会起真实应用、连假基座：只对界面、共享契约和服务端改动有意义。
  'test:ui': ({ paths }) => anyOf(paths, ['ui/', 'e2e/', 'shared/', 'server/']) || exact(paths, BUILD_FILES),
  // Electron 冒烟跑的是构建后的桌面壳。
  'smoke:electron': ({ paths }) => anyOf(paths, ['ui/', 'electron/', 'platform/', 'assets/']) ||
    exact(paths, [...BUILD_FILES, 'scripts/smoke-electron.mjs']),
  // 基座两套测试（cargo + 驱动契约）只看基座自己的改动。
  'check:base': ({ paths }) => under(paths, 'base-rs/') || exact(paths, ['package.json']),
  'check:sandbox': ({ paths }) => under(paths, 'base-rs/') || exact(paths, ['package.json']),
  // 评测用例的静态校验只看用例本身。
  'eval:rooms -- --validate': ({ paths }) => under(paths, 'evals/'),
}

export const stepsForChangedPaths = (paths, { ci = false } = {}) => {
  const list = (Array.isArray(paths) ? paths : [])
    .map(path => String(path ?? '').trim())
    .filter(path => path !== '')
  // 读不到暂存区就不裁剪：宁可全跑，也不拿一份空清单把门禁跳过去。
  if (list.length === 0) return gatesFor({ ci })
  // 改门禁本身（脚本或钩子）时不做裁剪：要验证的是整套门禁还成立。
  if (list.some(path => under([path], 'scripts/') || under([path], '.githooks/'))) return gatesFor({ ci })
  return gatesFor({ ci }).filter(step => (
    RELEVANT[step] === undefined ? true : RELEVANT[step]({ paths: list })
  ))
}

export const SCOPEABLE_STEPS = Object.freeze(Object.keys(RELEVANT))
