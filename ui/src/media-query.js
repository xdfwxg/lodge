import { useEffect, useState } from 'react'

// 界面只在浏览器里跑；SSR/测试没有 matchMedia 时按“不是窄屏”处理。
export const useMediaQuery = query => {
  const matchesNow = () => typeof matchMedia === 'function' && matchMedia(query).matches
  const [matches, setMatches] = useState(matchesNow)
  useEffect(() => {
    if (typeof matchMedia !== 'function') return undefined
    const media = matchMedia(query)
    const onChange = () => setMatches(media.matches)
    onChange()
    if (typeof media.addEventListener === 'function') media.addEventListener('change', onChange)
    else media.addListener?.(onChange)
    return () => {
      if (typeof media.removeEventListener === 'function') media.removeEventListener('change', onChange)
      else media.removeListener?.(onChange)
    }
  }, [query])
  return matches
}
