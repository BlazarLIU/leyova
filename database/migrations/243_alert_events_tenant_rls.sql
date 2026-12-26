-- 243: 告警域租户隔离（B8）
--
-- 问题：alert_events / alert_rules 均无 tenant_id，RLS 只校验登录身份，
--       租户 A 的运营可以看到并确认租户 B 的告警；Hands 场中异动归因
--       无租户条件，会把全库告警推给任意租户的 Webhook。
--
-- 方案：
--   1. alert_events 增加 tenant_id：优先按 session_id → live_rooms → dim_shop 回填，
--      无法归属的历史行按当前单租户部署默认 1；置 NOT NULL + DEFAULT 1；
--   2. alert_rules 增加 tenant_id（既有全局规则归属租户 1），创建/评估按租户读写；
--   3. 新增 pushed_at 推送水位，防止定时 Hands 轮询重复推送；
--   4. 重建两张表的 RLS 策略：统一加 (tenant_id = rls_tenant_id() OR super_admin)；
--   5. 补租户维度的查询索引。
--
-- 注意：与 209 一致，本表不 FORCE RLS——系统级 cron（detect-anomalies 等）
--       以表属主连接运行，租户过滤由任务 SQL 显式完成。

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '120s';

-- ────────────────────────────────────────────────────────────
-- 1. alert_events.tenant_id
-- ────────────────────────────────────────────────────────────
ALTER TABLE public.alert_events
  ADD COLUMN IF NOT EXISTS tenant_id bigint;

-- 有场次归属的按场次所属租户回填
UPDATE public.alert_events ae
   SET tenant_id = COALESCE(ds.tenant_id, 1)
  FROM public.live_sessions ls
  LEFT JOIN public.live_rooms lr ON lr.id = ls.room_id
  LEFT JOIN public.dim_shop ds ON ds.id = lr.shop_id
 WHERE ae.session_id = ls.id
   AND ae.tenant_id IS NULL;

-- 其余历史行（无场次的全局风险/旧数据）按当前单租户部署默认租户 1
UPDATE public.alert_events SET tenant_id = 1 WHERE tenant_id IS NULL;

ALTER TABLE public.alert_events
  ALTER COLUMN tenant_id SET NOT NULL,
  ALTER COLUMN tenant_id SET DEFAULT 1;

-- ────────────────────────────────────────────────────────────
-- 2. alert_rules.tenant_id
-- ────────────────────────────────────────────────────────────
ALTER TABLE public.alert_rules
  ADD COLUMN IF NOT EXISTS tenant_id bigint NOT NULL DEFAULT 1;

-- ────────────────────────────────────────────────────────────
-- 3. 索引
-- ────────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_alert_events_tenant_time
  ON public.alert_events (tenant_id, event_time DESC);

CREATE INDEX IF NOT EXISTS idx_alert_events_tenant_title
  ON public.alert_events (tenant_id, title, event_time DESC);

CREATE INDEX IF NOT EXISTS idx_alert_rules_tenant
  ON public.alert_rules (tenant_id);

-- ────────────────────────────────────────────────────────────
-- 3b. 推送水位（M5）：告警成功推送到 Webhook 后记录时间，
--     Hands 10 分钟轮询只取 pushed_at IS NULL 的告警，不再重复推送
-- ────────────────────────────────────────────────────────────
ALTER TABLE public.alert_events
  ADD COLUMN IF NOT EXISTS pushed_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_alert_events_tenant_unpushed
  ON public.alert_events (tenant_id, event_time DESC)
  WHERE pushed_at IS NULL;

-- ────────────────────────────────────────────────────────────
-- 4. RLS 策略重建：租户隔离（super_admin 可跨租户读，写仍限运营角色且限本租户）
-- ────────────────────────────────────────────────────────────

-- alert_events：登录员工可读本租户告警，运营写角色可写本租户
DROP POLICY IF EXISTS p_alert_events_select ON public.alert_events;
CREATE POLICY p_alert_events_select ON public.alert_events FOR SELECT TO public
  USING (
    public.rls_user_id() IS NOT NULL
    AND public.rls_is_agency_staff()
    AND (tenant_id = public.rls_tenant_id() OR public.rls_is_super_admin())
  );

DROP POLICY IF EXISTS p_alert_events_write ON public.alert_events;
CREATE POLICY p_alert_events_write ON public.alert_events FOR ALL TO public
  USING (
    public.rls_is_ops_writer()
    AND (tenant_id = public.rls_tenant_id() OR public.rls_is_super_admin())
  )
  WITH CHECK (
    public.rls_is_ops_writer()
    AND (tenant_id = public.rls_tenant_id() OR public.rls_is_super_admin())
  );

-- alert_rules：原有平台/店铺过滤基础上追加租户过滤
DROP POLICY IF EXISTS p_alert_rules_select ON public.alert_rules;
CREATE POLICY p_alert_rules_select ON public.alert_rules FOR SELECT TO public
  USING (
    public.rls_user_id() IS NOT NULL
    AND (tenant_id = public.rls_tenant_id() OR public.rls_is_super_admin())
    AND (platform_code IS NULL OR platform_code = '' OR public.rls_has_platform(platform_code))
    AND (shop_id IS NULL OR public.rls_can_access_shop(shop_id))
  );

DROP POLICY IF EXISTS p_alert_rules_write ON public.alert_rules;
CREATE POLICY p_alert_rules_write ON public.alert_rules FOR ALL TO public
  USING (
    public.rls_is_ops_writer()
    AND (tenant_id = public.rls_tenant_id() OR public.rls_is_super_admin())
    AND (platform_code IS NULL OR platform_code = '' OR public.rls_has_platform(platform_code))
    AND (shop_id IS NULL OR public.rls_can_access_shop(shop_id))
  )
  WITH CHECK (
    public.rls_is_ops_writer()
    AND (tenant_id = public.rls_tenant_id() OR public.rls_is_super_admin())
    AND (platform_code IS NULL OR platform_code = '' OR public.rls_has_platform(platform_code))
    AND (shop_id IS NULL OR public.rls_can_access_shop(shop_id))
  );

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
     WHERE c.oid = 'public.alert_events'::regclass AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'alert_events RLS not enabled';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
     WHERE c.oid = 'public.alert_rules'::regclass AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'alert_rules RLS not enabled';
  END IF;
  RAISE NOTICE '243 完成：alert_events / alert_rules 已具备租户隔离 RLS';
END $$;

COMMIT;
