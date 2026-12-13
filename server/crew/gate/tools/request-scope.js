// 扩包申请：只收形状；放不放行由平台看“是不是别人的包”再定。
export const requestScope = ({ args }) => {
  const path = String(args.path ?? '').trim()
  if (path === '') return { ok: false, text: '缺少 path：写要改的文件路径（相对仓库根）。' }
  if (path.startsWith('/') || path.includes('..')) return { ok: false, text: 'path 要写仓库里的相对路径，不能是绝对路径或带 ..。' }
  const why = String(args.why ?? '').trim().slice(0, 200)
  return {
    ok: true,
    text: `已申请：${path.slice(0, 120)}${why === '' ? '' : `（${why}）`}。平台会放行不属于别人的文件；先改再申请会被当场停下。`,
    structured: { ok: true, kind: 'scope', path: path.slice(0, 200), why },
  }
}
