import { Fragment, createContext, createElement as h, useContext, useMemo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { filePathOf, isAbsoluteFilePath, pathTokensOf } from '../../shared/file-path.js'

const plugins = [remarkGfm]
// 代码块和行内代码共用 code 渲染器；块里的路径不是引用，不能变成按钮。
const InCodeBlock = createContext(false)

const languageOf = children => {
  const child = Array.isArray(children) ? children[0] : children
  const className = typeof child?.props?.className === 'string' ? child.props.className : ''
  return className.match(/(?:^|\s)language-([\w+#.-]+)/)?.[1]?.toLowerCase() ?? ''
}

// 所有代码块共用一条头：左边是用途/语言，右边复制块里的原文。
// Markdown 围栏块传 children，证据、命令、草稿这些纯文本传 text；复制和反馈只有这一份实现。
export function CodePanel({
  text = '',
  children = null,
  label = '代码',
  labels = null,
  className = '',
  bodyClassName = '',
  wrap = false,
  copyAriaLabel = '复制代码',
}) {
  const [copied, setCopied] = useState(false)
  const block = useRef(null)
  const copyLabel = labels?.code?.copyLabel ?? '复制'
  const copiedLabel = labels?.code?.copiedLabel ?? '已复制'
  const copy = () => {
    const value = text !== '' ? text : (block.current?.textContent ?? '')
    if (typeof navigator === 'undefined' || navigator.clipboard === undefined) return
    void navigator.clipboard.writeText(value).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }).catch(() => {})
  }
  const bodyClass = `code-panel-body${wrap ? ' code-panel-wrap' : ''}${bodyClassName === '' ? '' : ` ${bodyClassName}`}`
  return h('div', { className: className === '' ? 'code-panel' : `code-panel ${className}` },
    h('div', { className: 'code-panel-head' },
      h('span', { className: 'code-panel-label', title: label }, label),
      h('button', {
        type: 'button',
        className: 'code-panel-copy',
        onClick: copy,
        'aria-label': copied ? copiedLabel : copyAriaLabel,
      }, copied ? copiedLabel : copyLabel)),
    h('pre', { ref: block, tabIndex: 0, className: bodyClass }, children ?? text),
    h('span', { className: 'visually-hidden', role: 'status', 'aria-live': 'polite' }, copied ? copiedLabel : ''))
}

function CodeBlock({ children, labels }) {
  return h(CodePanel, { children, labels, label: languageOf(children) || '代码' })
}

// 只有房间里真实存在的成员才做成药丸；@you 这类不是成员，按普通文字显示。
// 名字可能带空格（Claude Code），按已知成员名匹配，不用只认单词字符的正则。
const escapePattern = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const mentionParts = (text, prefix, names) => {
  if (names === null || !text.includes('@')) return [text]
  const known = [...names]
    .filter(value => typeof value === 'string' && value !== '')
    .sort((a, b) => b.length - a.length)
  if (known.length === 0) return [text]
  const pattern = new RegExp(`(@(?:${known.map(escapePattern).join('|')}))`, 'g')
  return text.split(pattern).map((part, index) => (
    part.startsWith('@') && known.includes(part.slice(1))
      ? h('span', { key: `${prefix}-${index}`, className: 'crew-mention' }, part)
      : part
  ))
}

const withMentions = (children, names) => (Array.isArray(children) ? children : [children]).flatMap((child, index) => (
  typeof child === 'string' ? mentionParts(child, `mention-${index}`, names) : [child]
))

const textOf = children => (Array.isArray(children)
  ? children.map(textOf).join('')
  : (typeof children === 'string' ? children : ''))

// 行内代码里的路径可以点开；命令、URL、包名和风格化标识符保持原样。
function InlineCode({ children, className, onOpenFile, fileRoot }) {
  const inBlock = useContext(InCodeBlock)
  const file = inBlock || typeof onOpenFile !== 'function' ? null : filePathOf(textOf(children))
  const usable = file !== null && (isAbsoluteFilePath(file.path) || String(fileRoot ?? '') !== '')
  if (!usable) return h('code', { className }, children)
  return h('button', {
    type: 'button',
    className: 'md-file-link',
    title: `打开 ${file.path}`,
    'aria-label': `打开 ${file.path}`,
    onClick: () => onOpenFile(file.path, file.line, file.column),
  }, children)
}

const elements = (labels, names, files = {}) => ({
  pre: ({ children }) => h(InCodeBlock.Provider, { value: true }, h(CodeBlock, { labels }, children)),
  code: ({ children, className }) => h(InlineCode, {
    children,
    className,
    onOpenFile: files.onOpenFile ?? null,
    fileRoot: files.fileRoot ?? '',
  }),
  p: ({ children }) => h('p', null, withMentions(children, names)),
  li: ({ children }) => h('li', null, withMentions(children, names)),
})

// 复制一段已经定稿的文字；结论卡用它，避免用户手动选中长段。
export function CopyButton({ text = '', label = '复制', copiedLabel = '已复制', className = 'crew-link', icon = null }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    if (typeof navigator === 'undefined' || navigator.clipboard === undefined) return
    void navigator.clipboard.writeText(String(text ?? '')).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }).catch(() => {})
  }
  const title = copied ? copiedLabel : label
  return h('button', {
    type: 'button',
    className,
    'aria-label': title,
    title,
    onClick: copy,
  }, icon === null ? title : h(icon))
}

