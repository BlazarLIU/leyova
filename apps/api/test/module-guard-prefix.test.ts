import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveRequiredModules } from '../src/lib/module-guard.js'

test('模块前缀按路径边界匹配，不再把 ai-ops 当成 ai', () => {
  assert.deepEqual(resolveRequiredModules('/api/v1/ai-ops/review/9001'), ['review'])
  assert.deepEqual(resolveRequiredModules('/api/v1/ai-ops/inbox'), ['review'])
  assert.deepEqual(resolveRequiredModules('/api/v1/ai-ops/compliance-reminders'), ['compliance'])
  assert.deepEqual(resolveRequiredModules('/api/v1/ai-ops/today-battle'), ['ai'])
  assert.deepEqual(resolveRequiredModules('/api/v1/ai/chat'), ['ai_chat'])
  assert.deepEqual(resolveRequiredModules('/api/v1/biz-targets'), ['ops'])
  assert.deepEqual(resolveRequiredModules('/api/v1/ai'), ['ai'])
})
