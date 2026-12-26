/**
 * 上海时区日历日工具 — 与后端 ops-jobs.shanghaiDate 口径对齐。
 * 背景：toISOString() 取的是 UTC 日历日，北京 0-8 点会错日；
 * 本地 getMonth/getDate 依赖浏览器时区（海外/VPN 场景不可控）。
 * 统一用 Intl 显式锚定 Asia/Shanghai。
 */
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' })

/** 当前（或偏移 N 天）的上海日历日，格式 YYYY-MM-DD */
export function shanghaiToday(offsetDays = 0): string {
  return fmt.format(new Date(Date.now() + offsetDays * 86_400_000))
}

/** 任意时间点按 Asia/Shanghai 取日历日 */
export function shanghaiDateOf(d: Date): string {
  return fmt.format(d)
}
