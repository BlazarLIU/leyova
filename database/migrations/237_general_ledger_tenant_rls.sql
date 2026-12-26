-- 237: 总账凭证/分录租户隔离
-- 1) 历史分录按所属凭证回填 tenant_id
-- 2) 凭证号唯一键改为按租户隔离
-- 3) 分录 tenant_id 由凭证自动同步，避免头/行不一致
-- 4) 重建 RLS 策略：在平台/店铺条件之外强制 tenant_id 命中当前租户
BEGIN;

UPDATE public.fact_gl_entry e
   SET tenant_id = v.tenant_id
  FROM public.fact_gl_voucher v
 WHERE e.voucher_id = v.id
   AND e.tenant_id <> v.tenant_id;

ALTER TABLE public.fact_gl_voucher DROP CONSTRAINT IF EXISTS fact_gl_voucher_voucher_no_key;
CREATE UNIQUE INDEX IF NOT EXISTS uq_gl_voucher_no_tenant
  ON public.fact_gl_voucher (tenant_id, voucher_no);

CREATE INDEX IF NOT EXISTS idx_gl_voucher_tenant
  ON public.fact_gl_voucher (tenant_id, biz_date DESC);
CREATE INDEX IF NOT EXISTS idx_gl_entry_tenant
  ON public.fact_gl_entry (tenant_id, voucher_id);

-- 分录必须跟随凭证租户，阻止跨租户头/行拼接
CREATE OR REPLACE FUNCTION public.sync_gl_entry_tenant()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  SELECT v.tenant_id INTO NEW.tenant_id
    FROM public.fact_gl_voucher v
   WHERE v.id = NEW.voucher_id;
  IF NEW.tenant_id IS NULL THEN
    RAISE EXCEPTION 'gl_entry voucher % not found', NEW.voucher_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_gl_entry_tenant ON public.fact_gl_entry;
CREATE TRIGGER trg_gl_entry_tenant
  BEFORE INSERT OR UPDATE OF voucher_id ON public.fact_gl_entry
  FOR EACH ROW EXECUTE FUNCTION public.sync_gl_entry_tenant();

-- ── 凭证头 ────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS p_gl_voucher_select ON public.fact_gl_voucher;
CREATE POLICY p_gl_voucher_select ON public.fact_gl_voucher
  FOR SELECT TO leyova_app
  USING (
    public.rls_user_id() IS NOT NULL
    AND (tenant_id = public.rls_tenant_id() OR public.rls_role() = 'super_admin')
    AND (platform_code IS NULL OR public.rls_has_platform(platform_code))
    AND (shop_id IS NULL OR public.rls_can_access_shop(shop_id))
  );

DROP POLICY IF EXISTS p_gl_voucher_write ON public.fact_gl_voucher;
CREATE POLICY p_gl_voucher_write ON public.fact_gl_voucher
  FOR ALL TO leyova_app
  USING (
    public.rls_is_agency_staff()
    AND public.rls_role() = ANY (ARRAY['super_admin'::text, 'admin'::text, 'ops_director'::text, 'ad_buyer'::text, 'operator'::text])
    AND (tenant_id = public.rls_tenant_id() OR public.rls_role() = 'super_admin')
    AND (platform_code IS NULL OR public.rls_has_platform(platform_code))
    AND (shop_id IS NULL OR public.rls_can_access_shop(shop_id))
  )
  WITH CHECK (
    public.rls_is_agency_staff()
    AND public.rls_role() = ANY (ARRAY['super_admin'::text, 'admin'::text, 'ops_director'::text, 'ad_buyer'::text, 'operator'::text])
    AND (tenant_id = public.rls_tenant_id() OR public.rls_role() = 'super_admin')
    AND (platform_code IS NULL OR public.rls_has_platform(platform_code))
    AND (shop_id IS NULL OR public.rls_can_access_shop(shop_id))
  );

-- ── 分录 ──────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS p_gl_entry_select ON public.fact_gl_entry;
CREATE POLICY p_gl_entry_select ON public.fact_gl_entry
  FOR SELECT TO leyova_app
  USING (
    public.rls_user_id() IS NOT NULL
    AND (tenant_id = public.rls_tenant_id() OR public.rls_role() = 'super_admin')
    AND (platform_code IS NULL OR public.rls_has_platform(platform_code))
    AND (shop_id IS NULL OR public.rls_can_access_shop(shop_id))
  );

DROP POLICY IF EXISTS p_gl_entry_write ON public.fact_gl_entry;
CREATE POLICY p_gl_entry_write ON public.fact_gl_entry
  FOR ALL TO leyova_app
  USING (
    public.rls_is_agency_staff()
    AND public.rls_role() = ANY (ARRAY['super_admin'::text, 'admin'::text, 'ops_director'::text, 'ad_buyer'::text, 'operator'::text])
    AND (tenant_id = public.rls_tenant_id() OR public.rls_role() = 'super_admin')
    AND (platform_code IS NULL OR public.rls_has_platform(platform_code))
    AND (shop_id IS NULL OR public.rls_can_access_shop(shop_id))
  )
  WITH CHECK (
    public.rls_is_agency_staff()
    AND public.rls_role() = ANY (ARRAY['super_admin'::text, 'admin'::text, 'ops_director'::text, 'ad_buyer'::text, 'operator'::text])
    AND (tenant_id = public.rls_tenant_id() OR public.rls_role() = 'super_admin')
    AND (platform_code IS NULL OR public.rls_has_platform(platform_code))
    AND (shop_id IS NULL OR public.rls_can_access_shop(shop_id))
  );

COMMIT;
