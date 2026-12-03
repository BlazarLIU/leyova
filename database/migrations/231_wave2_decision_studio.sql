-- database/migrations/231_wave2_decision_studio.sql
-- Wave 2：Decision Studio 审批后幂等回写流水
BEGIN;

-- 同一决策案对同一回写目标只允许成功写一次（重复 apply 直接跳过）
CREATE TABLE IF NOT EXISTS public.decision_apply_log (
  id BIGSERIAL PRIMARY KEY,
  tenant_id INT NOT NULL DEFAULT 1 REFERENCES public.tenants(id) ON DELETE CASCADE,
  case_id BIGINT NOT NULL REFERENCES public.decision_cases(id) ON DELETE CASCADE,
  target_kind VARCHAR(16) NOT NULL
    CHECK (target_kind IN ('schedule', 'assortment', 'script')),
  target_ref VARCHAR(200) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'applied'
    CHECK (status IN ('applied', 'skipped', 'failed')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  result JSONB NOT NULL DEFAULT '{}'::jsonb,
  applied_by INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, case_id, target_kind, target_ref)
);

CREATE INDEX IF NOT EXISTS idx_decision_apply_log_case
  ON public.decision_apply_log (tenant_id, case_id, created_at DESC);

ALTER TABLE public.decision_apply_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_decision_apply_log_tenant ON public.decision_apply_log;
CREATE POLICY p_decision_apply_log_tenant ON public.decision_apply_log
  USING ((tenant_id = rls_tenant_id()) OR (rls_role() = 'super_admin'))
  WITH CHECK ((tenant_id = rls_tenant_id()) OR (rls_role() = 'super_admin'));

COMMIT;
