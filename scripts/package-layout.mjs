import { join } from 'node:path'

// 打包产物的目录形状是发布契约：冒烟脚本和测试读同一份清单，避免“清单里少一项”。
// 只发 macOS：基座是我们自己的 Rust 可执行文件，随包放在 Resources/base-rs。
// 纯净包（--clean）不带 agent runtime，清单里也不要求它。
export const packageLayout = ({ app, runtimes = true }) => {
  const resources = join(app, 'Contents', 'Resources')
  return {
    resources,
    binary: join(app, 'Contents', 'MacOS', 'Lodge'),
    required: [
      'app/server/index.js',
      'app/shared/system-policy.js',
      'app/ui/dist/index.html',
      // server 以 resources/app 为根读这几样，缺一个就起不来或装不上角色技能。
      'app/platform/paths.js',
      'app/skills/role-packs/NOTICE.md',
      // server 在 asar 外跑，它的运行时依赖必须也在外面。
      'app/node_modules/nodemailer/package.json',
      'base-rs/lodge-base-slice',
      'base-rs/lodge-render',
      ...(runtimes ? ['runtimes/pi/pi'] : []),
      'licenses/third_party/OpenMausBot-LICENSE.txt',
    ],
  }
}

export const packageArgs = argv => {
  const at = argv.indexOf('--app')
  const value = at < 0 ? undefined : argv[at + 1]
  return {
    app: typeof value === 'string' && !value.startsWith('--') ? value : 'release/mac-arm64/Lodge.app',
    clean: argv.includes('--clean'),
  }
}
