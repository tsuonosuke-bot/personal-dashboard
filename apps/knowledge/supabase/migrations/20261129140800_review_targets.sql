-- Pin what each card asks. Until now every generation picked "an aspect not asked
-- yet", so one card was quizzed from a different angle each time and its single
-- schedule mixed unrelated recalls. review_targets keeps, per card, the one thing
-- to ask (target) and its answer. The AI proposes it on the first generation; the
-- owner can rewrite it, and can leave a standing instruction for how to ask.
--
-- It is a table of its own, not knowledge columns, so that saving a target does not
-- bump knowledge.content_version (which would expire the card's queued question).
-- An AI target belongs to the content it was made from (knowledge_content_key: a hash
-- of the text fields only). content_version cannot be used for this: it also goes up
-- on every recorded answer (mastery / next_review_on are in its trigger), which would
-- drop the target after each review. After the card's text is edited,
-- get_review_targets stops returning the AI target and the next generation makes a
-- new one. A target the owner wrote is kept across edits; the instruction always is.
--
-- compound / compound_content_key record the AI's judgement that a card holds
-- several independent facts (a candidate to split), and split_decision the owner's
-- answer. They are read by the split candidates list.
--
-- withdraw_review_answer lets the owner take back an answer to a question that did
-- not ask what was meant, while it still waits for grading: nothing is recorded and
-- the schedule does not move. pick_review_generation_item picks one card for the
-- immediate re-generation after such a fix.
begin;

-- The card's text as asked about. Changes only when the owner edits the text, unlike
-- content_version, which recording an answer also bumps.
create or replace function public.knowledge_content_key(p_knowledge public.knowledge)
returns text
language sql
immutable
set search_path to 'public', 'pg_temp'
as $$
  select md5(concat_ws(
    chr(31),
    p_knowledge.title,
    coalesce(p_knowledge.explanation, ''),
    p_knowledge.category,
    p_knowledge.knowledge_kind,
    coalesce(p_knowledge.source_note, ''),
    coalesce(p_knowledge.claim_evidence, '')
  ));
$$;

create table if not exists public.review_targets (
  knowledge_id uuid primary key references public.knowledge(id) on delete cascade,
  target text check (target is null or char_length(btrim(target)) between 1 and 300),
  answer text check (answer is null or char_length(btrim(answer)) between 1 and 500),
  answer_kind text check (answer_kind is null or answer_kind in ('short', 'explain')),
  target_source text check (target_source is null or target_source in ('ai', 'user')),
  target_content_key text,
  instruction text check (instruction is null or char_length(btrim(instruction)) between 1 and 1000),
  instruction_updated_at timestamptz,
  compound boolean,
  compound_content_key text,
  split_decision text check (split_decision is null or split_decision in ('split', 'keep')),
  updated_at timestamptz not null default now(),
  constraint review_targets_target_shape check (
    (target is null) = (answer is null)
    and (target is null) = (answer_kind is null)
    and (target is null) = (target_source is null)
    and (target is null) = (target_content_key is null)
  )
);

comment on table public.review_targets is
  'Per card: the one thing its review questions ask (target/answer), the owner''s standing instruction for asking it, and the split judgement.';

alter table public.review_targets enable row level security;
revoke all on table public.review_targets from public, anon, authenticated;
grant select, insert, update, delete on table public.review_targets to service_role;

-- What generation should use. An AI target made from an older content_version is
-- returned as null (the card was edited, so make a new one); an owner's target is kept.
create or replace function public.get_review_targets(p_knowledge_ids uuid[])
returns table(
  knowledge_id uuid,
  target text,
  answer text,
  answer_kind text,
  target_source text,
  instruction text
)
language sql
stable
set search_path to 'public', 'pg_temp'
as $$
  select
    t.knowledge_id,
    case when t.is_current then t.target end,
    case when t.is_current then t.answer end,
    case when t.is_current then t.answer_kind end,
    case when t.is_current then t.target_source end,
    t.instruction
  from (
    select r.*, (r.target_source = 'user' or r.target_content_key = public.knowledge_content_key(k)) as is_current
    from public.review_targets r
    join public.knowledge k on k.id = r.knowledge_id
    where r.knowledge_id = any(coalesce(p_knowledge_ids, '{}'))
  ) t
  where t.is_current or t.instruction is not null;
$$;

-- Store targets the AI proposed. A target is only written for the content_version
-- it was made from, only when the question that asked it is the one actually in the
-- queue for the card (enqueue skips a card that already has a question, so a
-- concurrent generation must not pin a target its question did not ask), and never
-- over the owner's target or a current AI target (so a late batch result cannot
-- replace one already in use). compound is the AI's judgement for that version and
-- is written whenever the version matches.
create or replace function public.save_review_targets(p_items jsonb)
returns integer
language plpgsql
set search_path to 'public', 'pg_temp'
as $$
declare
  item record;
  v_saved integer := 0;
  v_rows integer;
  v_key text;
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) > 30 then
    raise exception 'p_items must be an array of at most 30 items' using errcode = '22023';
  end if;

  for item in
    select * from jsonb_to_recordset(p_items) as parsed(
      knowledge_id uuid,
      content_version bigint,
      target text,
      answer text,
      answer_kind text,
      compound boolean,
      question text
    )
  loop
    -- The generation read the card at item.content_version; a later edit or answer
    -- makes the result stale for this run, so skip it (the next generation retries).
    select public.knowledge_content_key(k) into v_key
    from public.knowledge k
    where k.id = item.knowledge_id and k.archived = false and k.content_version = item.content_version;
    continue when v_key is null;

    insert into public.review_targets as r (knowledge_id) values (item.knowledge_id)
    on conflict (knowledge_id) do nothing;

    if nullif(btrim(coalesce(item.target, '')), '') is not null
      and nullif(btrim(coalesce(item.answer, '')), '') is not null
      and item.answer_kind in ('short', 'explain')
      and exists (
        select 1 from public.review_queue q
        where q.knowledge_id = item.knowledge_id
          and q.content_version = item.content_version
          and q.status in ('ready', 'answered', 'grading', 'graded')
          and q.question = btrim(coalesce(item.question, ''))
      ) then
      update public.review_targets r
      set target = btrim(item.target),
          answer = btrim(item.answer),
          answer_kind = item.answer_kind,
          target_source = 'ai',
          target_content_key = v_key,
          updated_at = now()
      where r.knowledge_id = item.knowledge_id
        and r.target_source is distinct from 'user'
        and (r.target is null or r.target_content_key is distinct from v_key);
      get diagnostics v_rows = row_count;
      v_saved := v_saved + v_rows;
    end if;

    if item.compound is not null then
      update public.review_targets r
      set compound = item.compound,
          compound_content_key = v_key,
          updated_at = now()
      where r.knowledge_id = item.knowledge_id;
    end if;
  end loop;
  return v_saved;
