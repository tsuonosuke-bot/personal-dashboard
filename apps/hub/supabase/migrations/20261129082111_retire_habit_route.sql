-- Habitsの廃止（#363）: 新しい「習慣」への振り分けだけを断る。
-- 過去の want_routes（destination = 'habit'）・habits・habit_logs・project_habits は残す。
-- route_inbox_item と Wants の振り分けはどちらも want_routes に行を作るので、挿入時に1か所で断る。
begin;

create or replace function public.reject_retired_habit_route()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.destination = 'habit' then
    raise exception using errcode = 'P0001', message = 'INBOX_ROUTE_INVALID', detail = 'habit_retired';
  end if;
  return new;
end;
$$;

drop trigger if exists reject_retired_habit_route on public.want_routes;
create trigger reject_retired_habit_route
  before insert on public.want_routes
  for each row execute function public.reject_retired_habit_route();

-- 契約の出口一覧から habit を外す（スキルはここを見て出口を選ぶ）。版は inbox-route-v1 のまま。
alter function public.inbox_route_contract() rename to inbox_route_contract_before_habit_retire;
create function public.inbox_route_contract() returns jsonb language sql immutable set search_path = public as $$
  select jsonb_set(public.inbox_route_contract_before_habit_retire() #- '{exits,habit}',
    '{retired_exits}', jsonb_build_object('habit', 'Habitsは2026-11に廃止。新規はINBOX_ROUTE_INVALID(detail=habit_retired)で断る'));
$$;

revoke all on function public.reject_retired_habit_route(), public.inbox_route_contract_before_habit_retire(),
  public.inbox_route_contract() from public, anon, authenticated;
grant execute on function public.inbox_route_contract_before_habit_retire(), public.inbox_route_contract() to service_role;
commit;
