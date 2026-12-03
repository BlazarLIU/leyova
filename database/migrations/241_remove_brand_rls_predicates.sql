-- 241: 清除 RLS 策略中的品牌方谓词
-- 9 条 SELECT 策略去掉 brand_viewer / brand_client 分支，仅保留代运营角色与平台/店铺范围。
BEGIN;

ALTER POLICY p_fact_jd_settlement_fees_select ON public._deprecated_fact_jd_settlement_fees
  USING (
    public.rls_can_access_shop(shop_id)
    AND public.rls_is_agency_staff()
    AND public.rls_role() = ANY (ARRAY['super_admin'::text, 'ops_director'::text, 'ad_buyer'::text])
  );

ALTER POLICY p_ad_plan_select ON public.ad_plan
  USING (
    public.rls_can_access_shop(shop_id)
    AND public.rls_is_agency_staff()
    AND public.rls_role() = ANY (ARRAY['super_admin'::text, 'ops_director'::text, 'ad_buyer'::text])
    AND public.rls_has_platform(platform_code::text)
  );

ALTER POLICY p_ad_plan_receipts_select ON public.ad_plan_receipts
  USING (
    EXISTS (
      SELECT 1 FROM public.ad_plan p
      WHERE p.id = ad_plan_receipts.plan_id AND public.rls_can_access_shop(p.shop_id)
    )
    AND public.rls_is_agency_staff()
    AND public.rls_role() = ANY (ARRAY['super_admin'::text, 'ops_director'::text, 'ad_buyer'::text])
  );

ALTER POLICY p_anchor_capabilities_select ON public.anchor_capabilities
  USING (
    public.rls_user_id() IS NOT NULL
    AND public.rls_is_agency_staff()
    AND (
      public.rls_role() = ANY (ARRAY['super_admin'::text, 'ops_director'::text, 'ops_staff'::text, 'hrbp'::text])
      OR (public.rls_role() = 'controller'::text AND anchor_id = public.rls_anchor_id())
    )
  );

ALTER POLICY p_anchors_select ON public.anchors
  USING (
    public.rls_user_id() IS NOT NULL
    AND (
      (public.rls_role() = 'controller'::text AND id = public.rls_anchor_id())
      OR (
        (platform_code IS NULL OR public.rls_has_platform(platform_code::text))
        AND (
          (public.rls_is_agency_staff() AND public.rls_role() <> 'controller'::text)
          OR user_id = public.rls_user_id()
        )
      )
    )
  );

ALTER POLICY p_fact_ad_spend_daily_select ON public.fact_ad_spend_daily
  USING (
    public.rls_can_access_shop(shop_id)
    AND public.rls_is_agency_staff()
    AND public.rls_role() = ANY (ARRAY['super_admin'::text, 'ops_director'::text, 'ad_buyer'::text])
    AND public.rls_has_platform(platform_code::text)
  );

ALTER POLICY p_fact_settlement_cycles_select ON public.fact_settlement_cycles
  USING (
    public.rls_can_access_shop(shop_id)
    AND public.rls_is_agency_staff()
    AND public.rls_role() = ANY (ARRAY['super_admin'::text, 'ops_director'::text, 'ad_buyer'::text])
    AND public.rls_has_platform(platform_code::text)
  );

ALTER POLICY p_live_sessions_select ON public.live_sessions
  USING (
    public.rls_user_id() IS NOT NULL
    AND public.rls_has_platform(platform_code::text)
    AND public.rls_is_agency_staff()
    AND (
      public.rls_role() <> 'controller'::text
      OR anchor_id = public.rls_anchor_id()
      OR (anchor_id IS NULL AND operator_id = public.rls_user_id())
    )
  );

ALTER POLICY p_session_plans_select ON public.session_plans
  USING (
    public.rls_user_id() IS NOT NULL
    AND (
      public.rls_is_ops_writer()
      OR (public.rls_role() = 'controller'::text AND anchor_id IS NOT NULL AND anchor_id = public.rls_anchor_id())
      OR (
        public.rls_is_agency_staff()
        AND public.rls_role() <> 'controller'::text
        AND (
          (anchor_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM public.anchors a WHERE a.id = session_plans.anchor_id
          ))
          OR (room_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM public.live_rooms r WHERE r.id = session_plans.room_id
          ))
        )
      )
    )
  );

DROP FUNCTION IF EXISTS public.rls_brand_client_id();

COMMIT;
