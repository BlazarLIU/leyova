/**
 * test/wp-c-route-scope.test.tsx
 *
 * WP-C「范围收敛与导航一致性」验收测试：
 *   1. 管理区可见性：超管可见全部「系统与运维」入口；普通管理员仅见其模块授权范围；
 *   2. 经典路由只由 route-manifest 生成，不再保留退役域的独立路径；
 *   3. 深链白名单：仅保留显式声明的历史重定向（复盘两条 + App.tsx 平滑跳转）。
 */

import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { buildAiOpsNavigation } from '../src/data/ai-ops-navigation'

const APP_SRC = readFileSync(fileURLToPath(new URL('../src/App.tsx', import.meta.url)), 'utf8')
const CLASSIC_SRC = readFileSync(
  fileURLToPath(new URL('../src/routes/classic-routes.tsx', import.meta.url)),
  'utf8',
)
const MANIFEST_SRC = readFileSync(
  fileURLToPath(new URL('../src/data/route-manifest.ts', import.meta.url)),
  'utf8',
)

/** 历史深链白名单：迁移期保留的平滑重定向，除此之外不得新增退役路径。 */
const LEGACY_DEEP_LINK_WHITELIST = [
  '/overview',
  '/overview/cockpit/standalone',
  '/ai',
  '/ai/chat',
  '/ai/selection',
  '/ai/selection/history',
  '/ai/workbench',
  '/omnichannel/dashboard/standalone',
  '/bi/roi',
  '/anchors/training',
  '/ops/capabilities',
  '/anchors/live-schedule/standalone',
  '/anchors/schedule/standalone',
  '/anchors/schedule-recommend',
  '/anchors/schedule-recommend/standalone',
  '/ai-ops',
]

/** 已下线域：不得出现在导航清单中。 */
const RETIRED_PREFIXES = [
  '/video',
  '/director',
  '/content',
  '/publish',
  '/workflow',
  '/hrbp',
  '/bi',
  '/review',
  '/kol',
  '/cs',
  '/after-sales',
  '/fulfillment',
  '/member',
]

function navHrefs(nav: ReturnType<typeof buildAiOpsNavigation>): string[] {
  return nav.flatMap((section) => section.items.map((item) => item.href))
}

function systemSection(nav: ReturnType<typeof buildAiOpsNavigation>) {
  return nav.find((section) => section.title === '系统与运维')
}

describe('WP-C 管理区可见性', () => {
  test('超管可见完整「系统与运维」七个管理入口', () => {
    const nav = buildAiOpsNavigation({
      isFinanceUser: false,
      isHrbpUser: false,
      isSuperAdmin: true,
      modules: [],
    })
    const section = systemSection(nav)
    assert.ok(section, '超管必须看到系统与运维分组')
    const hrefs = section.items.map((item) => item.href).sort()
    assert.deepEqual(hrefs, [
      '/system/audit-logs',
      '/system/config',
      '/system/mcp-plugins',
      '/system/platforms',
      '/system/roles',
      '/system/rooms',
      '/system/users',
    ])
  })

  test('普通管理员无系统模块时不可见管理区及任何 /system/ 入口', () => {
    const nav = buildAiOpsNavigation({
      isFinanceUser: false,
      isHrbpUser: false,
      isSuperAdmin: false,
      modules: ['ai', 'session', 'anchor', 'review', 'data'],
    })
    assert.equal(systemSection(nav), undefined, '无系统模块时不得显示系统与运维分组')
    assert.ok(
      navHrefs(nav).every((href) => !href.startsWith('/system/')),
      '普通管理员导航中不得出现 /system/ 管理入口',
    )
  })

  test('仅授权直播间模块的运营总监只看到「直播间管理」', () => {
    const nav = buildAiOpsNavigation({
      isFinanceUser: false,
      isHrbpUser: false,
      isSuperAdmin: false,
      modules: ['session', 'anchor', 'system_rooms'],
    })
    const section = systemSection(nav)
    assert.ok(section)
    assert.deepEqual(
      section.items.map((item) => item.href),
      ['/system/rooms'],
    )
  })

  test('超管导航中的管理入口均非退役域路径', () => {
    const nav = buildAiOpsNavigation({
      isFinanceUser: false,
      isHrbpUser: false,
      isSuperAdmin: true,
      modules: [],
    })
    for (const href of navHrefs(nav)) {
      assert.ok(
        !RETIRED_PREFIXES.some((prefix) => href === prefix || href.startsWith(`${prefix}/`)),
        `导航入口 ${href} 命中已下线域`,
      )
    }
  })
})

describe('WP-C 经典路由与深链白名单', () => {
  test('经典路由完全由 route-manifest 生成，无硬编码路径', () => {
    assert.match(CLASSIC_SRC, /NAV_MANIFEST\.map/, '经典路由必须由 NAV_MANIFEST 驱动')
    assert.ok(!/path="/.test(CLASSIC_SRC), '经典路由不得硬编码 path=" 字面量')
  })

  test('导航清单不含任何退役域路径（白名单复盘深链除外）', () => {
    const manifestHrefs = [...MANIFEST_SRC.matchAll(/href:\s*'([^']+)'/g)].map((m) => m[1])
    assert.ok(manifestHrefs.length > 0)
    const whitelisted = new Set(['/review/anchors', '/review/closed-loop'])
    for (const href of manifestHrefs) {
      if (whitelisted.has(href)) continue
      assert.ok(
        !RETIRED_PREFIXES.some((prefix) => href === prefix || href.startsWith(`${prefix}/`)),
        `导航清单仍保留退役域路径：${href}`,
      )
    }
  })

  test('清单内历史重定向恰好两条且指向 AI 运营分支', () => {
    const redirects = [...MANIFEST_SRC.matchAll(/redirect:\s*'([^']+)'/g)].map((m) => m[1])
    assert.deepEqual(redirects.sort(), ['/ai-ops/people/performance', '/ai-ops/session/actions'])
  })

  test('App.tsx 平滑重定向全部落在深链白名单内', () => {
    const appRedirects = [...APP_SRC.matchAll(/<Route path="([^"]+)" element=\{<Navigate/g)].map(
      (m) => m[1],
    )
    assert.ok(appRedirects.length > 0, 'App.tsx 应保留历史深链重定向')
    for (const path of appRedirects) {
      assert.ok(LEGACY_DEEP_LINK_WHITELIST.includes(path), `未登记的历史深链：${path}`)
    }
  })
})