import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

export default defineConfig({
  root: fileURLToPath(new URL('./ui', import.meta.url)),
  base: './',
  resolve: { dedupe: ['react', 'react-dom'] },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        // 开发态写操作也要带动作令牌：令牌由 scripts/dev.mjs 生成，服务端和这里拿到的是同一个。
        configure: proxy => {
          const token = process.env.LODGE_ACTION_TOKEN
          if (typeof token !== 'string' || token === '') return
          proxy.on('proxyReq', request => request.setHeader('x-lodge-action', token))
        },
      },
    },
  },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 2048 },
})
