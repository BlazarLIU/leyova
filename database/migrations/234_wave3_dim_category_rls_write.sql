-- 234: 补全 dim_category 写策略，允许管理员与运营总监维护类目巡检关键词
DROP POLICY IF EXISTS p_dim_category_write ON public.dim_category;
CREATE POLICY p_dim_category_write
  ON public.dim_category
  FOR ALL
  TO leyova_app
  USING (public.rls_is_ops_writer())
  WITH CHECK (public.rls_is_ops_writer());
