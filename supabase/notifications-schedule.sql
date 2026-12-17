-- Run ONCE in the Supabase SQL editor after deploying the notify-email function.
-- Needs the pg_cron and pg_net extensions (Database > Extensions: switch both on).
-- Replace the two placeholders:  <PROJECT_REF>  (the xxxx in https://xxxx.supabase.co)  and  <CRON_SECRET>  (same value as the CRON_SECRET secret).
-- Times are UTC. Nairobi is UTC+3, so 20:30 UTC = 23:30 in Nairobi.

select cron.schedule('qs-notify-shifts', '*/5 * * * *', $$
  select net.http_post(url := 'https://<PROJECT_REF>.supabase.co/functions/v1/notify-email',
    headers := '{"Content-Type":"application/json","x-cron-secret":"<CRON_SECRET>"}'::jsonb,
    body := '{"action":"shift_events"}'::jsonb) $$);

select cron.schedule('qs-notify-daily', '30 20 * * *', $$
  select net.http_post(url := 'https://<PROJECT_REF>.supabase.co/functions/v1/notify-email',
    headers := '{"Content-Type":"application/json","x-cron-secret":"<CRON_SECRET>"}'::jsonb,
    body := '{"action":"daily"}'::jsonb) $$);

select cron.schedule('qs-notify-lowstock', '0 5 * * *', $$      -- 08:00 Nairobi
  select net.http_post(url := 'https://<PROJECT_REF>.supabase.co/functions/v1/notify-email',
    headers := '{"Content-Type":"application/json","x-cron-secret":"<CRON_SECRET>"}'::jsonb,
    body := '{"action":"low_stock"}'::jsonb) $$);

-- To stop them:  select cron.unschedule('qs-notify-shifts'); select cron.unschedule('qs-notify-daily'); select cron.unschedule('qs-notify-lowstock');
