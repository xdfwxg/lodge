import { createElement as h, Fragment, useState } from 'react'
import { useOverlay } from '../../overlay.js'
import { checkOutcomeOf } from './checks-view.js'
import { stepHeadingAt } from '../../../../shared/step-label.js'

const exampleTextOf = example => (
  typeof example === 'string'
    ? example
    : `${example?.input ?? ''} → ${example?.expect ?? ''}`
)

const stateTextOf = contract => {
  if (contract.outcome !== null && contract.outcome !== undefined) {
    return contract.outcome.pass === true ? '已通过' : '被退回'
  }
  if (contract.stageState === 'passed') return '已通过'
  if (contract.stageState === 'active') return '进行中'
  if (contract.stageState === 'pending') return '还没开始'
  return ''
}

const stepTextOf = ({ contract, stages }) => {
  const stage = contract.stage
  if (stage === null || stage === undefined) return ''
  const heading = stepHeadingAt(stages, stage.index, { title: stage.title })
  if (heading.startsWith('第')) return heading
  const title = heading === '' ? stage.title : heading
  return title === '' ? `第 ${stage.index + 1} 步` : `第 ${stage.index + 1} 步「${title}」`
}

const checkNodeOf = item => {
  if (item.check === null || item.check === undefined) {
    if (item.acceptanceKind === 'judgment') {
      return h(Fragment, null,
        h('span', { className: 'crew-contract-check-label' }, '由验收员判断'),
        item.acceptanceWhy === '' ? null : h('span', null, `：${item.acceptanceWhy}`))
    }
    return h('span', null, '还没检查')
  }
  const outcome = checkOutcomeOf(item.check)
  return h(Fragment, null,
    h('span', { className: 'crew-contract-check-label', 'data-tone': outcome.key }, outcome.label),
    outcome.note === undefined ? null : h('span', null, `（${outcome.note}）`),
    Number.isInteger(item.check.exit) && item.check.status === 'failed'
      ? h('span', null, `退出码 ${item.check.exit}`)
      : null,
    item.check.command === '' ? null : h('code', null, item.check.command))
}

const limitNodesOf = contract => {
  const groups = [
    ['边界', contract.contract?.boundaries],
    ['不做', contract.contract?.nonGoals],
    ['假设', contract.contract?.assumptions],
  ].filter(([, items]) => Array.isArray(items) && items.length > 0)
  if (groups.length === 0) return []
  return [h('section', { key: 'limits', className: 'crew-contract-section' },
    h('h3', null, '边界和假设'),
    ...groups.map(([label, items]) => h('p', { key: label, className: 'crew-contract-limit' },
      h('b', null, `${label}：`),
      items.join('；'))))]
}

// 只读的合同页：目标、这一步要交什么、每条要求的例子和检查状态、边界。
// 不提供决定，也不重复岛上的状态；内容来自服务端从 task.package / check.receipt 做的投影。
export function ContractPanel({ contract, stages = [] }) {
  if (contract === null || contract === undefined) return null
  const stage = contract.stage
  const requirements = Array.isArray(contract.requirements) ? contract.requirements : []
  return h(Fragment, null,
    stage === null || stage === undefined || stage.deliverable === ''
      ? null
      : h('section', { key: 'deliverable', className: 'crew-contract-section' },
        h('h3', null, '这一步要交'),
        h('p', { className: 'crew-contract-goal' }, stage.deliverable)),
    contract.goal === ''
      ? null
      : h('section', { key: 'goal', className: 'crew-contract-section' },
        h('h3', null, '目标'),
        h('p', { className: 'crew-contract-goal' }, contract.goal)),
    requirements.length === 0
      ? null
      : h('section', { key: 'requirements', className: 'crew-contract-section' },
        h('h3', null, '怎么算做到'),
        h('ul', { className: 'crew-contract-requirements' },
          requirements.map((item, index) => {
            const examples = Array.isArray(item.examples) ? item.examples : []
            return h('li', {
              key: item.id === '' ? `requirement-${index}` : item.id,
              className: 'crew-contract-requirement',
            },
            h('div', { className: 'crew-contract-requirement-head' },
              item.id === '' ? null : h('span', { className: 'crew-contract-requirement-id' }, item.id),
              h('span', { className: 'crew-contract-requirement-statement' }, item.statement)),
            typeof item.observable !== 'string' || item.observable === ''
              ? null
              : h('p', { className: 'crew-contract-observable' }, `看到：${item.observable}`),
            examples.length === 0
              ? null
              : h('ul', { className: 'crew-contract-examples' },
                examples.map((example, at) => h('li', {
                  key: `example-${at}`,
                  className: 'crew-contract-example',
                }, h('code', null, exampleTextOf(example))))),
            h('p', { className: 'crew-contract-check' }, checkNodeOf(item)))
          }))),
    ...limitNodesOf(contract))
}

