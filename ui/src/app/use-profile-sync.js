import { useEffect, useState } from 'react'

// 服务端资料是全局唯一一份：这里只做“首屏还没有资料”到“拿到了”的过渡。
export const useProfileSync = serverProfile => {
  const [profile, setProfile] = useState(() => serverProfile ?? null)

  useEffect(() => {
    if (serverProfile === undefined || serverProfile === null) return
    const name = typeof serverProfile.name === 'string' ? serverProfile.name : ''
    const avatar = serverProfile.avatar ?? null
    setProfile(current => (
      current !== null && current.name === name && current.avatar === avatar ? current : { name, avatar }
    ))
  }, [serverProfile?.name, serverProfile?.avatar])

  return profile
}
