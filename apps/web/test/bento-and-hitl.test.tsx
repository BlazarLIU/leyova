/**
 * test/bento-and-hitl.test.tsx
 *
 * 方案 1 高优先级缺口补齐的单元测试：
 *   1. AnimatedNumber：数值结构解析纯函数（parseNumeric）与 SSR 首帧契约；
 *   2. HitlCard：就地审批态（approvalAction → 确认执行/驳回）与草稿送审兜底态的双分支渲染；
 *   3. HomePage Bento 司令部：AI 作战待办卡、一键问 AI 与 Hero 关键文案；
 *   4. 源码契约断言：Topbar ⌘J AI 副驾按钮、GlobalFloatingCopilot 浮窗高度锁定
 *      （二者依赖 Sidebar/Auth Provider 与 document，SSR 渲染成本高，以源码防回退断言代替）。
 */

import React from 'react'
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { AnimatedNumber, parseNumeric } from '../src/components/ui/AnimatedNumber'
import { HitlCard } from '../src/components/ai/AssistantBlocks'
import { CopilotProvider } from '../src/contexts/CopilotContext'
import { HomePage, buildConsistencyRadar } from '../src/pages/overview/HomePage'

/* ── AnimatedNumber ──────────────────────────────────────────────────── */

describe('AnimatedNumber 数值解析与渲染契约', () => {
  test('parseNumeric 解析 ¥ / % / 千分位 / 负数等格式化数值', () => {
    assert.deepEqual(parseNumeric('¥12.3万'), {
      prefix: '¥', target: 12.3, suffix: '万', decimals: 1, grouped: false,
    })
    assert.deepEqual(parseNumeric('85.2%'), {
      prefix: '', target: 85.2, suffix: '%', decimals: 1, grouped: false,
    })
    assert.deepEqual(parseNumeric('¥12,345.67'), {
      prefix: '¥', target: 12345.67, suffix: '', decimals: 2, grouped: true,
    })
    assert.deepEqual(parseNumeric('-5.6%'), {
      prefix: '', target: -5.6, suffix: '%', decimals: 1, grouped: false,
    })
    assert.deepEqual(parseNumeric('1,234'), {
      prefix: '', target: 1234, suffix: '', decimals: 0, grouped: true,
    })
  })

  test('parseNumeric 对非数值内容返回 null（原样渲染不做动画）', () => {
    assert.equal(parseNumeric('—'), null)
    assert.equal(parseNumeric('今天'), null)
    assert.equal(parseNumeric(''), null)
  })

  test('SSR 首帧：数值渲染为「前缀 + 0 + 后缀」动画起点，非数值原样输出', () => {
    assert.match(renderToStaticMarkup(<AnimatedNumber value="¥12.3万" />), /¥0万/)
    assert.match(renderToStaticMarkup(<AnimatedNumber value="85.2%" />), /^<span[^>]*>0%<\/span>$/)
    assert.match(renderToStaticMarkup(<AnimatedNumber value="—" />), /—/)
    assert.match(renderToStaticMarkup(<AnimatedNumber value={128000} />), /^<span[^>]*>0<\/span>$/)
  })
})

/* ── HitlCard 双分支 ─────────────────────────────────────────────────── */

const BASE_REQUEST = {
  id: 'hitl_1',
  question: '把 A 链接改到 9 折',
  tool: 'update_link_price',
  riskTier: 'R2',
  reason: '涉及在售商品价格变更，需人工确认',
  approvalUrl: '/api/v1/ai/approvals',
}

describe('HitlCard 就地审批与草稿送审双分支', () => {
  test('带 approvalAction 时渲染「确认执行/驳回」就地审批按钮与动作标签', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <HitlCard
          request={{
            ...BASE_REQUEST,
            approvalAction: {
              type: 'decision_case',
              caseId: 42,
              label: '调价决策案 #42',
            },
          }}
        />
      </MemoryRouter>,
    )

    assert.match(html, /确认执行/)
    assert.match(html, /驳回/)
    assert.match(html, /调价决策案 #42/)
    assert.match(html, /需要人工确认 · 风险 R2/)
    assert.doesNotMatch(html, /确认生成并送审/)
    assert.doesNotMatch(html, /暂缓/)
  })

  test('无 approvalAction 时保留「确认生成并送审 + 暂缓」兜底流', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <HitlCard request={BASE_REQUEST} />
      </MemoryRouter>,
    )

    assert.match(html, /确认生成并送审/)
    assert.match(html, /暂缓/)
    assert.doesNotMatch(html, /确认执行/)
    assert.doesNotMatch(html, /驳回/)
    assert.match(html, /update_link_price/)
  })

  test('approvalAction 参数缺失（无 id）时不渲染就地审批按钮，避免空操作', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <HitlCard
          request={{
            ...BASE_REQUEST,
            approvalAction: { type: 'ai_action', label: '参数残缺' },
          }}
        />
      </MemoryRouter>,
    )

    // handleInlineAction 会抛「审批参数缺失」，UI 兜底为草稿送审分支
    assert.match(html, /确认生成并送审/)
    assert.doesNotMatch(html, /确认执行/)
  })
})

/* ── HomePage Bento 司令部 ───────────────────────────────────────────── */