export function ContractDialog({ contract, stages = [], onClose }) {
  const overlay = useOverlay({ label: '这一步要交什么', onClose, active: true })
  const contracts = Array.isArray(contract?.contracts) ? contract.contracts : []
  const [selectedIndex, setSelectedIndex] = useState(contract?.stageIndex ?? null)
  if (contract === null || contract === undefined) return null
  const selected = contracts.find(item => item.stageIndex === selectedIndex) ?? contract
  const step = stepTextOf({ contract: selected, stages })
  const state = stateTextOf(selected)
  const subtitle = [step, state].filter(text => text !== '').join(' · ')
  return h('div', {
    className: 'crew-overlay crew-overlay-center',
    onClick: onClose,
    ...overlay,
  },
  h('div', {
    className: 'crew-dialog crew-contract-view',
    onClick: event => event.stopPropagation(),
  },
  h('div', { className: 'crew-dialog-heading' },
    h('h2', null, '这一步要交什么'),
    subtitle === '' ? null : h('p', null, subtitle)),
  h('div', { className: 'crew-dialog-head' },
    h('button', {
      type: 'button',
      className: 'crew-dialog-close',
      'aria-label': '关闭',
      title: '关闭',
      onClick: onClose,
    }, '×')),
  h('div', { className: 'crew-dialog-body crew-contract-body' },
    contracts.length <= 1
      ? null
      : h('label', { className: 'crew-contract-picker-row' },
        h('span', null, '看哪一步'),
        h('select', {
          className: 'crew-member-menu crew-contract-picker',
          value: String(selectedIndex),
          onChange: event => setSelectedIndex(Number(event.target.value)),
        },
        contracts.map(item => h('option', {
          key: item.stageIndex,
          value: String(item.stageIndex),
        }, stepTextOf({ contract: item, stages }) || `第 ${item.stageIndex + 1} 步`)))),
    h(ContractPanel, { contract: selected, stages })),
  h('div', { className: 'crew-dialog-foot' },
    selected.shortHash === ''
      ? null
      : h('span', {
        className: 'crew-contract-meta',
        title: selected.taskContentHash ?? '',
      }, [
        `内容 ${selected.shortHash}`,
        selected.packageSchemaVersion === null || selected.packageSchemaVersion === undefined
          ? ''
          : ` · 格式 v${selected.packageSchemaVersion}`,
      ].join('')),
    h('button', {
      type: 'button',
      className: 'crew-accept crew-dialog-primary',
      onClick: onClose,
    }, '关闭'))))
}

// 入口只做一件事：打开只读合同页。没有 manifest 的老房间不显示按钮，也不假装有合同。
export function ContractButton({ contract, stages = [] }) {
  const [open, setOpen] = useState(false)
  if (contract === null || contract === undefined) return null
  return h(Fragment, null,
    h('button', {
      type: 'button',
      className: 'studio-actions-open',
      title: '看这一步要交什么',
      onClick: () => setOpen(true),
    }, '这一步'),
    open
      ? h(ContractDialog, {
        contract,
        stages,
        onClose: () => setOpen(false),
      })
      : null)
}