end
$$;

-- The owner's fix. p_target_action says what happens to the target:
--   'keep'  leaves it as it is (an AI target stays an AI target),
--   'set'   stores p_target/p_answer as the owner's own (kept across later edits),
--   'clear' removes it so the next generation proposes a new one (following the instruction).
-- A target the owner writes takes p_answer_kind, or a kind guessed from the answer's
-- length; it never inherits the kind of the target it replaces.
-- p_replace_instruction says whether the instruction is replaced by p_instruction
-- (null or blank removes it) or left as it is. Returns the stored row.
-- PT404 makes PostgREST answer 404 for an archived or missing card.
create or replace function public.set_review_target(
  p_knowledge_id uuid,
  p_target_action text,
  p_target text,
  p_answer text,
  p_answer_kind text,
  p_instruction text,
  p_replace_instruction boolean
)
returns public.review_targets
language plpgsql
set search_path to 'public', 'pg_temp'
as $$
declare
  v_target text := nullif(btrim(coalesce(p_target, '')), '');
  v_answer text := nullif(btrim(coalesce(p_answer, '')), '');
  v_instruction text := nullif(btrim(coalesce(p_instruction, '')), '');
  v_kind text;
  v_key text;
  v_row public.review_targets;
begin
  if p_target_action is null or p_target_action not in ('keep', 'set', 'clear') then
    raise exception 'invalid target action' using errcode = '22023';
  end if;
  if p_target_action = 'set' and (v_target is null or v_answer is null) then
    raise exception 'target and answer are required to set a target' using errcode = '22023';
  end if;
  if p_answer_kind is not null and p_answer_kind not in ('short', 'explain') then
    raise exception 'invalid answer kind' using errcode = '22023';
  end if;

  select public.knowledge_content_key(k) into v_key
  from public.knowledge k
  where k.id = p_knowledge_id and k.archived = false;
  if not found then
    raise exception 'knowledge not found' using errcode = 'PT404';
  end if;
  if p_replace_instruction is null then
    raise exception 'p_replace_instruction is required' using errcode = '22023';
  end if;

  insert into public.review_targets as r (knowledge_id) values (p_knowledge_id)
  on conflict (knowledge_id) do nothing;

  v_kind := coalesce(p_answer_kind, case when char_length(coalesce(v_answer, '')) > 40 then 'explain' else 'short' end);

  update public.review_targets r
  set target = case p_target_action when 'set' then v_target when 'clear' then null else r.target end,
      answer = case p_target_action when 'set' then v_answer when 'clear' then null else r.answer end,
      answer_kind = case p_target_action when 'set' then v_kind when 'clear' then null else r.answer_kind end,
      target_source = case p_target_action when 'set' then 'user' when 'clear' then null else r.target_source end,
      target_content_key = case p_target_action when 'set' then v_key when 'clear' then null else r.target_content_key end,
      instruction = case when p_replace_instruction then v_instruction else r.instruction end,
      instruction_updated_at = case
        when p_replace_instruction and r.instruction is distinct from v_instruction then now()
        else r.instruction_updated_at
      end,
      updated_at = now()
  where r.knowledge_id = p_knowledge_id
  returning r.* into v_row;
  return v_row;
