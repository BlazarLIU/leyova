-- 253: 内置与第三方 MCP 插件注册表（含严格租户隔离与加密凭据）

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '120s';

CREATE TABLE IF NOT EXISTS public.mcp_plugins (
  id BIGSERIAL PRIMARY KEY,
  tenant_id BIGINT NOT NULL,
  slug VARCHAR(80) NOT NULL,
  name VARCHAR(120) NOT NULL,
  description TEXT DEFAULT '',
  transport VARCHAR(16) NOT NULL DEFAULT 'http',
  endpoint_url TEXT NOT NULL,
  auth_type VARCHAR(24) NOT NULL DEFAULT 'none',
  auth_config_encrypted TEXT,
  headers_encrypted TEXT,
  is_builtin BOOLEAN NOT NULL DEFAULT false,
  enabled BOOLEAN NOT NULL DEFAULT true,
  health_status VARCHAR(16) NOT NULL DEFAULT 'unknown',
  last_health_at TIMESTAMPTZ,
  last_error TEXT,
  tools_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT mcp_plugins_transport_chk CHECK (transport IN ('http', 'sse')),
  CONSTRAINT mcp_plugins_auth_type_chk CHECK (auth_type IN ('none', 'bearer', 'header', 'builtin_env')),
  CONSTRAINT mcp_plugins_health_chk CHECK (health_status IN ('unknown', 'healthy', 'error')),
  CONSTRAINT mcp_plugins_tenant_slug_uq UNIQUE (tenant_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_mcp_plugins_tenant_enabled
  ON public.mcp_plugins (tenant_id, enabled);

ALTER TABLE public.mcp_plugins ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_mcp_plugins_tenant ON public.mcp_plugins;
CREATE POLICY p_mcp_plugins_tenant ON public.mcp_plugins
  USING ((tenant_id = public.rls_tenant_id()) OR public.rls_is_super_admin())
  WITH CHECK ((tenant_id = public.rls_tenant_id()) OR public.rls_is_super_admin());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.mcp_plugins TO leyova_app;
GRANT USAGE, SELECT ON SEQUENCE public.mcp_plugins_id_seq TO leyova_app;

COMMIT;
