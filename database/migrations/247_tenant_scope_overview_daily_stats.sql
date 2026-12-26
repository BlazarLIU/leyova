-- 247: overview_daily_stats 租户化（P1）
--
-- 问题：该表无 tenant_id 维度，聚合 cron 把全部租户的 live_sessions 混算成一行，
--       且唯一约束为 (date)。多租户部署下每个租户在首页看到的 GMV/订单都是
--       全租户混合数字，违反「经营数字必须真实」红线。
--
-- 方案：
--   1. 主表加 tenant_id，唯一约束 (date) → (tenant_id, date)；
--   2. 读/写 RLS 策略升级为租户隔离（沿用 dim_shop 标准模式：
--      super_admin 可跨租户，其余用户 tenant_id = rls_tenant_id()）；
--   3. 归档表（若已存在）同步加列并升级唯一约束；
--   4. 存量数据归属租户 1（当前单租户部署）。
--   代码侧：aggregate-stats.ts 按租户分组聚合，archive-old-data.ts 同步升级。

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '120s';

-- 1) 主表加租户维度（存量行默认归属租户 1）
ALTER TABLE public.overview_daily_stats
  ADD COLUMN IF NOT EXISTS tenant_id integer NOT NULL DEFAULT 1;

ALTER TABLE public.overview_daily_stats
  DROP CONSTRAINT IF EXISTS overview_daily_stats_date_key;
ALTER TABLE public.overview_daily_stats
  DROP CONSTRAINT IF EXISTS overview_daily_stats_tenant_date_key;
ALTER TABLE public.overview_daily_stats
  ADD CONSTRAINT overview_daily_stats_tenant_date_key UNIQUE (tenant_id, date);

-- 2) RLS 策略升级为租户隔离
DROP POLICY IF EXISTS p_overview_daily_stats_select ON public.overview_daily_stats;
CREATE POLICY p_overview_daily_stats_select ON public.overview_daily_stats
  FOR SELECT
  USING (
    rls_user_id() IS NOT NULL
    AND (
      (rls_role() = 'super_admin' AND rls_is_agency_staff())
      OR (tenant_id = rls_tenant_id())
    )
  );

DROP POLICY IF EXISTS p_overview_daily_stats_write ON public.overview_daily_stats;
CREATE POLICY p_overview_daily_stats_write ON public.overview_daily_stats
  USING (rls_is_ops_writer())
  WITH CHECK (
    rls_is_ops_writer()
    AND (
      (rls_role() = 'super_admin' AND rls_is_agency_staff())
      OR (tenant_id = rls_tenant_id())
    )
  );

-- 3) 归档表（若已由 cron 创建）同步升级
DO $$
BEGIN
  IF to_regclass('public.overview_daily_stats_archive') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.overview_daily_stats_archive
               ADD COLUMN IF NOT EXISTS tenant_id integer NOT NULL DEFAULT 1';
    IF EXISTS (
      SELECT 1 FROM pg_constraint
       WHERE conrelid = 'public.overview_daily_stats_archive'::regclass
         AND conname = 'overview_daily_stats_archive_date_key'
    ) THEN
      EXECUTE 'ALTER TABLE public.overview_daily_stats_archive
                 DROP CONSTRAINT overview_daily_stats_archive_date_key';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
       WHERE conrelid = 'public.overview_daily_stats_archive'::regclass
         AND conname = 'overview_daily_stats_archive_tenant_date_key'
    ) THEN
      EXECUTE 'ALTER TABLE public.overview_daily_stats_archive
                 ADD CONSTRAINT overview_daily_stats_archive_tenant_date_key UNIQUE (tenant_id, date)';
    END IF;
  END IF;
END $$;

DO $$ BEGIN RAISE NOTICE '247 完成：overview_daily_stats 租户化'; END $$;

COMMIT;
