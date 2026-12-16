-- Tells n8n as soon as an order is saved. Replace the address with your own webhook address.
create extension if not exists pg_net with schema extensions;

create function public.notify_new_order() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform net.http_post(url := 'https://YOUR-N8N-ADDRESS/webhook/YOUR-WEBHOOK-PATH', body := '{}'::jsonb, timeout_milliseconds := 10000);
  return null;
exception when others then
  return null;  -- a failed call must never stop an order from being saved
end $$;
revoke execute on function public.notify_new_order() from public, anon, authenticated;

create trigger order_saved after insert on public.orders for each row execute function public.notify_new_order();
