-- 積み上げ型Projectの指標（#366）。指標は自分で記録せず、既存のデータから週ごとに数える（読み取りだけ）。
-- 定義は project_metrics に宣言的に持ち、集計は project_metric_weekly が行う。出題・採点・家計簿の記録は変えない。
begin;

create table if not exists public.project_metrics (
  id bigint generated always as identity primary key,
  project_id bigint not null references public.projects(id) on delete cascade,
  metric text not null check (metric in ('quiz_accuracy', 'quiz_answers', 'speaking_sessions', 'knowledge_added', 'spend')),
  -- ナレッジのカテゴリ（quiz_* / knowledge_added）か、家計簿のカテゴリ（spend）。null は全体。
  category text check (category is null or char_length(category) between 1 and 120),
  label text not null check (char_length(label) between 1 and 80),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  check (metric <> 'spend' or category is not null)
);
create index if not exists project_metrics_project_idx on public.project_metrics (project_id, sort_order, id);

alter table public.project_metrics enable row level security;
revoke all on table public.project_metrics from public, anon, authenticated;
grant select, insert, delete on table public.project_metrics to service_role;

comment on table public.project_metrics is '積み上げ型Projectの指標の定義（#366）。値は project_metric_weekly が既存データから数える。';

-- 週（日本時間の月曜始まり）ごとの値。quiz_accuracy は採点3以上の割合（%）、spend は無効化していない支出の合計。
create or replace function public.project_metric_weekly(p_project_id bigint, p_today date, p_weeks integer default 8)
returns table (metric_id bigint, metric text, label text, week_start date, value numeric, samples integer)
language sql
stable
set search_path = public, pg_temp
as $$
  with weeks as (
    select (date_trunc('week', p_today::timestamp)::date - (7 * g))::date as week_start
      from generate_series(0, greatest(1, least(coalesce(p_weeks, 8), 26)) - 1) g
  ), defs as (
    select m.id, m.metric, m.label, m.category, m.sort_order from public.project_metrics m where m.project_id = p_project_id
  ), quiz as (
    select date_trunc('week', q.asked_on::timestamp)::date as week_start, k.category, q.quality
      from public.quiz_log q join public.knowledge k on k.id = q.knowledge_id
     where q.asked_on >= (select min(week_start) from weeks)
  ), speaking as (
    select date_trunc('week', (s.practiced_at at time zone 'Asia/Tokyo'))::date as week_start, s.session_id
      from public.speaking_practice_log s
     where s.practiced_at >= (select min(week_start) from weeks)::timestamp at time zone 'Asia/Tokyo'
  ), added as (
    select date_trunc('week', (k.created_at at time zone 'Asia/Tokyo'))::date as week_start, k.category
      from public.knowledge k
     where k.created_at >= (select min(week_start) from weeks)::timestamp at time zone 'Asia/Tokyo'
  ), spent as (
    select date_trunc('week', e.transaction_date::timestamp)::date as week_start, e.category, e.amount
      from public.expenses e
     where e.voided_at is null and e.transaction_date >= (select min(week_start) from weeks)
  )
  select d.id, d.metric, d.label, w.week_start,
         case d.metric
           when 'quiz_accuracy' then (select round(100.0 * avg((q.quality >= 3)::int), 1) from quiz q where q.week_start = w.week_start and (d.category is null or q.category = d.category))
           when 'quiz_answers' then (select count(*) from quiz q where q.week_start = w.week_start and (d.category is null or q.category = d.category))
           when 'speaking_sessions' then (select count(distinct s.session_id) from speaking s where s.week_start = w.week_start)
           when 'knowledge_added' then (select count(*) from added a where a.week_start = w.week_start and (d.category is null or a.category = d.category))
           when 'spend' then (select coalesce(sum(x.amount), 0) from spent x where x.week_start = w.week_start and x.category = d.category)
         end,
         case d.metric
           when 'quiz_accuracy' then (select count(*)::int from quiz q where q.week_start = w.week_start and (d.category is null or q.category = d.category))
           else null
         end
    from defs d cross join weeks w
   order by d.sort_order, d.id, w.week_start;
$$;

revoke all on function public.project_metric_weekly(bigint, date, integer) from public, anon, authenticated;
grant execute on function public.project_metric_weekly(bigint, date, integer) to service_role;
commit;
