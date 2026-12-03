/**
 * test/compliance-ingest-staging.test.ts
 *
 * 验收红线：自动抓取只能进暂存箱，正式规则库与变更流必须由人工确认产生。
 */

import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { getPool, withSystemRlsContext } from '../src/lib/db.js'
import { stageComplianceIngestItem } from '../src/modules/compliance/compliance-scanner.js'
import type { RulePage } from '../src/modules/compliance/collector/base.js'

const tenantId = 1
const externalId = `staging-test-${Date.now()}`
const pool = getPool()

function page(content: string): RulePage {
  return {
    platformCode: 'douyin',
    sourceUrl: 'https://example.com/rule/staging',
    externalId,
    title: '暂存链路测试规则',
    category: '直播话术',
    publishedAt: new Date(),
    effectiveAt: new Date(),
    contentText: content,
    contentHash: crypto.createHash('sha256').update(content).digest('hex'),
    fetchMethod: 'html_direct',
    fetchedAt: new Date(),
  }
}

describe('合规抓取：只进暂存箱', () => {
  after(async () => {
    await pool.query(`DELETE FROM public.compliance_ingest_item WHERE external_id = $1`, [externalId]).catch(() => undefined)
  })

  test('抓取结果写入 ingest_item，不产生正式规则/变更/风险评级', async () => {
    const staged = await withSystemRlsContext(tenantId, (client) =>
      stageComplianceIngestItem(client, tenantId, page('规则正文：禁止绝对化用语。'), 'new'),
    )
    assert.ok(staged.id > 0)

    const item = await pool.query<any>(
      `SELECT id, status, ai_risk_level, ai_categories, ai_summary, content_hash
         FROM public.compliance_ingest_item WHERE id = $1`,
      [staged.id],
    )
    assert.equal(item.rows[0].status, 'pending_review')
    assert.equal(item.rows[0].ai_risk_level, 'critical')
    assert.deepEqual(item.rows[0].ai_categories, ['直播话术'])
    assert.match(item.rows[0].ai_summary, /全新合规规则/)

    const snapshot = await pool.query(
      `SELECT 1 FROM public.compliance_rule_snapshot WHERE tenant_id = $1 AND external_id = $2`,
      [tenantId, externalId],
    )
    assert.equal(snapshot.rows.length, 0, '未经人工确认不得写正式库')

    const change = await pool.query(
      `SELECT 1 FROM public.compliance_rule_change WHERE external_id = $1`,
      [externalId],
    )
    assert.equal(change.rows.length, 0, '暂存阶段不得生成变更流')
  })

  test('同一规则修订再次抓取时更新暂存项而非新增，并重置为待审', async () => {
    const revised = await withSystemRlsContext(tenantId, (client) =>
      stageComplianceIngestItem(client, tenantId, page('规则正文：禁止绝对化用语，新增 48 小时赔付要求。'), 'revised'),
    )

    const rows = await pool.query<any>(
      `SELECT id, status, ai_summary, content_hash
         FROM public.compliance_ingest_item
        WHERE tenant_id = $1 AND platform_code = 'douyin' AND external_id = $2`,
      [tenantId, externalId],
    )
    assert.equal(rows.rows.length, 1, '同平台同 external_id 只保留一条暂存记录')
    assert.equal(Number(rows.rows[0].id), revised.id)
    assert.equal(rows.rows[0].status, 'pending_review')
    assert.match(rows.rows[0].ai_summary, /进行了修订/)
    assert.equal(
      rows.rows[0].content_hash,
      crypto.createHash('sha256').update('规则正文：禁止绝对化用语，新增 48 小时赔付要求。').digest('hex'),
    )
  })
})
