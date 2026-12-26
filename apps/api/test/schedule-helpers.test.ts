import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { calcDurationMinutes, parseTimeToMinutes, timeRangesOverlap } from '../src/routes/schedule-sessions.js'

const ROUTES_DIR = path.resolve(import.meta.dirname, '../src/routes')

describe('排班时段时长与跨零点冲突检测', () => {
  it('parseTimeToMinutes 正确解析合法时刻并拒绝越界格式', () => {
    assert.equal(parseTimeToMinutes('00:00'), 0)
    assert.equal(parseTimeToMinutes('19:30:00'), 19 * 60 + 30)
    assert.equal(parseTimeToMinutes('25:00'), null)
    assert.equal(parseTimeToMinutes('invalid'), null)
  })

  it('calcDurationMinutes 支持常规与跨零点场次时长计算', () => {
    assert.equal(calcDurationMinutes('07:00:00', '10:30:00'), 210)
    assert.equal(calcDurationMinutes('11:30:00', '14:30:00'), 180)
    assert.equal(calcDurationMinutes('19:00:00', '23:30:00'), 270)
    assert.equal(calcDurationMinutes('23:30:00', '02:00:00'), 150)
  })

  it('timeRangesOverlap 正确处理相接不重叠与跨零点重叠', () => {
    // 首尾相接不冲突
    assert.equal(timeRangesOverlap('19:00:00', '23:30:00', '23:30:00', '02:00:00'), false)
    // 跨零点重叠
    assert.equal(timeRangesOverlap('23:30:00', '02:00:00', '23:00:00', '01:00:00'), true)
    assert.equal(timeRangesOverlap('23:30:00', '02:00:00', '23:45:00', '00:30:00'), true)
    // 互不重叠
    assert.equal(timeRangesOverlap('07:00:00', '10:30:00', '11:30:00', '14:30:00'), false)
  })

  it('schedule 与 schedule-sessions 按 platform_code 过滤而非中文 platform 列', () => {
    const schedSrc = fs.readFileSync(path.join(ROUTES_DIR, 'schedule.ts'), 'utf8')
    const sessSrc = fs.readFileSync(path.join(ROUTES_DIR, 'schedule-sessions.ts'), 'utf8')
    assert.doesNotMatch(schedSrc, /AND\s+(?:a\.)?platform\s*=\s*ANY/)
    assert.doesNotMatch(sessSrc, /AND\s+(?:a\.)?platform\s*=\s*ANY/)
  })

  it('schedule-sessions 与 schedule 的 SCHEDULE_WRITE_ROLES 均排除只读的 controller', () => {
    const schedSrc = fs.readFileSync(path.join(ROUTES_DIR, 'schedule.ts'), 'utf8')
    const sessSrc = fs.readFileSync(path.join(ROUTES_DIR, 'schedule-sessions.ts'), 'utf8')
    const m1 = schedSrc.match(/SCHEDULE_WRITE_ROLES\s*=\s*\[([\s\S]*?)\]/)
    const m2 = sessSrc.match(/SCHEDULE_WRITE_ROLES\s*=\s*\[([\s\S]*?)\]/)
    assert.ok(m1 && m2)
    assert.doesNotMatch(m1[1], /'controller'/)
    assert.doesNotMatch(m2[1], /'controller'/)
  })
})
