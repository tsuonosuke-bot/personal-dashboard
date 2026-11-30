-- Split a card that holds several independent facts into one card per fact.
-- One schedule cannot track several separate recalls, so the owner can split
-- such a card (the AI flags candidates in review_targets.compound; the owner
-- decides card by card and can keep a card as it is).
--
-- The original card is archived rather than given a new "note" state: every
-- function that picks, serves or counts due cards already skips archived cards,
-- so nothing about the scheduler changes. knowledge_splits keeps which cards
-- were made from which original, so the original stays readable from its
-- children (and the children from the original).
--
-- The new cards are new (未学習) cards: each is asked on its own for the first
-- time, starting with 四択. Their first due times are spread a day apart so the
-- split does not put them all into the same day; the daily new-card allowance
-- applies to them as to any new card. Each child gets the owner-confirmed target
-- (review_targets, source 'user'), so it is asked exactly that from the start.
begin;

create table if not exists public.knowledge_splits (
  parent_id uuid not null references public.knowledge(id) on delete cascade,
  child_id uuid primary key references public.knowledge(id) on delete cascade,
  position smallint not null check (position between 1 and 10),
  created_at timestamptz not null default now(),
  constraint knowledge_splits_not_self check (parent_id <> child_id),
  constraint knowledge_splits_position_unique unique (parent_id, position)
);

create index if not exists knowledge_splits_parent_idx on public.knowledge_splits (parent_id);

comment on table public.knowledge_splits is
  'Cards made by splitting a card with several independent facts. The parent is archived; each child is reviewed on its own.';

alter table public.knowledge_splits enable row level security;
revoke all on table public.knowledge_splits from public, anon, authenticated;
grant select, insert, update, delete on table public.knowledge_splits to service_role;

-- Split p_parent into 2 to 10 new cards. p_children is an array of
-- {title, explanation, target, answer}. Fails (and changes nothing) when the
-- parent's text was edited since p_expected_key (knowledge_content_key; null skips
-- the check), it is archived, it was already split, or it is itself a split child.
-- The text key is used rather than content_version, which every recorded answer
-- also bumps. Returns the new cards' ids in order.
create or replace function public.split_knowledge(
  p_parent uuid,
  p_expected_key text,
  p_children jsonb
)
returns uuid[]
language plpgsql
set search_path to 'public', 'pg_temp'
as $$
declare
  k public.knowledge;
  child record;
  v_ids uuid[] := '{}';
  v_id uuid;
  v_count integer;
  v_title text;
  v_explanation text;
  v_target text;
  v_answer text;
begin
  if jsonb_typeof(p_children) is distinct from 'array' then
    raise exception 'p_children must be an array' using errcode = '22023';
  end if;
  v_count := jsonb_array_length(p_children);
  if v_count < 2 or v_count > 10 then
    raise exception 'split into 2 to 10 cards' using errcode = '22023';
  end if;

  -- PT404 / PT409 make PostgREST answer 404 / 409, so the app can tell the owner what happened.
  select * into k from public.knowledge kk where kk.id = p_parent for update;
  if not found or k.archived then
    raise exception 'knowledge not found' using errcode = 'PT404';
  end if;
  if p_expected_key is not null and public.knowledge_content_key(k) <> p_expected_key then
    raise exception 'knowledge was edited' using errcode = 'PT409';
  end if;
  if exists (select 1 from public.knowledge_splits s where s.child_id = p_parent or s.parent_id = p_parent) then
    raise exception 'a split card cannot be split again' using errcode = '22023';
  end if;

  for child in
    select parsed.title, parsed.explanation, parsed.target, parsed.answer, parsed.ord::integer as position
    from rows from (
      jsonb_to_recordset(p_children) as (title text, explanation text, target text, answer text)
    ) with ordinality as parsed(title, explanation, target, answer, ord)
  loop
    v_title := nullif(btrim(coalesce(child.title, '')), '');
    v_explanation := nullif(btrim(coalesce(child.explanation, '')), '');
    v_target := nullif(btrim(coalesce(child.target, '')), '');
    v_answer := nullif(btrim(coalesce(child.answer, '')), '');
    if v_title is null or char_length(v_title) > 200
      or char_length(coalesce(v_explanation, '')) > 10000
      or v_target is null or char_length(v_target) > 300
      or v_answer is null or char_length(v_answer) > 500 then
      raise exception 'invalid split card %', child.position using errcode = '22023';
    end if;

    insert into public.knowledge (
      title, explanation, source_note, claim_evidence, category, tags, priority, knowledge_kind,
      learned_on, next_review_at
    )
    values (
      v_title, v_explanation, k.source_note, k.claim_evidence, k.category, k.tags, k.priority, k.knowledge_kind,
      k.learned_on, now() + make_interval(days => child.position - 1)
    )
    returning id into v_id;

    insert into public.knowledge_splits (parent_id, child_id, position) values (p_parent, v_id, child.position);
    insert into public.review_targets (knowledge_id, target, answer, answer_kind, target_source, target_content_key)
    select v_id, v_target, v_answer,
      case when char_length(v_answer) > 40 then 'explain' else 'short' end,
      'user', public.knowledge_content_key(kk)
    from public.knowledge kk where kk.id = v_id;
    v_ids := v_ids || v_id;
  end loop;

  -- The original leaves review. Its waiting question goes now; an answer already
  -- given is discarded at grading because the card is archived.
  update public.review_queue q
  set status = 'discarded', discarded_reason = 'split'
  where q.knowledge_id = p_parent and q.status = 'ready';
  update public.knowledge kk set archived = true where kk.id = p_parent;

  insert into public.review_targets as r (knowledge_id, split_decision) values (p_parent, 'split')
  on conflict (knowledge_id) do update set split_decision = 'split', updated_at = now();
  return v_ids;
