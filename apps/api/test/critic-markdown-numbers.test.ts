import test from 'node:test'
import assert from 'node:assert/strict'
import { createEvidencePacket } from '../src/ai/contract/evidence.js'
import { verifyMarkdownNumbers } from '../src/ai/engine/critic.js'

test('专家 Markdown 中的业务数字必须能溯源，未溯源数字会被标记', () => {
  const packet = createEvidencePacket()
  packet.add({ kind: 'fact', metric: 'gmv', label: 'GMV', value: 143000 })

  const ok = verifyMarkdownNumbers('本场 GMV 为 ¥143,000，订单 1,080 单。', packet)
  // 1,080 未在证据中，因此整体不通过，但 143000 应匹配
  assert.equal(ok.passed, false)
  assert.ok(ok.matchedCount >= 1)
  assert.ok(ok.unmatched.includes('1080'))

  const clean = verifyMarkdownNumbers('本场 GMV 为 ¥143,000。', packet)
  assert.equal(clean.passed, true)
  assert.equal(clean.unmatched.length, 0)

  const noEvidence = verifyMarkdownNumbers('GMV ¥999,999', createEvidencePacket())
  assert.equal(noEvidence.passed, true)
  assert.equal(noEvidence.checkedCount, 0)
})
