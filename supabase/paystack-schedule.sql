-- Run ONCE in the Supabase SQL editor after deploying paystack-checkout (needs pg_cron and pg_net, already on if the notification schedule works).
-- Replace <PROJECT_REF> and <CRON_SECRET> (the same CRON_SECRET value you already use for notify-email).
-- Every day at 06:00 Nairobi (03:00 UTC) saved cards that expire within 2 days are charged. A card is tried at most 3 times per renewal.

select cron.schedule('qs-paystack-renew', '0 3 * * *', $$
  select net.http_post(url := 'https://<PROJECT_REF>.supabase.co/functions/v1/paystack-checkout',
    headers := '{"Content-Type":"application/json","x-cron-secret":"<CRON_SECRET>"}'::jsonb,
    body := '{"action":"renew"}'::jsonb) $$);

-- To stop it:  select cron.unschedule('qs-paystack-renew');
