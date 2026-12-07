// 静态门禁：找出“用了但从没声明”的名字——漏 import、改名没跟上、删掉的函数还在调。
// 这类错误只有真的走到那条分支才会炸；停因、边界、收口这些路径恰恰最不容易被单测走到。
// 只做名字解析，不做类型和风格；解析失败按失败处理。
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as acorn from 'acorn'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const ROOTS = ['server', 'shared', 'ui/src', 'scripts', 'evals', 'electron', 'platform']
const EXTENSIONS = ['.js', '.mjs', '.cjs']
const SKIP_DIRS = new Set(['node_modules', 'fixtures', 'dist', 'build', '.data'])

// 运行环境自带的全局：Node、浏览器、ECMAScript。项目代码不该自己声明它们。
const GLOBALS = new Set([
  // ECMAScript
  'globalThis', 'undefined', 'NaN', 'Infinity', 'eval', 'parseInt', 'parseFloat',
  'isNaN', 'isFinite', 'encodeURI', 'encodeURIComponent', 'decodeURI', 'decodeURIComponent',
  'escape', 'unescape', 'Object', 'Function', 'Array', 'String', 'Number', 'Boolean',
  'Symbol', 'BigInt', 'Math', 'Date', 'RegExp', 'JSON', 'Promise', 'Proxy', 'Reflect',
  'Map', 'Set', 'WeakMap', 'WeakSet', 'WeakRef', 'FinalizationRegistry', 'Intl',
  'ArrayBuffer', 'SharedArrayBuffer', 'Atomics', 'DataView', 'Uint8Array', 'Uint16Array',
  'Uint32Array', 'Int8Array', 'Int16Array', 'Int32Array', 'Float32Array', 'Float64Array',
  'BigInt64Array', 'BigUint64Array', 'WebAssembly', 'Error', 'TypeError', 'RangeError',
  'SyntaxError', 'ReferenceError', 'EvalError', 'URIError', 'AggregateError',
  // Node
  'process', 'Buffer', 'require', 'module', 'exports', '__dirname', '__filename',
  'global', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  'setImmediate', 'clearImmediate', 'queueMicrotask', 'structuredClone',
  // Fetch / Web 平台
  'console', 'fetch', 'Request', 'Response', 'Headers', 'FormData', 'Blob', 'File',
  'FileList', 'FileReader', 'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder',
  'AbortController', 'AbortSignal', 'crypto', 'performance', 'navigator', 'caches',
  'WebSocket', 'EventSource', 'XMLHttpRequest', 'DOMException', 'atob', 'btoa',
  // 浏览器
  'window', 'self', 'document', 'location', 'history', 'screen', 'visualViewport',
  'localStorage', 'sessionStorage', 'indexedDB', 'IDBKeyRange', 'Notification',
  'Worker', 'SharedWorker', 'ServiceWorker', 'MessageChannel', 'MessagePort',
  'BroadcastChannel', 'matchMedia', 'getComputedStyle', 'getSelection', 'scrollTo',
  'scrollBy', 'scroll', 'alert', 'confirm', 'prompt', 'open', 'close', 'focus', 'blur',
  'print', 'postMessage', 'addEventListener', 'removeEventListener', 'dispatchEvent',
  'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback',
  'innerWidth', 'innerHeight', 'outerWidth', 'outerHeight', 'devicePixelRatio',
  'scrollX', 'scrollY', 'pageXOffset', 'pageYOffset', 'Image', 'Audio', 'Option',
  'event', 'name', 'status', 'origin', 'crossOriginIsolated',
  // DOM 类型
  'Event', 'CustomEvent', 'EventTarget', 'KeyboardEvent', 'MouseEvent', 'PointerEvent',
  'TouchEvent', 'WheelEvent', 'InputEvent', 'FocusEvent', 'DragEvent', 'ClipboardEvent',
  'AnimationEvent', 'TransitionEvent', 'MessageEvent', 'CloseEvent', 'ErrorEvent',
  'ProgressEvent', 'StorageEvent', 'Node', 'NodeList', 'NodeFilter', 'Element',
  'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLDivElement',
  'HTMLSpanElement', 'HTMLButtonElement', 'HTMLAnchorElement', 'HTMLImageElement',
  'HTMLCanvasElement', 'HTMLVideoElement', 'HTMLAudioElement', 'HTMLIFrameElement',
  'HTMLSelectElement', 'HTMLOptionElement', 'HTMLFormElement', 'HTMLScriptElement',
  'HTMLLinkElement', 'HTMLStyleElement', 'HTMLTemplateElement', 'HTMLSlotElement',
  'HTMLDialogElement', 'HTMLUnknownElement', 'SVGElement', 'SVGSVGElement',
  'DocumentFragment', 'ShadowRoot', 'Range', 'Selection', 'DOMParser', 'XMLSerializer',
  'XPathResult', 'CSS', 'customElements', 'CanvasRenderingContext2D', 'WebGLRenderingContext',
  'OffscreenCanvas', 'OffscreenCanvasRenderingContext2D', 'ImageData', 'ImageBitmap',
  'Path2D', 'FontFace', 'FontFaceSet', 'IntersectionObserver', 'ResizeObserver',
  'MutationObserver', 'PerformanceObserver', 'ReportingObserver', 'ReadableStream',
  'WritableStream', 'TransformStream', 'CompressionStream', 'DecompressionStream',
])

