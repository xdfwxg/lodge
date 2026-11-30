// 基座 SSE 的游标：全局一份。每条连接看到的是同一条火线，最高位一致，
// 所以一个游标就能回答“上次读到哪”。它让重启后的第一条连接尽量接着上次，
// 而不是从基座最早的 2000 帧重新开始。写盘节流：游标每帧都变，不能每帧写文件。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const dataDir = () => (
  typeof process.env.CREW_DATA_DIR === 'string' && process.env.CREW_DATA_DIR !== ''
    ? resolve(process.env.CREW_DATA_DIR)
    : join(process.cwd(), '.data')
)
const file = () => join(dataDir(), 'base-cursor')

export const readBaseCursor = () => {
  try {
    const value = readFileSync(file(), 'utf8').trim()
    return value === '' ? null : value
  } catch {
    return null
  }
}

let pending = null
let timer = null
let written = null

export const flushBaseCursor = () => {
  if (timer !== null) {
    clearTimeout(timer)
    timer = null
  }
  const value = pending
  pending = null
  if (value === null || value === written) return false
  try {
    mkdirSync(dirname(file()), { recursive: true })
    const temp = `${file()}.tmp`
    writeFileSync(temp, `${value}\n`)
    renameSync(temp, file())
    written = value
    return true
  } catch {
    return false
  }
}

export const rememberBaseCursor = id => {
  if (typeof id !== 'string' || id === '') return
  pending = id
  if (timer !== null) return
  timer = setTimeout(flushBaseCursor, 2_000)
  timer.unref?.()
}