end
$$;

-- Take back an answer that still waits for grading. Returns 'withdrawn' when it was
-- taken back, otherwise the row's status (grading / graded / ...) unchanged, or null.
create or replace function public.withdraw_review_answer(p_item_id bigint)
returns text
language plpgsql
set search_path to 'public', 'pg_temp'
as $$
declare
  v_status text;
begin
  update public.review_queue q
  set status = 'discarded', discarded_reason = 'withdrawn'
  where q.id = p_item_id and q.status = 'answered'
  returning q.status into v_status;
  if found then
    return 'withdrawn';
  end if;
  select q.status into v_status from public.review_queue q where q.id = p_item_id;
  return v_status;
end
$$;

-- One card for the immediate re-generation after the owner fixed its question. The
-- due window, the daily new-card allowance and generation holds do not apply (the
-- owner asked for it; serve_review_queue still only serves it when due). Empty when
-- the card is archived, already has a question in progress, or is in a pending batch.
create or replace function public.pick_review_generation_item(p_knowledge_id uuid)
returns table(
  id uuid,
  title text,
  explanation text,
  category text,
  tags text[],
  mastery text,
  times_asked integer,
  pool text,
  stability_hours numeric,
  relearning_stage text,
  content_version bigint
)
language sql
stable
set search_path to 'public', 'pg_temp'
as $$
  select
    k.id, k.title, k.explanation, k.category, k.tags, k.mastery, k.times_asked,
    case
      when k.relearning_stage is not null then 'R'::text
      when k.times_asked = 0 then 'B'::text
      else 'A'::text
    end,
    k.stability_hours, k.relearning_stage, k.content_version
  from public.knowledge k
  where k.id = p_knowledge_id
    and k.archived = false
    and not exists (
      select 1 from public.review_queue q
      where q.knowledge_id = k.id and q.status in ('ready', 'answered', 'grading', 'error')
    )
    and not exists (
      select 1 from public.review_ai_batches b
      where b.kind = 'generate' and b.status = 'pending'
        and b.created_at > now() - interval '25 hours'
        and k.id = any(b.knowledge_ids)
    );
$$;

revoke all on function public.knowledge_content_key(public.knowledge) from public, anon, authenticated;
revoke all on function public.get_review_targets(uuid[]) from public, anon, authenticated;
revoke all on function public.save_review_targets(jsonb) from public, anon, authenticated;
revoke all on function public.set_review_target(uuid, text, text, text, text, text, boolean) from public, anon, authenticated;
revoke all on function public.withdraw_review_answer(bigint) from public, anon, authenticated;
revoke all on function public.pick_review_generation_item(uuid) from public, anon, authenticated;
grant execute on function public.knowledge_content_key(public.knowledge) to service_role;
grant execute on function public.get_review_targets(uuid[]) to service_role;
grant execute on function public.save_review_targets(jsonb) to service_role;
grant execute on function public.set_review_target(uuid, text, text, text, text, text, boolean) to service_role;
grant execute on function public.withdraw_review_answer(bigint) to service_role;
grant execute on function public.pick_review_generation_item(uuid) to service_role;

insert into public.dashboard_schema_versions (app_id, migration, updated_at)
values ('knowledge-dashboard', '20261129140800_review_targets', now())
on conflict (app_id) do update
set migration = excluded.migration,
    updated_at = excluded.updated_at;

notify pgrst, 'reload schema';

commit;