// 作用域：声明只往内层可见；查找沿父链走到模块顶层，最后落到全局。
class Scope {
  constructor(parent, fn = false) {
    this.parent = parent
    this.names = new Set()
    this.fn = fn
  }

  has(name) {
    for (let scope = this; scope !== null; scope = scope.parent) {
      if (scope.names.has(name)) return true
    }
    return false
  }
}

const declarePattern = (node, scope) => {
  if (node === null || node === undefined) return
  switch (node.type) {
    case 'Identifier':
      scope.names.add(node.name)
      break
    case 'ObjectPattern':
      for (const property of node.properties) {
        declarePattern(property.type === 'RestElement' ? property.argument : property.value, scope)
      }
      break
    case 'ArrayPattern':
      for (const element of node.elements) declarePattern(element, scope)
      break
    case 'AssignmentPattern':
      declarePattern(node.left, scope)
      break
    case 'RestElement':
      declarePattern(node.argument, scope)
      break
    default:
      break
  }
}

// var 和函数声明会提升：先把整个函数体里的声明收进函数作用域，再看引用。
// 遇到嵌套函数就停：它们的名字属于自己那一层。
const collectVars = (node, scope) => {
  if (node === null || node === undefined || typeof node.type !== 'string') return
  switch (node.type) {
    case 'VariableDeclaration':
      if (node.kind === 'var') for (const declarator of node.declarations) declarePattern(declarator.id, scope)
      break
    case 'FunctionDeclaration':
      if (node.id !== null) scope.names.add(node.id.name)
      break
    case 'FunctionExpression':
    case 'ArrowFunctionExpression':
    case 'ClassDeclaration':
    case 'ClassExpression':
      return
    case 'BlockStatement':
      for (const statement of node.body) collectVars(statement, scope)
      return
    default:
      for (const key of Object.keys(node)) {
        if (key === 'loc' || key === 'start' || key === 'end') continue
        const value = node[key]
        if (Array.isArray(value)) value.forEach(item => collectVars(item, scope))
        else if (value !== null && typeof value === 'object' && typeof value.type === 'string') collectVars(value, scope)
      }
  }
}

