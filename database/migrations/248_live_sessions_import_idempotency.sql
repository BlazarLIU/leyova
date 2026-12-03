-- 248: live_sessions 导入幂等唯一索引（P2-D8）
--
-- 问题：CSV/XLSX 重复导入同一份直播日报时，live_sessions 裸 INSERT 会产生
--       完全重复的场次行，报表 GMV/订单双倍虚增，违反「经营数字必须真实」红线。
--
-- 方案：
--   1. 先按 (room_id, date, start_time) 自联接去重，组内保留 MAX(id)；
--   2. 建唯一索引 uq_live_sessions_room_date_start 支撑导入幂等；
--   3. room_id 或 start_time 为 NULL 的行不参与唯一约束（与 PostgreSQL 唯一索引
--      对 NULL 的语义一致），允许同日多条未归属场次并存；
--   4. 代码侧：importer.ts 裸 INSERT 改 ON CONFLICT DO UPDATE（重新导入覆盖旧值）。

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '300s';

-- 1) 存量重复数据去重（仅处理 room_id 与 start_time 均非空的行，组内保留最大 id）
DELETE FROM public.live_sessions a
USING public.live_sessions b
WHERE a.id < b.id
  AND a.room_id = b.room_id
  AND a.date = b.date
  AND a.start_time = b.start_time
  AND a.room_id IS NOT NULL
  AND a.start_time IS NOT NULL;

-- 2) 导入幂等唯一索引
CREATE UNIQUE INDEX IF NOT EXISTS uq_live_sessions_room_date_start
  ON public.live_sessions (room_id, date, start_time);

DO $$ BEGIN RAISE NOTICE '248 完成：live_sessions 导入幂等唯一索引（room_id, date, start_time）'; END $$;

COMMIT;
