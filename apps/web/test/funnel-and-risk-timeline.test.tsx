/**
 * test/funnel-and-risk-timeline.test.tsx
 *
 * 组件级单元测试：FunnelChart / RiskTimeline
 *   · 统一通过 react-dom/server 静态渲染，验证输出文案、比例、状态与排序；
 *   · 不依赖 jsdom，与仓库现有 node --test 约定保持一致。
 */

import React from 'react'
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { FunnelChart } from '../src/components/charts/FunnelChart'
import { RiskTimeline } from '../src/components/charts/RiskTimeline'

const DAY = 24 * 60 * 60 * 1000
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString()

describe('FunnelChart：场次转化漏斗', () => {
  test('按层级渲染曝光/观看/成交，并展示转化率与流失量', () => {
    const html = renderToStaticMarkup(
      <FunnelChart
        levels={[
          { name: '直播间曝光', count: 10000 },
          { name: '直播间观看', count: 4000, conversionRate: 40, dropOff: 6000 },
          { name: '成交下单', count: 200, conversionRate: 5, dropOff: 3800 },
        ]}
      />,
    )
    assert.match(html, /直播间曝光/)
    assert.match(html, /直播间观看/)
    assert.match(html, /成交下单/)
    assert.match(html, /1\.00w/, '万级数字应压缩展示')
    assert.match(html, /40%/)
    assert.match(html, /5%/)
    assert.match(html, /流失/)
    assert.match(html, /入口/, '首层标注入口而不是转化率')
  })

  test('条宽按首层占比缩放，零值层保留最小可见宽度', () => {
    const html = renderToStaticMarkup(
      <FunnelChart
        levels={[
          { name: '曝光', count: 100 },
          { name: '观看', count: 50, conversionRate: 50, dropOff: 50 },
          { name: '成交', count: 0, conversionRate: 0, dropOff: 50 },
        ]}
      />,
    )
    assert.match(html, /width:100%/, '首层应为满宽')
    assert.match(html, /width:50%/, '第二层按 50/100 缩放')
    assert.match(html, /width:4%/, '零值层保留最小宽度，不渲染成 0')
  })

  test('全零数据进入 gate_blocked，不渲染漏斗条', () => {
    const html = renderToStaticMarkup(
      <FunnelChart levels={[{ name: '直播间曝光', count: 0 }, { name: '成交下单', count: 0 }]} />,
    )
    assert.match(html, /数据门禁未通过/)
    assert.match(html, /缺少曝光\/观看\/点击链路数据/)
    assert.doesNotMatch(html, /入口/, '门禁态不应渲染漏斗主体')
  })

  test('显式 gateBlocked 时优先展示自定义门禁原因', () => {
    const html = renderToStaticMarkup(
      <FunnelChart
        levels={[{ name: '曝光', count: 100 }]}
        gateBlocked
        gateMessage="复盘判定数据不足：缺少渠道曝光"
      />,
    )
    assert.match(html, /数据门禁未通过/)
    assert.match(html, /缺少渠道曝光/)
    assert.doesNotMatch(html, /width:100%/)
  })

  test('标题、时间窗与口径标签透传给 ChartEnvelope', () => {
    const html = renderToStaticMarkup(
      <FunnelChart
        levels={[{ name: '曝光', count: 10 }]}
        title="专场漏斗"
        timeWindow="2026-11-27 · 晚场"
        caliber={[{ label: '口径', value: '仅已完成场次' }]}
      />,
    )
    assert.match(html, /专场漏斗/)
    assert.match(html, /时间窗：2026-11-27 · 晚场/)
    assert.match(html, /口径：仅已完成场次/)
  })
})

describe('RiskTimeline：合规风险时间轴', () => {
  test('按生效日期升序排列，与输入顺序无关', () => {
    const html = renderToStaticMarkup(
      <RiskTimeline
        items={[
          { id: 2, date: '2026-12-10', title: '较晚规则', severity: 'medium' },
          { id: 1, date: '2026-11-20', title: '较早规则', severity: 'high' },
        ]}
      />,
    )
    assert.ok(html.indexOf('较早规则') < html.indexOf('较晚规则'), '时间轴必须按生效日期升序')
  })

  test('未标注生效日的节点排在末尾并显式提示', () => {
    const html = renderToStaticMarkup(
      <RiskTimeline
        items={[
          { id: 1, date: null, title: '无日期规则', severity: 'low' },
          { id: 2, date: '2026-11-20', title: '有日期规则', severity: 'high' },
        ]}
      />,
    )
    assert.ok(html.indexOf('有日期规则') < html.indexOf('无日期规则'))
    assert.match(html, /未标注生效日/)
  })

  test('呈现风险等级、平台与变更类型文案', () => {
    const html = renderToStaticMarkup(
      <RiskTimeline
        items={[
          { id: 1, date: '2026-11-20', title: '违规话术新规', severity: 'critical', platform: '抖音', changeType: 'new' },
          { id: 2, date: '2026-11-21', title: '结算口径修订', severity: 'high', platform: '快手', changeType: 'revised' },
          { id: 3, date: '2026-11-22', title: '旧规则废止', severity: 'medium', platform: '视频号', changeType: 'repealed' },
          { id: 4, date: '2026-11-23', title: '低危提示', severity: 'low', platform: '抖音' },
        ]}
      />,
    )
    assert.match(html, /极高危/)
    assert.match(html, /高危/)
    assert.match(html, /中危/)
    assert.match(html, /低危/)
    assert.match(html, /抖音/)
    assert.match(html, /全新发布/)
    assert.match(html, /规则修订/)
    assert.match(html, /废止/)
  })

  test('7 天内生效与未读状态分别打标并汇总数量', () => {
    const soon = iso(3)
    const past = iso(-10)
    const html = renderToStaticMarkup(
      <RiskTimeline
        items={[
          { id: 1, date: soon, title: '即将生效规则', severity: 'high', isRead: false },
          { id: 2, date: past, title: '已生效规则', severity: 'low', isRead: true },
        ]}
      />,
    )
    assert.match(html, /7 天内生效/, '未来 7 天内节点必须高亮')
    assert.match(html, /1 条 7 天内生效/, '口径区汇总即将生效数量')
    assert.match(html, /未读/)
    const unreadBadges = (html.match(/未读/g) || []).length
    assert.equal(unreadBadges, 1, '仅未读节点显示未读徽标')
  })

  test('空数据进入 empty 态并展示空态文案', () => {
    const html = renderToStaticMarkup(<RiskTimeline items={[]} />)
    assert.match(html, /暂无数据/)
    assert.match(html, /暂无规则生效节点/)
  })

  test('传入 onSelect 时节点可点击；未传入时禁用且不可交互', () => {
    const clickable = renderToStaticMarkup(
      <RiskTimeline
        items={[{ id: 1, date: '2026-11-20', title: '规则 A', severity: 'high' }]}
        onSelect={() => undefined}
      />,
    )
    const readonly = renderToStaticMarkup(
      <RiskTimeline items={[{ id: 1, date: '2026-11-20', title: '规则 A', severity: 'high' }]} />,
    )
    assert.doesNotMatch(clickable, /disabled/)
    assert.match(readonly, /disabled/)
  })
})
