import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { stepYearMonth, buildMonthGrid } from '../src/pages/anchors/LiveScheduleCalendarPage'

const WEB_SRC = path.resolve(import.meta.dirname, '../src')

describe('排班月历月份计算与全系统日期/样式回归守卫', () => {
  it('2026年12月（0-based month=11）向后翻月应进入 2027年1月，不可出现 13/14 月', () => {
    const dec2026 = { year: 2026, month: 11 }
    const jan2027 = stepYearMonth(dec2026.year, dec2026.month, 1)
    assert.deepEqual(jan2027, { year: 2027, month: 0 })

    const feb2027 = stepYearMonth(jan2027.year, jan2027.month, 1)
    assert.deepEqual(feb2027, { year: 2027, month: 1 })

    // 逆向跨年回退
    const backToDec = stepYearMonth(jan2027.year, jan2027.month, -1)
    assert.deepEqual(backToDec, { year: 2026, month: 11 })
  })

  it('buildMonthGrid(2026, 11) 应生成 2026-12 完整 31 天且不跨成 2027-01', () => {
    const cells = buildMonthGrid(2026, 11)
    assert.equal(cells.length, 42)
    const inMonthDates = cells.filter(c => c.inMonth).map(c => c.date)
    assert.equal(inMonthDates.length, 31)
    assert.equal(inMonthDates[0], '2026-12-01')
    assert.equal(inMonthDates[30], '2026-12-31')
    assert.ok(inMonthDates.every(d => d.startsWith('2026-12-')))
  })

  it('LiveScheduleCalendarPage 必须用 shMonth - 1 初始化 0-based 月份状态', () => {
    const src = fs.readFileSync(path.join(WEB_SRC, 'pages/anchors/LiveScheduleCalendarPage.tsx'), 'utf8')
    assert.match(src, /useState\(\s*shMonth\s*-\s*1\s*\)/)
    assert.doesNotMatch(src, /useState\(\s*shMonth\s*\)/)
  })

  it('LiveRegistrationPage 不再使用 UTC toISOString().split("T")[0]', () => {
    const src = fs.readFileSync(path.join(WEB_SRC, 'pages/live/LiveRegistrationPage.tsx'), 'utf8')
    assert.doesNotMatch(src, /toISOString\(\)\.split\('T'\)\[0\]/)
    assert.match(src, /shanghaiToday\(0\)/)
  })

  it('前端源码中不得存在 bg-[var(--hover-bg3)]0 样式拼写错误', () => {
    const walk = (dir: string): string[] => {
      const out: string[] = []
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name)
        if (ent.isDirectory()) out.push(...walk(full))
        else if (/\.(tsx?|css)$/.test(ent.name)) out.push(full)
      }
      return out
    }
    for (const file of walk(WEB_SRC)) {
      const content = fs.readFileSync(file, 'utf8')
      assert.doesNotMatch(content, /bg-\[var\(--[^\]]+\)\]0/, `发现样式拼写错误: ${file}`)
    }
  })
})