end
$$;

-- A split original stays archived while it has active split cards: restoring it would
-- schedule the same facts twice. PT409 makes PostgREST answer 409.
-- SECURITY DEFINER so the check can read knowledge_splits for any role that may
-- update knowledge (only service_role can read that table directly).
create or replace function public.prevent_restoring_split_original()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if old.archived and not new.archived and exists (
    select 1 from public.knowledge_splits s
    join public.knowledge c on c.id = s.child_id
    where s.parent_id = new.id and c.archived = false
  ) then
    raise exception 'a split original cannot be restored while its split cards are active' using errcode = 'PT409';
  end if;
  return new;
end
$$;

drop trigger if exists knowledge_prevent_restoring_split_original on public.knowledge;
create trigger knowledge_prevent_restoring_split_original
before update of archived on public.knowledge
for each row execute function public.prevent_restoring_split_original();

-- The owner's answer for a split candidate: 'keep' takes it off the list for good,
-- null puts it back.
create or replace function public.set_split_decision(p_knowledge_id uuid, p_decision text)
returns text
language plpgsql
set search_path to 'public', 'pg_temp'
as $$
begin
  if p_decision is not null and p_decision <> 'keep' then
    raise exception 'invalid split decision' using errcode = '22023';
  end if;
  if not exists (select 1 from public.knowledge k where k.id = p_knowledge_id and k.archived = false) then
    raise exception 'knowledge not found' using errcode = 'PT404';
  end if;
  insert into public.review_targets as r (knowledge_id, split_decision) values (p_knowledge_id, p_decision)
  on conflict (knowledge_id) do update set split_decision = p_decision, updated_at = now();
  return p_decision;
end
$$;

-- Cards the AI judged (for their current version) to hold several independent
-- facts, that the owner has not decided on, and that are not split children.
create or replace function public.list_split_candidates()
returns table(
  id uuid,
  title text,
  explanation text,
  category text,
  mastery text,
  times_asked integer,
  content_key text
)
language sql
stable
set search_path to 'public', 'pg_temp'
as $$
  select k.id, k.title, k.explanation, k.category, k.mastery, k.times_asked, public.knowledge_content_key(k)
  from public.knowledge k
  join public.review_targets r on r.knowledge_id = k.id
  where k.archived = false
    and r.compound = true
    and r.compound_content_key = public.knowledge_content_key(k)
    and r.split_decision is null
    and not exists (select 1 from public.knowledge_splits s where s.child_id = k.id)
  order by k.times_asked desc, k.created_at, k.id;
$$;

-- Active cards whose current version has not been judged yet, for the one-off
-- judgement run. Split children are left out (they were made one fact each).
create or replace function public.list_compound_check_items(p_limit integer)
returns table(
  id uuid,
  title text,
  explanation text,
  category text,
  content_version bigint,
  remaining integer
)
language sql
stable
set search_path to 'public', 'pg_temp'
as $$
  with pending as (
    select k.*
    from public.knowledge k
    left join public.review_targets r on r.knowledge_id = k.id
    where k.archived = false
      and r.compound_content_key is distinct from public.knowledge_content_key(k)
      and not exists (select 1 from public.knowledge_splits s where s.child_id = k.id)
  )
  select p.id, p.title, p.explanation, p.category, p.content_version, (select count(*)::integer from pending)
  from pending p
  order by p.times_asked desc, p.created_at, p.id
  limit greatest(1, least(coalesce(p_limit, 20), 30));
$$;

-- The split links of one card: its original (when it is a split child) and the
-- cards made from it (when it was split).
create or replace function public.get_knowledge_split(p_knowledge_id uuid)
returns table(
  relation text,
  id uuid,
  title text,
  mastery text,
  archived boolean,
  "position" smallint
)
language sql
stable
set search_path to 'public', 'pg_temp'
as $$
  select 'parent'::text, k.id, k.title, k.mastery, k.archived, s.position
  from public.knowledge_splits s join public.knowledge k on k.id = s.parent_id
  where s.child_id = p_knowledge_id
  union all
  select 'child'::text, k.id, k.title, k.mastery, k.archived, s.position
  from public.knowledge_splits s join public.knowledge k on k.id = s.child_id
  where s.parent_id = p_knowledge_id
  order by 1 desc, 6;
$$;

revoke all on function public.prevent_restoring_split_original() from public, anon, authenticated;
revoke all on function public.split_knowledge(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.set_split_decision(uuid, text) from public, anon, authenticated;
revoke all on function public.list_split_candidates() from public, anon, authenticated;
revoke all on function public.list_compound_check_items(integer) from public, anon, authenticated;
revoke all on function public.get_knowledge_split(uuid) from public, anon, authenticated;
grant execute on function public.split_knowledge(uuid, text, jsonb) to service_role;
grant execute on function public.set_split_decision(uuid, text) to service_role;
grant execute on function public.list_split_candidates() to service_role;
grant execute on function public.list_compound_check_items(integer) to service_role;
grant execute on function public.get_knowledge_split(uuid) to service_role;

insert into public.dashboard_schema_versions (app_id, migration, updated_at)
values ('knowledge-dashboard', '20261130004200_knowledge_split', now())
on conflict (app_id) do update
set migration = excluded.migration,
    updated_at = excluded.updated_at;

notify pgrst, 'reload schema';

commit;
