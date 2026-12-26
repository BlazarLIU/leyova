-- 250: 自定义声明式 AI 工作流配方持久化与租户 RLS 隔离（P2-1 扩展）
--
-- 说明：存储租户自定义的 Workflow DSL 定义（由白名单校验后落库），与内置配方共同暴露。

SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS public.ai_workflows (
  id bigserial PRIMARY KEY,
  tenant_id integer NOT NULL DEFAULT 1,
  workflow_key character varying(64) NOT NULL,
  name character varying(120) NOT NULL,
  description text NOT NULL DEFAULT '',
  version character varying(32) NOT NULL DEFAULT '1.0.0',
  definition jsonb NOT NULL,
  is_enabled boolean NOT NULL DEFAULT true,
  created_by integer,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT uq_ai_workflows_tenant_key UNIQUE (tenant_id, workflow_key)
);

CREATE INDEX IF NOT EXISTS idx_ai_workflows_tenant_enabled
  ON public.ai_workflows (tenant_id, is_enabled);

ALTER TABLE public.ai_workflows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_workflows FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_ai_workflows_tenant ON public.ai_workflows;
CREATE POLICY p_ai_workflows_tenant ON public.ai_workflows
  USING (((tenant_id = public.rls_tenant_id()) OR (public.rls_role() = 'super_admin'::text)))
  WITH CHECK (((tenant_id = public.rls_tenant_id()) OR (public.rls_role() = 'super_admin'::text)));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'leyova_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.ai_workflows TO leyova_app;
    GRANT USAGE, SELECT ON SEQUENCE public.ai_workflows_id_seq TO leyova_app;
  END IF;
END $$;
