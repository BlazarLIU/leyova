-- 236: 合规规则三表租户隔离
-- 1) 变更/风险评估/活动提醒补齐 tenant_id，并从快照/变更回填
-- 2) 快照唯一键纳入 tenant_id，避免跨租户覆盖
-- 3) 重建 RLS 策略：在平台/角色条件之外强制 tenant_id 命中当前租户
BEGIN;

ALTER TABLE public.compliance_rule_change
  ADD COLUMN IF NOT EXISTS tenant_id INT NOT NULL DEFAULT 1 REFERENCES public.tenants(id) ON DELETE CASCADE;

ALTER TABLE public.compliance_risk_assessment
  ADD COLUMN IF NOT EXISTS tenant_id INT NOT NULL DEFAULT 1 REFERENCES public.tenants(id) ON DELETE CASCADE;

ALTER TABLE public.compliance_activity_reminder
  ADD COLUMN IF NOT EXISTS tenant_id INT NOT NULL DEFAULT 1 REFERENCES public.tenants(id) ON DELETE CASCADE;

UPDATE public.compliance_rule_change c
   SET tenant_id = s.tenant_id
  FROM public.compliance_rule_snapshot s
 WHERE c.snapshot_id = s.id
   AND c.tenant_id <> s.tenant_id;

UPDATE public.compliance_risk_assessment a
   SET tenant_id = c.tenant_id
  FROM public.compliance_rule_change c
 WHERE a.change_id = c.id
   AND a.tenant_id <> c.tenant_id;

-- 快照唯一键改为按租户隔离；人工录入与扫描的 upsert 必须使用同一组列
ALTER TABLE public.compliance_rule_snapshot DROP CONSTRAINT IF EXISTS uq_rule_snapshot;
CREATE UNIQUE INDEX IF NOT EXISTS uq_rule_snapshot_tenant
  ON public.compliance_rule_snapshot (tenant_id, platform_code, external_id, content_hash);

CREATE INDEX IF NOT EXISTS idx_rule_change_tenant
  ON public.compliance_rule_change (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_risk_assessment_tenant
  ON public.compliance_risk_assessment (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_reminder_tenant
  ON public.compliance_activity_reminder (tenant_id, signup_deadline);

-- ── 快照 ──────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS p_rule_snapshot_select ON public.compliance_rule_snapshot;
CREATE POLICY p_rule_snapshot_select ON public.compliance_rule_snapshot FOR SELECT TO leyova_app
  USING (
    public.rls_user_id() IS NOT NULL
    AND (tenant_id = public.rls_tenant_id() OR public.rls_role() = 'super_admin')
    AND public.rls_has_platform(platform_code::text)
  );

DROP POLICY IF EXISTS p_rule_snapshot_write ON public.compliance_rule_snapshot;
CREATE POLICY p_rule_snapshot_write ON public.compliance_rule_snapshot FOR ALL TO leyova_app
  USING (
    public.rls_is_agency_staff()
    AND public.rls_role() = ANY (ARRAY['super_admin'::text, 'admin'::text, 'ops_director'::text])
    AND (tenant_id = public.rls_tenant_id() OR public.rls_role() = 'super_admin')
  )
  WITH CHECK (
    public.rls_is_agency_staff()
    AND public.rls_role() = ANY (ARRAY['super_admin'::text, 'admin'::text, 'ops_director'::text])
    AND (tenant_id = public.rls_tenant_id() OR public.rls_role() = 'super_admin')
  );

-- ── 变更 ──────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS p_rule_change_select ON public.compliance_rule_change;
CREATE POLICY p_rule_change_select ON public.compliance_rule_change FOR SELECT TO leyova_app
  USING (
    public.rls_user_id() IS NOT NULL
    AND (tenant_id = public.rls_tenant_id() OR public.rls_role() = 'super_admin')
    AND public.rls_has_platform(platform_code::text)
  );

DROP POLICY IF EXISTS p_rule_change_write ON public.compliance_rule_change;
CREATE POLICY p_rule_change_write ON public.compliance_rule_change FOR ALL TO leyova_app
  USING (
    public.rls_is_agency_staff()
    AND public.rls_role() = ANY (ARRAY['super_admin'::text, 'admin'::text, 'ops_director'::text, 'ops_staff'::text, 'operator'::text])
    AND (tenant_id = public.rls_tenant_id() OR public.rls_role() = 'super_admin')
  )
  WITH CHECK (
    public.rls_is_agency_staff()
    AND public.rls_role() = ANY (ARRAY['super_admin'::text, 'admin'::text, 'ops_director'::text, 'ops_staff'::text, 'operator'::text])
    AND (tenant_id = public.rls_tenant_id() OR public.rls_role() = 'super_admin')
  );

-- ── 风险评估 ──────────────────────────────────────────────────────────
DROP POLICY IF EXISTS p_risk_assessment_select ON public.compliance_risk_assessment;
CREATE POLICY p_risk_assessment_select ON public.compliance_risk_assessment FOR SELECT TO leyova_app
  USING (
    public.rls_user_id() IS NOT NULL
    AND (tenant_id = public.rls_tenant_id() OR public.rls_role() = 'super_admin')
    AND EXISTS (
      SELECT 1 FROM public.compliance_rule_change c
      WHERE c.id = change_id AND public.rls_has_platform(c.platform_code::text)
    )
  );

DROP POLICY IF EXISTS p_risk_assessment_write ON public.compliance_risk_assessment;
CREATE POLICY p_risk_assessment_write ON public.compliance_risk_assessment FOR ALL TO leyova_app
  USING (
    public.rls_is_agency_staff()
    AND public.rls_role() = ANY (ARRAY['super_admin'::text, 'admin'::text, 'ops_director'::text])
    AND (tenant_id = public.rls_tenant_id() OR public.rls_role() = 'super_admin')
  )
  WITH CHECK (
    public.rls_is_agency_staff()
    AND public.rls_role() = ANY (ARRAY['super_admin'::text, 'admin'::text, 'ops_director'::text])
    AND (tenant_id = public.rls_tenant_id() OR public.rls_role() = 'super_admin')
  );

-- ── 活动提醒 ──────────────────────────────────────────────────────────
DROP POLICY IF EXISTS p_activity_reminder_select ON public.compliance_activity_reminder;
CREATE POLICY p_activity_reminder_select ON public.compliance_activity_reminder FOR SELECT TO leyova_app
  USING (
    public.rls_user_id() IS NOT NULL
    AND (tenant_id = public.rls_tenant_id() OR public.rls_role() = 'super_admin')
    AND public.rls_has_platform(platform_code::text)
  );

DROP POLICY IF EXISTS p_activity_reminder_write ON public.compliance_activity_reminder;
CREATE POLICY p_activity_reminder_write ON public.compliance_activity_reminder FOR ALL TO leyova_app
  USING (
    public.rls_is_agency_staff()
    AND public.rls_role() = ANY (ARRAY['super_admin'::text, 'admin'::text, 'ops_director'::text])
    AND (tenant_id = public.rls_tenant_id() OR public.rls_role() = 'super_admin')
  )
  WITH CHECK (
    public.rls_is_agency_staff()
    AND public.rls_role() = ANY (ARRAY['super_admin'::text, 'admin'::text, 'ops_director'::text])
    AND (tenant_id = public.rls_tenant_id() OR public.rls_role() = 'super_admin')
  );

COMMIT;
