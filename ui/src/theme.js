// Lodge 自己的主题令牌：只有界面实际用到的那一层，不依赖 vendored UI。
// 细颗粒只给灵动岛用；PNG 颗粒随令牌走，其他地方拿不到也不该用。
const GRAIN = 'url("data:image/png;base64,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")'

const BASE = {
  '--bt-text-body': '16px',
  '--bt-leading-body': '24px',
  '--bt-tracking-body': '0',
  '--bt-text-label': '15px',
  '--bt-text-helper': '13px',
  '--bt-focus-ring-w': '2px',
  '--bt-focus-ring-offset': '3px',
  '--bt-control-h-sm': '28px',
  '--bt-control-h': '32px',
  '--bt-control-h-lg': '36px',
  '--bt-control-h-xl': '44px',
  '--bt-space-1': '4px',
  '--bt-space-2': '8px',
  '--bt-space-3': '12px',
  '--bt-space-4': '16px',
  '--bt-space-5': '24px',
  '--bt-space-6': '32px',
  '--bt-ease': 'cubic-bezier(.2,.8,.2,1)',
  '--bt-radius-control': '6px',
  '--bt-radius-card': '12px',
  '--bt-radius-sheet': '16px',
  '--bt-dur-fast': '.12s',
  '--bt-dur-slow': '.2s',
  '--bt-font': 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "PingFang SC", "PingFang TC", "Hiragino Sans", "Apple SD Gothic Neo", "Microsoft YaHei", sans-serif',
  '--bt-leading-label': '22px',
  '--bt-leading-helper': '20px',
  '--bt-text-section': '14px',
  '--bt-leading-section': '22px',
  '--bt-text-title': '20px',
  '--bt-leading-title': '26px',
  '--bt-text-hero': '26px',
  '--bt-leading-hero': '32px',
  '--bt-tracking-meta': '.01em',
  '--bt-tracking-title': '-.01em',
  '--bt-tracking-hero': '-.02em',
  '--bt-font-mono': 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  '--bt-grain': GRAIN,
}

const LIGHT = {
  ...BASE,
  '--bt-main': '#e8e8e8',
  '--bt-bg': '#e8e8e8',
  '--bt-sidebar': '#e8e8e8',
  '--bt-chat-bg': '#e8e8e8',
  '--bt-card': '#ffffff',
  '--bt-bubble': '#ffffff',
  '--bt-out-bubble': '#EFEFEF',
  '--bt-out-bubble-ink': '#141414',
  '--bt-ink': '#141414',
  '--bt-ink-2': 'rgba(20,20,20,.6)',
  '--bt-ink-3': '#5C6470',
  '--bt-line': 'rgba(20,20,20,.05)',
  '--bt-line-2': 'rgba(20,20,20,.15)',
  '--bt-hover': 'rgba(119,119,119,.09)',
  '--bt-active': 'rgba(119,119,119,.17)',
  '--bt-accent': '#3A55D9',
  '--bt-accent-ink': '#ffffff',
  '--bt-user': '#070707',
  '--bt-user-ink': '#fcfcfc',
  '--bt-tag-bg': 'rgba(20,20,20,.06)',
  '--bt-tag-ink': '#565E6A',
  '--bt-green': '#00c972',
  '--bt-star': '#ff9800',
  '--bt-danger': '#e02135',
  '--bt-danger-soft': '#FBE0E3',
  '--bt-input-bg': 'transparent',
  '--bt-field-bg': '#F5F5F6',
  '--bt-field-line': 'rgba(20,20,20,.10)',
  '--bt-ink-4': '#6B7280',
  '--bt-accent-text': '#2F4AB5',
  '--bt-focus-ring': '#2F4AB5',
  '--bt-danger-text': '#B3261E',
  '--bt-success-text': '#0B6B3A',
  '--bt-warning-text': '#8F4E00',
  // Solid blends that replace color-mix() at runtime: ink shades, washes, chips, lines.
  '--bt-shade-1': '#FAFAFA',
  '--bt-shade-2': '#F6F6F6',
  '--bt-shade-3': '#EFEFEF',
  '--bt-shade-4': '#EAEAEA',
  '--bt-scrollbar-thumb': '#D3D3D3',
  '--bt-success-wash': '#F0FCF7',
  '--bt-danger-wash': '#FDEDEF',
  '--bt-warning-wash': '#FFF6E8',
  '--bt-result-bg': '#F7F7F5',
  '--bt-result-line': 'rgba(20,20,20,.10)',
  '--bt-accent-wash': '#EFF1FC',
  '--bt-topic-bg': '#E5ECFF',
  '--bt-topic-shadow': '0 2px 10px rgba(90,110,180,.12)',
  '--bt-success-soft': '#DBF7EB',
  '--bt-warning-soft': '#FFF2DE',
  '--bt-line-success': '#88D5B4',
  '--bt-line-danger': '#DE8891',
  '--bt-line-accent': '#ABB3DB',
  '--bt-line-warning': '#EEB969',
  '--bt-island-shadow': '0 10px 30px rgba(0,0,0,.10)',
  '--bt-elev-1': '0 1px 2px rgba(20,20,20,.05), 0 3px 10px rgba(20,20,20,.06)',
  '--bt-elev-2': '0 8px 28px rgba(20,20,20,.14), 0 1px 3px rgba(20,20,20,.07)',
  '--bt-elev-3': '0 24px 64px rgba(20,20,20,.22), 0 2px 8px rgba(20,20,20,.10)',
  '--bt-alt-row': '#F4F5F6',
  '--bt-line-control': 'rgba(20,20,20,.48)',
}

