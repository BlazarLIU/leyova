/**
 * DoomLoopGuard 单元测试（方案 3 P0-3）— 纯逻辑，无需数据库
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DoomLoopGuard, argsFingerprint, normalizeErrorKind } from '../../src/ai/run/doom-loop.js'

test('doom-loop: 同参同工具连续第 3 次触发 skip_repeat（REPEATED_ACTION）', () => {
  const guard = new DoomLoopGuard()
  assert.equal(guard.check('query_metric', { metric: 'gmv' }).action, 'allow')
  guard.record('query_metric', { metric: 'gmv' }, true)
  assert.equal(guard.check('query_metric', { metric: 'gmv' }).action, 'allow')
  guard.record('query_metric', { metric: 'gmv' }, true)

  const verdict = guard.check('query_metric', { metric: 'gmv' })
  assert.equal(verdict.action, 'skip_repeat')
  assert.equal(verdict.signal, 'REPEATED_ACTION')
  assert.match(verdict.reason || '', /连续第 3 次/)
})

test('doom-loop: 中间穿插不同参数后重复计数重置，不触发 skip', () => {
  const guard = new DoomLoopGuard()
  for (let i = 0; i < 2; i++) {
    assert.equal(guard.check('query_metric', { metric: 'gmv' }).action, 'allow')
    guard.record('query_metric', { metric: 'gmv' }, true)
  }
  assert.equal(guard.check('query_metric', { metric: 'roi' }).action, 'allow')
  guard.record('query_metric', { metric: 'roi' }, true)
  assert.equal(guard.check('query_metric', { metric: 'gmv' }).action, 'allow')
})

test('doom-loop: 同构错误连续 3 次熔断，后续 check 短路（REPEATED_FAILURE）', () => {
  const guard = new DoomLoopGuard()
  guard.record('query_metric', { metric: 'gmv' }, false, 'scope denied for shop 1')
  guard.record('query_metric', { metric: 'gmv' }, false, 'scope denied for shop 2')
  assert.equal(guard.isBroken(), false)
  guard.record('compare_periods', {}, false, 'scope denied for shop 3')

  assert.equal(guard.isBroken(), true)
  assert.deepEqual(guard.getSignals(), ['REPEATED_FAILURE'])
  const verdict = guard.check('query_metric', { metric: 'anything' })
  assert.equal(verdict.action, 'circuit_break')
  assert.equal(verdict.signal, 'REPEATED_FAILURE')
})

test('doom-loop: 成功会重置失败连击，不熔断', () => {
  const guard = new DoomLoopGuard()
  guard.record('t', {}, false, 'db timeout')
  guard.record('t', {}, false, 'db timeout again')
  guard.record('t', {}, true)
  guard.record('t', {}, false, 'db timeout 3')
  guard.record('t', {}, false, 'db timeout 4')
  assert.equal(guard.isBroken(), false)
})

test('doom-loop: 不同 errorKind 不累计连击', () => {
  const guard = new DoomLoopGuard()
  guard.record('t', {}, false, 'scope denied for shop 1')
  guard.record('t', {}, false, 'metric unknown: xyz')
  guard.record('t', {}, false, 'scope denied for shop 2')
  guard.record('t', {}, false, 'metric unknown: abc')
  assert.equal(guard.isBroken(), false)
})

test('doom-loop: repeatThreshold 可调（=2 时第 2 次即跳过）', () => {
  const guard = new DoomLoopGuard({ repeatThreshold: 2 })
  assert.equal(guard.check('t', { a: 1 }).action, 'allow')
  guard.record('t', { a: 1 }, true)
  assert.equal(guard.check('t', { a: 1 }).action, 'skip_repeat')
})

test('doom-loop: argsFingerprint 与键顺序无关', () => {
  assert.equal(
    argsFingerprint('tool', { a: 1, b: [2, { c: 3 }] }),
    argsFingerprint('tool', { b: [2, { c: 3 }], a: 1 })
  )
  assert.notEqual(
    argsFingerprint('tool_a', { a: 1 }),
    argsFingerprint('tool_b', { a: 1 })
  )
})

test('doom-loop: normalizeErrorKind 剥离数字、大小写与空白差异', () => {
  assert.equal(
    normalizeErrorKind('scope denied for shop 1'),
    normalizeErrorKind('Scope DENIED  for shop 22')
  )
  assert.notEqual(
    normalizeErrorKind('scope denied for shop 1'),
    normalizeErrorKind('metric unknown for shop 1')
  )
  assert.equal(normalizeErrorKind(''), 'unknown_error')
})
