// 用户资料只有服务端一份（`/api/state` 的 profile）：名字、头像都从那里读，
// 这里只留纯显示与本地图片处理。

export const profileInitial = profile => (
  typeof profile?.name === 'string' && profile.name.trim() !== '' ? profile.name.trim().slice(0, 1) : ''
)

// 头像先裁成 128px 方图再上传，别把整张照片塞进资料里。
export const readAvatar = file => new Promise((resolve, reject) => {
  if (file === null || file === undefined || !String(file.type ?? '').startsWith('image/')) {
    reject(new Error('选一张图片'))
    return
  }
  const reader = new FileReader()
  reader.onerror = () => reject(new Error('这张图片读不了'))
  reader.onload = () => {
    const image = new Image()
    image.onerror = () => reject(new Error('这张图片读不了'))
    image.onload = () => {
      const size = 128
      const side = Math.min(image.width, image.height)
      const canvas = document.createElement('canvas')
      canvas.width = size
      canvas.height = size
      const context = canvas.getContext('2d')
      if (context === null) {
        reject(new Error('这张图片读不了'))
        return
      }
      context.drawImage(
        image,
        Math.max(0, (image.width - side) / 2),
        Math.max(0, (image.height - side) / 2),
        side,
        side,
        0,
        0,
        size,
        size,
      )
      resolve(canvas.toDataURL('image/jpeg', 0.86))
    }
    image.src = String(reader.result)
  }
  reader.readAsDataURL(file)
})