const DARK = {
  ...BASE,
  '--bt-main': '#181818',
  '--bt-bg': '#181818',
  '--bt-sidebar': '#181818',
  '--bt-chat-bg': '#181818',
  '--bt-card': '#242424',
  '--bt-bubble': '#2b2b2b',
  '--bt-out-bubble': '#2E2E2E',
  '--bt-out-bubble-ink': '#F2F2F2',
  '--bt-ink': '#f2f2f2',
  '--bt-ink-2': 'rgba(242,242,242,.6)',
  '--bt-ink-3': '#96A0AE',
  '--bt-line': 'rgba(255,255,255,.08)',
  '--bt-line-2': 'rgba(255,255,255,.24)',
  '--bt-hover': 'rgba(160,160,160,.12)',
  '--bt-active': 'rgba(160,160,160,.2)',
  '--bt-accent': '#3B5BDB',
  '--bt-accent-ink': '#ffffff',
  '--bt-user': '#f2f2f2',
  '--bt-user-ink': '#141414',
  '--bt-tag-bg': 'rgba(255,255,255,.09)',
  '--bt-tag-ink': '#9AA4B2',
  '--bt-green': '#00c972',
  '--bt-star': '#ffa726',
  '--bt-danger': '#ff5a6a',
  '--bt-danger-soft': '#472A2D',
  '--bt-input-bg': 'transparent',
  '--bt-field-bg': '#2E2E30',
  '--bt-field-line': 'rgba(255,255,255,.10)',
  '--bt-ink-4': '#8A93A0',
  '--bt-accent-text': '#A8BCFF',
  '--bt-focus-ring': '#A8BCFF',
  '--bt-danger-text': '#FF98A3',
  '--bt-success-text': '#6CD6A2',
  '--bt-warning-text': '#E8AE63',
  // Solid blends that replace color-mix() at runtime: ink shades, washes, chips, lines.
  '--bt-shade-1': '#232323',
  '--bt-shade-2': '#272727',
  '--bt-shade-3': '#2E2E2E',
  '--bt-shade-4': '#323232',
  '--bt-scrollbar-thumb': '#3D3D3D',
  '--bt-success-wash': '#1D2D26',
  '--bt-danger-wash': '#352527',
  '--bt-warning-wash': '#382E20',
  '--bt-result-bg': '#2E2E2E',
  '--bt-result-line': 'rgba(255,255,255,.10)',
  '--bt-accent-wash': '#222532',
  '--bt-topic-bg': '#242C48',
  '--bt-topic-shadow': '0 2px 10px rgba(0,0,0,.35)',
  '--bt-success-soft': '#1A3A2C',
  '--bt-warning-soft': '#433520',
  '--bt-line-success': '#277352',
  '--bt-line-danger': '#954B52',
  '--bt-line-accent': '#3E476E',
  '--bt-line-warning': '#A37532',
  '--bt-island-shadow': '0 10px 30px rgba(0,0,0,.35)',
  '--bt-elev-1': '0 1px 2px rgba(0,0,0,.35), 0 3px 10px rgba(0,0,0,.28)',
  '--bt-elev-2': '0 8px 28px rgba(0,0,0,.50), 0 1px 3px rgba(0,0,0,.32)',
  '--bt-elev-3': '0 24px 64px rgba(0,0,0,.60), 0 2px 8px rgba(0,0,0,.38)',
  '--bt-alt-row': '#242628',
  '--bt-line-control': 'rgba(255,255,255,.38)',
}

const declarations = vars => Object.entries(vars).map(([name, value]) => `${name}:${value}`).join(';')

const themeCss = () => [
  `:root{${declarations(LIGHT)}}`,
  `body[data-ds-dark-theme]{${declarations(DARK)}}`,
].join('\n')

export const applyTheme = () => {
  const style = document.createElement('style')
  style.dataset.crewTheme = ''
  style.textContent = themeCss()
  document.head.append(style)
}

const THEME_KEY = 'lodge.theme'

export const themePreference = () => {
  try {
    const value = globalThis.localStorage?.getItem(THEME_KEY) ?? ''
    return value === 'dark' || value === 'light' ? value : null
  } catch {
    return null
  }
}

export const paintTheme = () => {
  const preference = themePreference()
  const dark = preference === null
    ? globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches === true
    : preference === 'dark'
  document.body.toggleAttribute('data-ds-dark-theme', dark)
  return dark ? 'dark' : 'light'
}

export const setThemePreference = value => {
  const next = value === 'dark' || value === 'light' ? value : null
  try {
    if (next === null) globalThis.localStorage?.removeItem(THEME_KEY)
    else globalThis.localStorage?.setItem(THEME_KEY, next)
  } catch {}
  paintTheme()
  return next
}

export const installTheme = () => {
  paintTheme()
  const media = globalThis.matchMedia?.('(prefers-color-scheme: dark)')
  const onChange = () => { if (themePreference() === null) paintTheme() }
  media?.addEventListener?.('change', onChange)
  return () => media?.removeEventListener?.('change', onChange)
}
