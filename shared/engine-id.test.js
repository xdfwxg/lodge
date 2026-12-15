import assert from 'node:assert/strict'
import test from 'node:test'
import { engineIdOf, engineLabelOf, engineMatches, findEngine } from './engine-id.js'

const gemini = { id: 'gemini', engine: 'gemini', name: 'Gemini CLI', aliases: ['gemini-cli'] }
const copilot = { id: 'copilot', engine: 'copilot', name: 'GitHub Copilot CLI', aliases: ['github-copilot-cli'] }
const dsh = { id: 'dsh', engine: 'dsh', name: 'DeepSeek Harness', aliases: ['deepseek-harness', 'deepseek-cli'] }
const claude = { id: 'claude', engine: 'claude', name: 'Claude Code', aliases: ['claude-cli'] }

test('an engine matches its id, aliases and display name', () => {
  assert.equal(engineMatches(gemini, 'gemini'), true)
  assert.equal(engineMatches(gemini, 'gemini-cli'), true)
  assert.equal(engineMatches(gemini, 'Gemini CLI'), true)
  assert.equal(engineMatches(copilot, 'github-copilot-cli'), true)
  assert.equal(engineMatches(copilot, 'GitHub Copilot CLI'), true)
  assert.equal(engineMatches(dsh, 'deepseek-harness'), true)
  assert.equal(engineMatches(dsh, 'deepseek-cli'), true)
  assert.equal(engineMatches(gemini, 'opencode'), false)
  assert.equal(engineMatches(gemini, ''), false)
})

test('a suffix form such as <id>-cli still matches without a profile alias', () => {
  const bare = { id: 'claude', engine: 'claude', name: 'Claude' }
  assert.equal(engineMatches(bare, 'claude-cli'), true)
  assert.equal(engineMatches(bare, 'claude-anything'), true)
  assert.equal(engineMatches(bare, 'claudette'), false)
})

test('findEngine resolves the canonical id for product binding', () => {
  assert.equal(engineIdOf([claude, gemini, copilot], 'gemini-cli'), 'gemini')
  assert.equal(engineIdOf([claude, gemini, copilot], 'github-copilot-cli'), 'copilot')
  assert.equal(findEngine([claude], 'unknown')?.id, undefined)
  assert.equal(engineIdOf([claude], 'unknown'), 'unknown')
})

test('the display fallback is readable and does not invent a table', () => {
  assert.equal(engineLabelOf('claude'), 'Claude')
  assert.equal(engineLabelOf('deepseek-harness'), 'Deepseek Harness')
  assert.equal(engineLabelOf(''), '')
})