const predeclare = (statement, scope, { top = false } = {}) => {
  if (statement === null || statement === undefined) return
  if (statement.type === 'ImportDeclaration' && top) {
    for (const specifier of statement.specifiers) scope.names.add(specifier.local.name)
  }
  if (statement.type === 'VariableDeclaration' && statement.kind !== 'var') {
    for (const declarator of statement.declarations) declarePattern(declarator.id, scope)
  }
  if ((statement.type === 'FunctionDeclaration' || statement.type === 'ClassDeclaration') && statement.id !== null) {
    scope.names.add(statement.id.name)
  }
  if (top && statement.type === 'ExportNamedDeclaration' && statement.declaration !== null) {
    predeclare(statement.declaration, scope, { top: true })
  }
  if (top && statement.type === 'ExportDefaultDeclaration') {
    const declaration = statement.declaration
    if ((declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration') && declaration.id !== null) {
      scope.names.add(declaration.id.name)
    }
  }
}

// 遍历并收集“引用位置上的名字，却不在任何作用域里”的情况。
const analyze = ({ source, file = '', globals = GLOBALS }) => {
  const ast = acorn.parse(source, {
    ecmaVersion: 'latest',
    sourceType: file.endsWith('.cjs') ? 'script' : 'module',
    locations: true,
    allowHashBang: true,
    allowReturnOutsideFunction: true,
  })
  const findings = []

  const visit = (node, scope, parent, key) => {
    if (node === null || node === undefined || typeof node.type !== 'string') return
    switch (node.type) {
      case 'Program': {
        const program = new Scope(null)
        for (const statement of node.body) predeclare(statement, program, { top: true })
        collectVars(node, program)
        for (const statement of node.body) visit(statement, program, node, 'body')
        return
      }
      case 'ImportDeclaration':
      case 'ExportAllDeclaration':
        return
      case 'ExportNamedDeclaration':
        if (node.declaration !== null) {
          visit(node.declaration, scope, node, 'declaration')
          return
        }
        // export { localName }：没写 from 时 localName 是本地引用。
        if (node.source === null) {
          for (const specifier of node.specifiers) visit(specifier.local, scope, specifier, 'local')
        }
        return
      case 'ExportDefaultDeclaration':
        visit(node.declaration, scope, node, 'declaration')
        return
      case 'BlockStatement': {
        const block = new Scope(scope)
        for (const statement of node.body) predeclare(statement, block)
        for (const statement of node.body) visit(statement, block, node, 'body')
        return
      }
      case 'VariableDeclaration':
        for (const declarator of node.declarations) visit(declarator.init, scope, declarator, 'init')
        return
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression': {
        const fn = new Scope(scope, true)
        if (node.id !== null && node.id !== undefined) fn.names.add(node.id.name)
        for (const parameter of node.params) declarePattern(parameter, fn)
        if (node.body.type === 'BlockStatement') {
          collectVars(node.body, fn)
          visit(node.body, fn, node, 'body')
        } else {
          visit(node.body, fn, node, 'body')
        }
        return
      }
      case 'ClassDeclaration':
      case 'ClassExpression': {
        if (node.id !== null) scope.names.add(node.id.name)
        visit(node.superClass, scope, node, 'superClass')
        const body = new Scope(scope)
        for (const element of node.body.body) {
          if (element.computed) visit(element.key, body, element, 'key')
          if (element.value === null || element.value === undefined) continue
          if (element.value.type === 'FunctionExpression') {
            const fn = new Scope(body, true)
            for (const parameter of element.value.params) declarePattern(parameter, fn)
            collectVars(element.value.body, fn)
            visit(element.value.body, fn, element.value, 'body')
          } else {
            visit(element.value, body, element, 'value')
          }
        }
        return
      }
      case 'StaticBlock': {
        const block = new Scope(scope, true)
        for (const statement of node.body) predeclare(statement, block)
        collectVars(node, block)
        for (const statement of node.body) visit(statement, block, node, 'body')
        return
      }
      case 'CatchClause': {
        const block = new Scope(scope)
        declarePattern(node.param, block)
        visit(node.body, block, node, 'body')
        return
      }
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement': {
        const loop = new Scope(scope)
        // C 式 for 的声明在 init 里；for-in/of 的声明在 left 里。
        if (node.init !== null && node.init !== undefined && node.init.type === 'VariableDeclaration') {
          for (const declarator of node.init.declarations) declarePattern(declarator.id, loop)
        }
        if (node.left !== null && node.left !== undefined) {
          if (node.left.type === 'VariableDeclaration') {
            for (const declarator of node.left.declarations) declarePattern(declarator.id, loop)
            for (const declarator of node.left.declarations) visit(declarator.init, loop, declarator, 'init')
          } else {
            visit(node.left, loop, node, 'left')
          }
        }
        visit(node.init, loop, node, 'init')
        visit(node.test, loop, node, 'test')
        visit(node.update, loop, node, 'update')
        visit(node.right, loop, node, 'right')
        visit(node.body, loop, node, 'body')
        return
      }
      case 'Identifier': {
        const declarationPosition = parent !== null && (
          (parent.type === 'VariableDeclarator' && key === 'id') ||
          ((parent.type === 'FunctionDeclaration' || parent.type === 'FunctionExpression') && key === 'id') ||
          ((parent.type === 'ClassDeclaration' || parent.type === 'ClassExpression') && key === 'id') ||
          ((parent.type === 'ImportSpecifier' || parent.type === 'ImportDefaultSpecifier' || parent.type === 'ImportNamespaceSpecifier') && key === 'local') ||
          (parent.type === 'PropertyDefinition' && key === 'key' && parent.computed !== true) ||
          (parent.type === 'MethodDefinition' && key === 'key' && parent.computed !== true)
        )
        if (!declarationPosition && !scope.has(node.name) && !globals.has(node.name)) {
          findings.push({ line: node.loc.start.line, column: node.loc.start.column + 1, name: node.name })
        }
        return
      }
      case 'MemberExpression':
        visit(node.object, scope, node, 'object')
        if (node.computed) visit(node.property, scope, node, 'property')
        return
      case 'Property':
        if (node.computed) visit(node.key, scope, node, 'key')
        visit(node.value, scope, node, 'value')
        return
      case 'MethodDefinition':
      case 'PropertyDefinition':
        if (node.computed) visit(node.key, scope, node, 'key')
        visit(node.value, scope, node, 'value')
        return
      case 'LabeledStatement':
        visit(node.body, scope, node, 'body')
        return
      case 'BreakStatement':
      case 'ContinueStatement':
      case 'MetaProperty':
      case 'PrivateIdentifier':
        return
      default:
        for (const childKey of Object.keys(node)) {
          if (childKey === 'loc' || childKey === 'start' || childKey === 'end' || childKey === 'type') continue
          const value = node[childKey]
          if (Array.isArray(value)) {
            for (const item of value) {
              if (item !== null && typeof item === 'object' && typeof item.type === 'string') {
                visit(item, scope, node, childKey)
              }
            }
          } else if (value !== null && typeof value === 'object' && typeof value.type === 'string') {
            visit(value, scope, node, childKey)
          }
        }
    }
  }

  visit(ast, null, null, null)
  return findings
}

