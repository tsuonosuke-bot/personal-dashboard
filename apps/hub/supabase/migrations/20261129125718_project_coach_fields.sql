-- AI伴走型Project（#365）: Projectの型・なぜやるか・毎週の確認の記録を持つ。
-- 既存のProject・Action・道筋はそのまま。使わなくなった機能のテーブル（project_reviews・project_action_todos・
-- project_habits・project_goal_requests・project_schedule_operations・project_items）は消さない。
begin;

alter table public.projects
  add column if not exists kind text not null default 'achieve',
  add column if not exists why text;

alter table public.projects drop constraint if exists projects_kind_check;
alter table public.projects add constraint projects_kind_check check (kind in ('achieve', 'accumulate'));
alter table public.projects drop constraint if exists projects_why_length;
alter table public.projects add constraint projects_why_length check (why is null or char_length(why) <= 2000);

comment on column public.projects.kind is 'achieve: 完了条件→段取り→今週の一手 / accumulate: 目指す状態→指標→練習メニュー（#365・#366）';
comment on column public.projects.why is 'なぜやるか（立ち上げの壁打ちで聞いた理由）。';

-- 毎週の確認（project-coach / weekly-review スキル）の記録。承認されたまとめだけを書く。
create table if not exists public.project_checkins (
  id bigint generated always as identity primary key,
  project_id bigint not null references public.projects(id) on delete cascade,
  checked_on date not null,
  summary text not null check (char_length(summary) between 1 and 4000),
  proposals jsonb not null default '[]'::jsonb check (jsonb_typeof(proposals) = 'array'),
  decisions text check (decisions is null or char_length(decisions) <= 4000),
  created_at timestamptz not null default now()
);
create index if not exists project_checkins_project_idx on public.project_checkins (project_id, checked_on desc, id desc);

alter table public.project_checkins enable row level security;
revoke all on table public.project_checkins from public, anon, authenticated;
grant select, insert on table public.project_checkins to service_role;

comment on table public.project_checkins is 'Projectの毎週の確認の記録（日付・まとめ・提案・決めたこと）。#365';

notify pgrst, 'reload schema';
commit;
