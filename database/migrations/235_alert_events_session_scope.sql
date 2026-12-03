-- 235: 告警事件关联直播场次，支持盯盘页按场次过滤
-- session_id 为 NULL 的跨场次/全局风险（库存、履约、日目标等）仍可通过场次时段归属展示。
ALTER TABLE public.alert_events
  ADD COLUMN IF NOT EXISTS session_id integer;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'alert_events_session_id_fkey'
  ) THEN
    ALTER TABLE public.alert_events
      ADD CONSTRAINT alert_events_session_id_fkey
      FOREIGN KEY (session_id) REFERENCES public.live_sessions(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_alert_events_session_id
  ON public.alert_events (session_id);

CREATE INDEX IF NOT EXISTS idx_alert_events_event_time
  ON public.alert_events (event_time DESC);
