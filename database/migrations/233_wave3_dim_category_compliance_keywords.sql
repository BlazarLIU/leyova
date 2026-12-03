-- database/migrations/233_wave3_dim_category_compliance_keywords.sql
-- 为类目主数据 dim_category 增加合规定向巡检关键词列
BEGIN;

ALTER TABLE public.dim_category
  ADD COLUMN IF NOT EXISTS compliance_keywords TEXT[] NOT NULL DEFAULT '{}'::text[];

COMMENT ON COLUMN public.dim_category.compliance_keywords IS '合规雷达两段式类目定向巡检关键词集合';

CREATE INDEX IF NOT EXISTS idx_dim_category_compliance_keywords
  ON public.dim_category USING gin (compliance_keywords);

COMMIT;
