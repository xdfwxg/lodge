import assert from 'node:assert/strict'
import test from 'node:test'
import { firstResultOf } from './result-text.js'

test('the first sentence is the result when an explanation follows', () => {
  assert.deepEqual(
    firstResultOf('新建 hello.txt，内容为 hello。工作区不是 git 仓库，改用文件清单代替检查。'),
    { lead: '新建 hello.txt，内容为 hello。', rest: '工作区不是 git 仓库，改用文件清单代替检查。' },
  )
})

test('a short opener is not mistaken for the result', () => {
  assert.deepEqual(
    firstResultOf('好的。hello.txt 已经建好了，内容是 hello。'),
    { lead: '好的。hello.txt 已经建好了，内容是 hello。', rest: '' },
  )
})

test('a blank line is the first result boundary when sentences are not split', () => {
  assert.deepEqual(
    firstResultOf('hello\n\n后续说明'),
    { lead: 'hello', rest: '后续说明' },
  )
  assert.deepEqual(firstResultOf('只有一句话'), { lead: '只有一句话', rest: '' })
})
