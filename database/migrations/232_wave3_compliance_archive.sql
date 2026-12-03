-- database/migrations/232_wave3_compliance_archive.sql
-- Wave 3：合规规则 3 年留痕归档（第 117 号令）
BEGIN;

ALTER TABLE public.compliance_rule_snapshot
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS retention_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archive_reason VARCHAR(32);

COMMENT ON COLUMN public.compliance_rule_snapshot.archived_at IS '归档时间；归档后不再出现在正式规则列表';
COMMENT ON COLUMN public.compliance_rule_snapshot.retention_until IS '法定留痕到期时间（归档/失效时间 + 3 年），到期前禁止清除';
COMMENT ON COLUMN public.compliance_rule_snapshot.archive_reason IS '归档原因：expired / superseded / manual';

CREATE INDEX IF NOT EXISTS idx_compliance_rule_snapshot_archived
  ON public.compliance_rule_snapshot (tenant_id, archived_at, retention_until);

-- 归档与清理操作为不可变审计流水
CREATE TABLE IF NOT EXISTS public.compliance_archive_log (
  id BIGSERIAL PRIMARY KEY,
  tenant_id INT NOT NULL DEFAULT 1 REFERENCES public.tenants(id) ON DELETE CASCADE,
  rule_id BIGINT NOT NULL,
  platform_code VARCHAR(32) NOT NULL,
  action VARCHAR(16) NOT NULL
    CHECK (action IN ('archived', 'purged', 'restored')),
  reason VARCHAR(32) NOT NULL DEFAULT 'expired',
  retention_until TIMESTAMPTZ,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  operated_by INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_compliance_archive_log_rule
  ON public.compliance_archive_log (tenant_id, rule_id, created_at DESC);

ALTER TABLE public.compliance_archive_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_compliance_archive_log_tenant ON public.compliance_archive_log;
CREATE POLICY p_compliance_archive_log_tenant ON public.compliance_archive_log
  USING ((tenant_id = rls_tenant_id()) OR (rls_role() = 'super_admin'))
  WITH CHECK ((tenant_id = rls_tenant_id()) OR (rls_role() = 'super_admin'));

COMMIT;