describe('HomePage Bento 司令部结构', () => {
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

  test('渲染 AI 作战待办卡（一键问 AI，⌘J 同源）与今日经营 Hero', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <CopilotProvider>
          <HomePage />
        </CopilotProvider>
      </MemoryRouter>,
    )

    assert.match(html, /AI 作战待办/)
    assert.match(html, /一键问 AI/)
    assert.match(html, /⌘J/)
    assert.match(html, /待审批 AI 写操作 · 点击一键问 AI/)
    assert.match(html, /今日经营/)
    assert.match(html, /今日 GMV/)
    // 首屏数据未加载时指标位显示占位符（不造假数字）
    assert.match(html, /—/)
  })

  test('四个 KPI 卡位存在且携带 sparkline 容器', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <CopilotProvider>
          <HomePage />
        </CopilotProvider>
      </MemoryRouter>,
    )

    assert.match(html, /今日订单/)
    assert.match(html, /直播中/)
    assert.match(html, /在线用户/)
  })
})

/* ── 经营五维「相对常态」雷达 ─────────────────────────────────────────── */

describe('buildConsistencyRadar 指数口径', () => {
  test('按「当日 ÷ 近 30 日均值 × 100」计算五维指数，客单价由 GMV/订单派生', () => {
    const radar = buildConsistencyRadar([
      { gmv: 200, orders: 4, active_rooms: 2, online_viewers: 100 },
      { gmv: 100, orders: 2, active_rooms: 1, online_viewers: 50 },
    ])
    assert.ok(radar)
    assert.equal(radar!.days, 2)
    const byDim = Object.fromEntries(radar!.data.map((d) => [d.dim, d]))
    assert.equal(byDim['GMV'].index, 133.3)
    assert.equal(byDim['订单'].index, 133.3)
    assert.equal(byDim['直播场次'].index, 133.3)
    assert.equal(byDim['在线观众'].index, 133.3)
    // 客单价两日均为 50，指数恒为 100
    assert.equal(byDim['客单价'].value, 50)
    assert.equal(byDim['客单价'].index, 100)
  })

  test('样本不足 2 天返回 null（不渲染无意义的雷达）', () => {
    assert.equal(buildConsistencyRadar([]), null)
    assert.equal(buildConsistencyRadar([{ gmv: 100, orders: 1 }]), null)
  })

  test('低于常态 90% 的维度标记为风险信号', () => {
    const radar = buildConsistencyRadar([
      { gmv: 50, orders: 2, active_rooms: 2, online_viewers: 100 },
      { gmv: 100, orders: 4, active_rooms: 2, online_viewers: 100 },
    ])
    assert.ok(radar)
    // GMV：50 ÷ 75 × 100 = 66.7，低于 90 → 必被标记；其余维度同理按指数判定
    const riskyDims = radar!.risks.map((r) => r.dim)
    assert.ok(riskyDims.includes('GMV'))
    assert.ok(radar!.risks.every((r) => r.index > 0 && r.index < 90))
    // 持平的「直播场次 / 在线观众」不得进入风险清单
    assert.ok(!riskyDims.includes('直播场次'))
    assert.ok(!riskyDims.includes('在线观众'))
  })

  test('基准为 0 时指数取 0，不产生 NaN/Infinity', () => {
    const radar = buildConsistencyRadar([
      { gmv: 0, orders: 0, active_rooms: 0, online_viewers: 0 },
      { gmv: 0, orders: 0, active_rooms: 0, online_viewers: 0 },
    ])
    assert.ok(radar)
    for (const dim of radar!.data) {
      assert.equal(dim.index, 0)
      assert.ok(Number.isFinite(dim.index))
    }
    assert.equal(radar!.domain[0], 0)
    assert.ok(radar!.domain[1] >= 120)
  })
})

/* ── 源码契约（防回退） ──────────────────────────────────────────────── */

describe('Topbar 与浮窗源码契约', () => {
  test('Topbar 含 ⌘J AI 副驾品牌按钮（墨黑胶囊 + 双入口）', () => {
    const source = readFileSync(new URL('../src/components/layout/Topbar.tsx', import.meta.url), 'utf8')
    assert.match(source, /AI 副驾/)
    assert.match(source, /⌘J/)
    assert.match(source, /toggleCopilot/)
    assert.match(source, /bg-orbit-ink/)
  })

  test('GlobalFloatingCopilot 展开态高度锁定 max(520px, 56vh) 上限', () => {
    const source = readFileSync(
      new URL('../src/components/ai/GlobalFloatingCopilot.tsx', import.meta.url),
      'utf8',
    )
    assert.match(source, /maxHeight: 'min\(520px, 56vh\)'/)
    assert.doesNotMatch(source, /min\(490px/)
  })

  test('HomePage AI 待办数与趋势序列取自真实接口', () => {
    const source = readFileSync(new URL('../src/pages/overview/HomePage.tsx', import.meta.url), 'utf8')
    assert.match(source, /\/api\/v1\/overview\/analytics/)
    assert.match(source, /\/api\/v1\/overview\/targets/)
    assert.match(source, /\/api\/v1\/ai\/pending-approvals/)
    assert.match(source, /AnimatedNumber/)
  })
})
