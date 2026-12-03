-- 249: 彻底移除遗留的 AnythingLLM 数据库字段与配置记录
--
-- 说明：Leyova 知识库与上下文体系已全面切换至 WeKnora + OpenViking，
--       业务代码已不再读取 ai_context_bindings.anythingllm_workspace。

SET LOCAL lock_timeout = '3s';

ALTER TABLE IF EXISTS public.ai_context_bindings
  DROP COLUMN IF EXISTS anythingllm_workspace;

DELETE FROM public.ai_config
WHERE config_key ILIKE '%anythingllm%';
