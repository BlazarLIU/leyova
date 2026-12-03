/**
 * test/copilot-and-datatable.test.tsx
 *
 * 组件级单元测试：
 *   1. DataTable（@tanstack/react-table）：渲染表头、数据行、分面筛选按钮、搜索框与分页栏；
 *   2. FilterBar：渲染搜索、下拉筛选与重置交互；
 *   3. GlobalFloatingCopilot：默认收起状态仅渲染右下角纯机器人图标（/brand/ai-mascot.png），
 *      绝不展示展开态标题栏或“已绑定本页上下文”等冗余提示。
 */

import React from 'react'
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import type { ColumnDef } from '@tanstack/react-table'
import { DataTable } from '../src/components/ui/DataTable'
import { FilterBar } from '../src/components/ui/FilterBar'
import { CopilotProvider } from '../src/contexts/CopilotContext'
import { AiOpsSessionProvider } from '../src/contexts/AiOpsSessionContext'
import { GlobalFloatingCopilot } from '../src/components/ai/GlobalFloatingCopilot'

interface SampleRow {
  id: number
  title: string
  platform: string
  gmv: number
}

const SAMPLE_COLUMNS: ColumnDef<SampleRow>[] = [
  { accessorKey: 'title', header: '商品名称' },
  { accessorKey: 'platform', header: '平台' },
  {
    accessorKey: 'gmv',
    header: 'GMV',
    meta: { align: 'right' },
    cell: ({ row }) => `¥${row.original.gmv.toLocaleString()}`,
  },
]

describe('Kiranism DataTable 与 FilterBar 组件', () => {
  test('DataTable 渲染搜索框、分面筛选、列切换、数据行与分页统计', () => {
    const html = renderToStaticMarkup(
      <DataTable
        data={[
          { id: 1, title: '四季薄款连衣裙', platform: '抖音电商', gmv: 128000 },
          { id: 2, title: '冰丝防晒开衫', platform: '快手电商', gmv: 96500 },
        ]}
        columns={SAMPLE_COLUMNS}
        searchPlaceholder="筛选商品名称..."
        facetedFilters={[
          { id: 'platform', title: '平台', getValue: (r) => r.platform },
        ]}
      />,
    )

    assert.match(html, /筛选商品名称\.\.\./)
    assert.match(html, /平台/)
    assert.match(html, /商品名称/)
    assert.match(html, /四季薄款连衣裙/)
    assert.match(html, /128,000/)
    assert.match(html, /第 1 \/ 1 页/)
    assert.match(html, /列/)
  })

  test('FilterBar 渲染搜索框、选择器与重置按钮', () => {
    const html = renderToStaticMarkup(
      <FilterBar
        searchValue="合规"
        onSearchChange={() => {}}
        selects={[
          {
            id: 'status',
            label: '状态',
            value: 'all',
            onChange: () => {},
            options: [
              { label: '全部', value: 'all' },
              { label: '待处理', value: 'pending' },
            ],
          },
        ]}
        hasActiveFilters
        onReset={() => {}}
      />,
    )

    assert.match(html, /合规/)
    assert.match(html, /状态/)
    assert.match(html, /重置/)
  })
})

describe('GlobalFloatingCopilot 全局 AI 浮窗契约', () => {
  test('默认收起态仅显示右下角纯机器人图标，无文字标签且不自动展开', () => {
    const store = new Map<string, string>()
    if (typeof (globalThis as any).localStorage === 'undefined') {
      ;(globalThis as any).localStorage = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, String(v))
        },
        removeItem: (k: string) => {
          store.delete(k)
        },
        clear: () => store.clear(),
      }
    }

    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/compliance/rules']}>
        <AiOpsSessionProvider>
          <CopilotProvider>
            <GlobalFloatingCopilot />
          </CopilotProvider>
        </AiOpsSessionProvider>
      </MemoryRouter>,
    )

    assert.match(html, /\/brand\/ai-mascot\.png/)
    assert.match(html, /aria-label="打开 AI 助手"/)
    assert.match(html, /alt="Leyova AI 助手"/)
    assert.doesNotMatch(html, /已绑定本页上下文/)
    assert.doesNotMatch(html, /正在分析当前页面/)
    assert.doesNotMatch(html, /点击展开 AI 浮窗/)
  })

  test('进入 /ai-ops/chat 与离开后再渲染不触发 Hook 数量不一致', () => {
    const store = new Map<string, string>()
    if (typeof (globalThis as any).localStorage === 'undefined') {
      ;(globalThis as any).localStorage = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, String(v))
        },
        removeItem: (k: string) => {
          store.delete(k)
        },
        clear: () => store.clear(),
      }
    }

    const onChatHtml = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/ai-ops/chat']}>
        <AiOpsSessionProvider>
          <CopilotProvider>
            <GlobalFloatingCopilot />
          </CopilotProvider>
        </AiOpsSessionProvider>
      </MemoryRouter>,
    )
    assert.equal(onChatHtml, '')

    const backToOpsHtml = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/ops/inventory']}>
        <AiOpsSessionProvider>
          <CopilotProvider>
            <GlobalFloatingCopilot />
          </CopilotProvider>
        </AiOpsSessionProvider>
      </MemoryRouter>,
    )
    assert.match(backToOpsHtml, /\/brand\/ai-mascot\.png/)
  })
})
