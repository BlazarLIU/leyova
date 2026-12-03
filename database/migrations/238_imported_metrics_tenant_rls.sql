-- 238: 导入数据表（抖音主播/渠道日指标）租户隔离
-- 1) 补 tenant_id，并从 data_uploads 回填
-- 2) 唯一键纳入 tenant_id，避免跨租户导入相互覆盖
-- 3) 触发器按 upload_id 同步租户
-- 4) 重建 RLS 策略并 FORCE，阻止跨租户读取/删除
BEGIN;

ALTER TABLE public.douyin_anchor_daily_metrics
  ADD COLUMN IF NOT EXISTS tenant_id INT NOT NULL DEFAULT 1 REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE public.douyin_channel_daily_metrics
  ADD COLUMN IF NOT EXISTS tenant_id INT NOT NULL DEFAULT 1 REFERENCES public.tenants(id) ON DELETE CASCADE;

UPDATE public.douyin_anchor_daily_metrics a
   SET tenant_id = u.tenant_id
  FROM public.data_uploads u
 WHERE a.upload_id = u.id
   AND a.tenant_id <> u.tenant_id;

UPDATE public.douyin_channel_daily_metrics c
   SET tenant_id = u.tenant_id
  FROM public.data_uploads u
 WHERE c.upload_id = u.id
   AND c.tenant_id <> u.tenant_id;

ALTER TABLE public.douyin_anchor_daily_metrics
  DROP CONSTRAINT IF EXISTS douyin_anchor_daily_metrics_business_date_account_name_anch_key;
CREATE UNIQUE INDEX IF NOT EXISTS uq_anchor_metrics_tenant_date
  ON public.douyin_anchor_daily_metrics (tenant_id, business_date, account_name, anchor_name);

ALTER TABLE public.douyin_channel_daily_metrics
  DROP CONSTRAINT IF EXISTS douyin_channel_daily_metrics_business_date_channel_name_key;
CREATE UNIQUE INDEX IF NOT EXISTS uq_channel_metrics_tenant_date
  ON public.douyin_channel_daily_metrics (tenant_id, business_date, channel_name);

CREATE INDEX IF NOT EXISTS idx_anchor_metrics_tenant
  ON public.douyin_anchor_daily_metrics (tenant_id, business_date DESC);
CREATE INDEX IF NOT EXISTS idx_channel_metrics_tenant
  ON public.douyin_channel_daily_metrics (tenant_id, business_date DESC);

-- 导入行必须跟随上传记录所属租户；缺失时回落到当前 RLS 租户
CREATE OR REPLACE FUNCTION public.sync_import_metrics_tenant()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.upload_id IS NOT NULL THEN
    SELECT u.tenant_id INTO NEW.tenant_id
      FROM public.data_uploads u
     WHERE u.id = NEW.upload_id;
    IF NEW.tenant_id IS NULL THEN
      RAISE EXCEPTION 'data_upload % not found', NEW.upload_id;
    END IF;
  END IF;
  IF NEW.tenant_id IS NULL THEN
    NEW.tenant_id := COALESCE(public.rls_tenant_id(), 1);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_anchor_metrics_tenant ON public.douyin_anchor_daily_metrics;
CREATE TRIGGER trg_anchor_metrics_tenant
  BEFORE INSERT OR UPDATE OF upload_id ON public.douyin_anchor_daily_metrics
  FOR EACH ROW EXECUTE FUNCTION public.sync_import_metrics_tenant();

DROP TRIGGER IF EXISTS trg_channel_metrics_tenant ON public.douyin_channel_daily_metrics;
CREATE TRIGGER trg_channel_metrics_tenant
  BEFORE INSERT OR UPDATE OF upload_id ON public.douyin_channel_daily_metrics
  FOR EACH ROW EXECUTE FUNCTION public.sync_import_metrics_tenant();

ALTER TABLE public.douyin_anchor_daily_metrics FORCE ROW LEVEL SECURITY;
ALTER TABLE public.douyin_channel_daily_metrics FORCE ROW LEVEL SECURITY;

-- ── 主播日指标 ────────────────────────────────────────────────────────
DROP POLICY IF EXISTS p_douyin_anchor_daily_metrics_select ON public.douyin_anchor_daily_metrics;
CREATE POLICY p_douyin_anchor_daily_metrics_select ON public.douyin_anchor_daily_metrics
  FOR SELECT TO leyova_app
  USING (
    public.rls_user_id() IS NOT NULL
    AND (tenant_id = public.rls_tenant_id() OR public.rls_is_super_admin())
    AND (
      public.rls_is_ops_writer()
      OR (anchor_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.anchors a WHERE a.id = anchor_id))
    )
  );

DROP POLICY IF EXISTS p_douyin_anchor_daily_metrics_write ON public.douyin_anchor_daily_metrics;
CREATE POLICY p_douyin_anchor_daily_metrics_write ON public.douyin_anchor_daily_metrics
  FOR ALL TO leyova_app
  USING (
    public.rls_is_ops_writer()
    AND (tenant_id = public.rls_tenant_id() OR public.rls_is_super_admin())
  )
  WITH CHECK (
    public.rls_is_ops_writer()
    AND (tenant_id = public.rls_tenant_id() OR public.rls_is_super_admin())
  );

-- ── 渠道日指标 ────────────────────────────────────────────────────────
DROP POLICY IF EXISTS p_douyin_channel_daily_metrics_select ON public.douyin_channel_daily_metrics;
CREATE POLICY p_douyin_channel_daily_metrics_select ON public.douyin_channel_daily_metrics
  FOR SELECT TO leyova_app
  USING (
    public.rls_user_id() IS NOT NULL
    AND public.rls_is_agency_staff()
    AND (tenant_id = public.rls_tenant_id() OR public.rls_is_super_admin())
    AND (
      public.rls_is_ops_writer()
      OR (upload_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.data_uploads u WHERE u.id = upload_id))
    )
  );

DROP POLICY IF EXISTS p_douyin_channel_daily_metrics_write ON public.douyin_channel_daily_metrics;
CREATE POLICY p_douyin_channel_daily_metrics_write ON public.douyin_channel_daily_metrics
  FOR ALL TO leyova_app
  USING (
    public.rls_is_ops_writer()
    AND (tenant_id = public.rls_tenant_id() OR public.rls_is_super_admin())
  )
  WITH CHECK (
    public.rls_is_ops_writer()
    AND (tenant_id = public.rls_tenant_id() OR public.rls_is_super_admin())
  );

COMMIT;