export { analyze as findUndeclaredIdentifiers, GLOBALS, ROOTS }

const filesIn = dir => {
  const found = []
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return found
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      found.push(...filesIn(path))
      continue
    }
    if (!EXTENSIONS.some(extension => entry.name.endsWith(extension))) continue
    // 测试文件和 e2e 用例由 test / test:ui 真的执行，不在这里重复扫。
    if (entry.name.endsWith('.test.js') || entry.name.endsWith('.test.mjs') || entry.name.endsWith('.spec.mjs')) continue
    found.push(path)
  }
  return found
}

export const filesToCheck = root => ROOTS.flatMap(entry => {
  const path = join(root, entry)
  try {
    return statSync(path).isDirectory() ? filesIn(path) : []
  } catch {
    return []
  }
})

const main = () => {
  const files = filesToCheck(ROOT)
  const findings = []
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    try {
      for (const finding of analyze({ source, file })) {
        findings.push({ ...finding, file: relative(ROOT, file) })
      }
    } catch (error) {
      findings.push({ file: relative(ROOT, file), line: 0, column: 0, name: `解析失败：${error?.message ?? error}` })
    }
  }
  if (findings.length === 0) {
    console.log(`undef: ok (${files.length} files)`)
    return
  }
  for (const finding of findings) {
    console.log(`${finding.file}:${finding.line}:${finding.column}: ${finding.name}`)
  }
  console.log(`\n${findings.length} 处用了没声明的名字。补上 import，或改回现有的名字。`)
  process.exitCode = 1
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) main()
