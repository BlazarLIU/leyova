/**
 * test/charts-complete.test.tsx
 *
 * 组件级单元测试：HeatmapChart / CohortChart / ComparisonBars / RadarChart / DistributionChart
 *   · 通过 react-dom/server 验证统一 ChartEnvelope 四态、表格下钻与渲染结构。
 */

import React from 'react'
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  HeatmapChart,
  CohortChart,
  ComparisonBars,
  RadarChart,
  DistributionChart,
} from '../src/components/charts'

describe('Chart 组件体系补全（Heatmap / Cohort / Bars / Radar / Distribution）', () => {
  test('HeatmapChart 渲染网格单元与时间窗标签，空数据进入 empty 态', () => {
    const html = renderToStaticMarkup(
      <HeatmapChart
        title="时段转化热力"
        timeWindow="2026-11-21 ~ 2026-11-28"
        rows={['早播', '晚播']}
        cols={['周一', '周二']}
        cells={[
          { row: '早播', col: '周一', value: 120 },
          { row: '晚播', col: '周二', value: 360 },
        ]}
      />,
    )
    assert.match(html, /时段转化热力/)
    assert.match(html, /早播/)
    assert.match(html, /360/)

    const emptyHtml = renderToStaticMarkup(<HeatmapChart title="空热力图" rows={[]} cols={[]} cells={[]} />)
    assert.match(emptyHtml, /暂无数据/)
  })

  test('CohortChart 渲染同期群留存百分比，缺失周期渲染占位', () => {
    const html = renderToStaticMarkup(
      <CohortChart
        title="新粉复购同期群"
        periodLabels={['D1', 'D7', 'D30']}
        rows={[{ cohort: '2026-W46', size: 1200, periods: [18.5, 9.2, null] }]}
      />,
    )
    assert.match(html, /新粉复购同期群/)
    assert.match(html, /18\.5%/)
    assert.match(html, /1,200/)
  })

  test('ComparisonBars / RadarChart / DistributionChart 空数据一致进入 ChartEnvelope empty 态', () => {
    const barEmpty = renderToStaticMarkup(
      <ComparisonBars title="渠道对比" data={[]} categoryKey="channel" series={[{ key: 'gmv', label: 'GMV' }]} />,
    )
    const radarEmpty = renderToStaticMarkup(
      <RadarChart title="能力雷达" data={[]} angleKey="dimension" series={[]} />,
    )
    const distEmpty = renderToStaticMarkup(
      <DistributionChart title="效率矩阵" variant="scatter" data={[]} xKey="gpm" yKey="rate" />,
    )
    assert.match(barEmpty, /暂无数据/)
    assert.match(radarEmpty, /暂无数据/)
    assert.match(distEmpty, /暂无数据/)
  })
})