// 悬停/聚焦才出现的图标动作；文字标签留在 title 和 aria-label，不靠图标猜。
export function IconAction({ icon, label, onClick, className = 'crew-icon-action' }) {
  return h('button', {
    type: 'button',
    className,
    'aria-label': label,
    title: label,
    onClick,
  }, h(icon))
}

// 不走 Markdown 的纯文本（判定结论、交接句、系统提示）里，绝对路径和文件名也能点开。
// 切词在 shared/file-path.js，动作面板找文件用同一份；命令和普通句子不会被误认。
export function FilePathText({ text, onOpenFile = null, fileRoot = '' }) {
  const value = String(text ?? '')
  if (typeof onOpenFile !== 'function' || value === '') return value
  const parts = []
  for (const [index, token] of pathTokensOf(value).entries()) {
    const file = token.file
    const usable = file !== null && (isAbsoluteFilePath(file.path) || String(fileRoot ?? '') !== '')
    if (!usable) {
      parts.push(`${token.lead}${token.text}${token.trail}`)
      continue
    }
    parts.push(token.lead, h('button', {
      key: `file-${index}`,
      type: 'button',
      className: 'md-file-link',
      title: `打开 ${file.path}`,
      'aria-label': `打开 ${file.path}`,
      onClick: () => onOpenFile(file.path, file.line, file.column),
    }, token.text), token.trail)
  }
  return h(Fragment, null, ...parts)
}

// 系统消息不走 Markdown，但仍要和成员交接一样，把真实的 @ 画成药丸。
export function MentionText({ text, mentions = null }) {
  const names = Array.isArray(mentions) && mentions.length > 0 ? new Set(mentions) : null
  return h('span', null, ...withMentions(String(text ?? ''), names))
}

const BOLD = /\*\*([^*\n]+)\*\*/g

// CommonMark 不认“字**“引号”**字”这种紧贴标点的加粗；在边界补一个零宽空格，
// 让中文标点也能正常显示成加粗，而不是把 ** 原样露出来。
export const repairBoldEdges = text => String(text ?? '')
  .split(/(```[\s\S]*?```|`[^`\n]+`)/g)
  .map(part => (
    part.startsWith('`')
      ? part
      : part.replace(BOLD, (whole, inner) => {
        const start = /^[“”‘’《》「」『』（）()【】[\]{}<>—…,.，。；：、！？!?:;]/u.test(inner) ? '​' : ''
        const end = /[“”‘’《》「」『』（）()【】[\]{}<>—…,.，。；：、！？!?:;]$/u.test(inner) ? '​' : ''
        return start === '' && end === '' ? whole : `**${start}${inner}${end}**`
      })
  ))
  .join('')

export function MarkdownText({
  text,
  labels,
  variant,
  mentions = null,
  onOpenFile = null,
  fileRoot = '',
}) {
  const names = Array.isArray(mentions) && mentions.length > 0 ? new Set(mentions) : null
  const signature = names === null ? '' : [...names].join('\u0000')
  const components = useMemo(
    () => elements(labels, names, { onOpenFile, fileRoot }),
    [labels?.code?.copyLabel, labels?.code?.copiedLabel, signature, onOpenFile, fileRoot],
  )
  return h('div', { className: variant === 'compact' ? 'md_markdown md-compact' : 'md_markdown' },
    h(Markdown, { remarkPlugins: plugins, components }, repairBoldEdges(text)))
}
