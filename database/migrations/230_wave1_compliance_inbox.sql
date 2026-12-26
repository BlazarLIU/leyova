-- database/migrations/230_wave1_compliance_inbox.sql
-- Wave 1：合规巡检暂存 → 人工核对原图/原视频 → 点击入库
--
-- 硬约束：
--   1. 图片/视频只存原件元信息（URL/路径/MIME/尺寸/时长/SHA-256），绝不存二进制、不建 OCR/ASR 转写字段；
--   2. 正式库 compliance_rule_snapshot 100% 经人工确认入库；
--   3. 审核日志与原件留痕满足第 117 号令 ≥3 年。
BEGIN;

-- 1. 巡检暂存队列
CREATE TABLE IF NOT EXISTS public.compliance_ingest_item (
  id BIGSERIAL PRIMARY KEY,
  tenant_id INT NOT NULL DEFAULT 1 REFERENCES public.tenants(id) ON DELETE CASCADE,
  platform_code VARCHAR(32) NOT NULL,
  external_id VARCHAR(120) NOT NULL,
  title VARCHAR(300) NOT NULL,
  source_url VARCHAR(500) NOT NULL DEFAULT '',
  published_at TIMESTAMPTZ,
  effective_at TIMESTAMPTZ,
  expired_at TIMESTAMPTZ,
  raw_content TEXT NOT NULL DEFAULT '',
  content_hash VARCHAR(64) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'fetched'
    CHECK (status IN ('fetched', 'extracting', 'pending_review', 'approved', 'rejected', 'expired')),
  -- 仅原件元信息：文件 URL/路径、MIME、尺寸/时长、SHA-256
  media_assets JSONB NOT NULL DEFAULT '[]'::jsonb,
  ai_summary TEXT NOT NULL DEFAULT '',
  ai_changes TEXT NOT NULL DEFAULT '',
  ai_categories TEXT[] NOT NULL DEFAULT '{}'::text[],
  ai_risk_level VARCHAR(16) NOT NULL DEFAULT 'medium',
  ai_actions TEXT[] NOT NULL DEFAULT '{}'::text[],
  ai_effective_at TIMESTAMPTZ,
  ai_expires_at TIMESTAMPTZ,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_by INT,
  reviewed_at TIMESTAMPTZ,
  review_note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_compliance_ingest_ext
  ON public.compliance_ingest_item (tenant_id, platform_code, external_id);
CREATE INDEX IF NOT EXISTS idx_compliance_ingest_status
  ON public.compliance_ingest_item (tenant_id, status, fetched_at DESC);
CREATE INDEX IF NOT EXISTS idx_compliance_ingest_hash
  ON public.compliance_ingest_item (tenant_id, content_hash);

-- 2. 规则 × 类目关联（两段式类目定向）
CREATE TABLE IF NOT EXISTS public.compliance_rule_category_rel (
  id BIGSERIAL PRIMARY KEY,
  tenant_id INT NOT NULL DEFAULT 1,
  rule_id BIGINT NOT NULL REFERENCES public.compliance_rule_snapshot(id) ON DELETE CASCADE,
  category_code VARCHAR(60) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (rule_id, category_code)
);

-- 3. 类目订阅（按用户/角色/店铺）
CREATE TABLE IF NOT EXISTS public.compliance_subscription (
  id BIGSERIAL PRIMARY KEY,
  tenant_id INT NOT NULL DEFAULT 1 REFERENCES public.tenants(id) ON DELETE CASCADE,
  scope_type VARCHAR(16) NOT NULL DEFAULT 'role'
    CHECK (scope_type IN ('role', 'user', 'shop')),
  scope_key VARCHAR(80) NOT NULL,
  category_code VARCHAR(60) NOT NULL DEFAULT '*',
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, scope_type, scope_key, category_code)
);

-- 4. 审核日志（保留原始快照，满足 3 年留痕）
CREATE TABLE IF NOT EXISTS public.compliance_review_log (
  id BIGSERIAL PRIMARY KEY,
  tenant_id INT NOT NULL DEFAULT 1,
  ingest_item_id BIGINT NOT NULL REFERENCES public.compliance_ingest_item(id) ON DELETE CASCADE,
  action VARCHAR(16) NOT NULL CHECK (action IN ('approve', 'reject')),
  actor_id INT,
  note TEXT NOT NULL DEFAULT '',
  snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_compliance_review_item
  ON public.compliance_review_log (ingest_item_id, created_at DESC);

-- 5. 巡检运行健康与游标
CREATE TABLE IF NOT EXISTS public.compliance_scan_run (
  id BIGSERIAL PRIMARY KEY,
  tenant_id INT NOT NULL DEFAULT 1,
  platform_code VARCHAR(32) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'success', 'failed')),
  fetched_count INT NOT NULL DEFAULT 0,
  new_count INT NOT NULL DEFAULT 0,
  changed_count INT NOT NULL DEFAULT 0,
  skipped_expired INT NOT NULL DEFAULT 0,
  cursor TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);

-- 6. 扩展正式规则快照（兼容现网表，不新增 OCR/ASR 转写字段）
ALTER TABLE public.compliance_rule_snapshot
  ADD COLUMN IF NOT EXISTS tenant_id INT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS expired_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS risk_level VARCHAR(16) NOT NULL DEFAULT 'medium',
  ADD COLUMN IF NOT EXISTS ai_summary TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS media_assets JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS ingest_item_id BIGINT,
  ADD COLUMN IF NOT EXISTS approved_by INT,
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_rule_snapshot_tenant
  ON public.compliance_rule_snapshot (tenant_id, fetched_at DESC);

-- 7. RLS
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'compliance_ingest_item', 'compliance_rule_category_rel', 'compliance_subscription',
    'compliance_review_log', 'compliance_scan_run'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS p_%I_tenant ON public.%I', t, t);
    EXECUTE format(
      'CREATE POLICY p_%I_tenant ON public.%I USING ((tenant_id = rls_tenant_id()) OR (rls_role() = ''super_admin'')) WITH CHECK ((tenant_id = rls_tenant_id()) OR (rls_role() = ''super_admin''))',
      t, t
    );
  END LOOP;
END $$;

COMMIT;
