import { copyIssueOf } from '../../shared/product-copy.js'

// 业务错误本来就是给人看的；内部词、英文底层错误一律换成固定的话。
const CJK = /[一-鿿]/
// 底层失败会带状态码、接口地址、JSON 或全大写的错误码（`base 409 /api/groups/…: {...}`）；
// 这些不是给人看的话。正常的句子允许出现产品名和引擎名（Windows、Codex、Pi）。
const RAW = /\/api\/|[{}<>]|\.json\b|https?:\/\/|\b(?:base|HTTP)\s*[45]\d\d\b|\b[A-Z][A-Z0-9_]{3,}\b/

export const humanErrorText = (error, fallback = 'Lodge 没连上，稍后自动重试') => {
  const text = String(error ?? '').trim()
  return text === '' || !CJK.test(text) || RAW.test(text) || copyIssueOf(text) !== null ? fallback : text
}

// 拼在句子后面：中文的业务原因保留，英文或内部词不露出来。
export const errorSuffix = error => {
  const text = String(error ?? '').trim()
  return CJK.test(text) && !RAW.test(text) && copyIssueOf(text) === null ? `：${text}` : ''
}
