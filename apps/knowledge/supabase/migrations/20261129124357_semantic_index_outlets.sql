-- 意味検索の索引を Writing候補・Project・未整理のInbox まで広げる（#360）。
-- 既存の検索画面・関連パネル・問いの材料・テーマノートの結果は変えない:
--   search_semantic は p_types の既定が従来の3種、related_knowledge・テーマは種類を絞っている。
--   種類を絞っていなかった list_question_materials だけ、従来の3種に絞り直す。
-- 新しい semantic_neighbors は、索引の行どうしを比べる（embedding APIは呼ばない）ので、SQLから直接使える。
begin;

alter table public.semantic_embeddings drop constraint semantic_embeddings_source_type_check;
alter table public.semantic_embeddings add constraint semantic_embeddings_source_type_check
  check (source_type in ('knowledge', 'insight', 'journal', 'writing', 'project', 'inbox'));

create or replace function public.semantic_sources()
returns table (source_type text, source_id text, title text, body text, meta text, knowledge_id uuid,
               entry_date date, archived boolean, input_text text, input_hash text)
language sql
stable
set search_path = public, pg_temp
as $$
  with rows as (
    select 'knowledge'::text as source_type,
           k.id::text as source_id,
           k.title,
           coalesce(k.explanation, '') as body,
           k.category as meta,
           k.id as knowledge_id,
           null::date as entry_date,
           k.archived,
           concat_ws(E'\n', k.title, nullif(btrim(k.explanation), ''), 'カテゴリ: ' || nullif(k.category, '')) as input_text
      from public.knowledge k
    union all
    select 'insight',
           i.id::text,
           k.title,
           i.body,
           '示唆',
           k.id,
           null::date,
           k.archived,
           concat_ws(E'\n', i.body, '元のナレッジ: ' || k.title)
      from public.knowledge_insights i
      join public.knowledge k on k.id = i.knowledge_id
    union all
    select 'journal',
           to_char(j.entry_date, 'YYYY-MM-DD'),
           to_char(j.entry_date, 'YYYY-MM-DD') || 'の日記',
           coalesce(j.summary, ''),
           nullif(array_to_string(j.themes, '・'), ''),
           null::uuid,
           j.entry_date,
           false,
           concat_ws(E'\n',
             nullif(btrim(j.summary), ''),
             nullif(btrim(j.emotion_summary), ''),
             'テーマ: ' || nullif(array_to_string(j.themes, '、'), ''),
             '登場: ' || nullif(array_to_string(j.entities, '、'), ''))
      from public.daily_journal j
    union all
    -- Writing候補。書き終えたもの（completed）は残すが、近いものを探す対象からは外す。
    select 'writing',
           w.id::text,
           w.title,
           coalesce(nullif(btrim(w.question), ''), coalesce(w.notes, '')),
           'Writing',
           null::uuid,
           null::date,
           w.status <> 'candidate',
           concat_ws(E'\n', w.title, nullif(btrim(w.question), ''), nullif(btrim(w.notes), ''))
      from public.writing_topics w
    union all
    -- Project。完了・中止したものは外す。
    select 'project',
           p.id::text,
           p.title,
           coalesce(p.outcome, ''),
           coalesce(nullif(p.theme, ''), 'Project'),
           null::uuid,
           null::date,
           p.status in ('completed', 'dropped'),
           concat_ws(E'\n', p.title, '完了条件: ' || nullif(btrim(p.outcome), ''), 'テーマ: ' || nullif(p.theme, ''))
      from public.projects p
    union all
    -- 未整理のInboxだけ。整理済み（done など）になると索引から消える（次の実行で embedding も消える）。
    select 'inbox',
           x.id::text,
           left(x.content, 80),
           x.content,
           'Inbox',
           null::uuid,
           null::date,
           false,
           x.content
      from public.idea_inbox x
     where x.status = 'pending'
  )
  select r.source_type, r.source_id, r.title, r.body, r.meta, r.knowledge_id, r.entry_date, r.archived,
         r.input_text, md5(r.input_text)
    from rows r
   where btrim(r.input_text) <> '';
$$;

-- 問いの材料は従来どおりナレッジ・示唆・日記だけ（新しい種類を混ぜない）。
create or replace function public.list_question_materials(p_group_id bigint, p_model text, p_per_type integer default 8)
returns table (source_type text, source_id text, title text, body text, meta text, knowledge_id uuid, entry_date date, similarity double precision)
language plpgsql
stable
set search_path = public, extensions, pg_temp
as $$
begin
  if p_per_type is null or p_per_type < 1 or p_per_type > 30 then
    raise exception 'per_type must be between 1 and 30' using errcode = '22023';
  end if;

  return query
  with question as (
    select q.embedding
      from public.question_embeddings q
      join public.insight_groups g on g.id = q.group_id
     where q.group_id = p_group_id
       and q.model = p_model
       and q.input_hash = encode(sha256(convert_to(g.guiding_question, 'UTF8')), 'hex')
  ), ranked as (
    select s.source_type, s.source_id, s.title, s.body, s.meta, s.knowledge_id, s.entry_date,
           1 - (e.embedding <=> question.embedding) as similarity,
           row_number() over (partition by s.source_type order by e.embedding <=> question.embedding) as rank
      from question
      cross join public.semantic_embeddings e
      join public.semantic_sources() s on s.source_type = e.source_type and s.source_id = e.source_id
     where e.model = p_model
       and e.source_type in ('knowledge', 'insight', 'journal')
       and not s.archived
       and not exists (
         select 1 from public.question_material_exclusions x
          where x.group_id = p_group_id and x.source_type = s.source_type and x.source_id = s.source_id
       )
       and not (s.source_type = 'insight' and exists (
         select 1 from public.insight_group_members m
          where m.group_id = p_group_id and m.insight_id::text = s.source_id
       ))
  )
  select r.source_type, r.source_id, r.title, r.body, r.meta, r.knowledge_id, r.entry_date, r.similarity
    from ranked r
   where r.rank <= p_per_type
   order by array_position(array['insight', 'knowledge', 'journal'], r.source_type), r.similarity desc;
end
$$;

-- 索引にある1件に近いものを、種類ごとに返す。Claude（スキル・会話）が execute_sql から呼ぶ。
-- 基準は related_knowledge と同じ（近さ0.45以上、アーカイブ・完了は除く、自分自身は除く）。
create or replace function public.semantic_neighbors(
  p_source_type text,
  p_source_id text,
  p_kinds text[] default array['knowledge', 'insight', 'journal', 'writing', 'project', 'inbox'],
  p_limit integer default 5,
  p_min_similarity double precision default 0.45
)
returns table (source_type text, source_id text, title text, body text, meta text, knowledge_id uuid,
               entry_date date, similarity double precision)
language plpgsql
stable
set search_path = public, extensions, pg_temp
as $$
begin
  if p_limit is null or p_limit < 1 or p_limit > 20 then
    raise exception 'limit must be between 1 and 20' using errcode = '22023';
  end if;
  if p_min_similarity is null or p_min_similarity < 0 or p_min_similarity > 1 then
    raise exception 'min_similarity must be between 0 and 1' using errcode = '22023';
  end if;

  return query
  with origin as (
    select e.embedding, e.model
      from public.semantic_embeddings e
     where e.source_type = p_source_type and e.source_id = p_source_id
  ), ranked as (
    select s.source_type, s.source_id, s.title, s.body, s.meta, s.knowledge_id, s.entry_date,
           1 - (e.embedding <=> origin.embedding) as similarity,
           row_number() over (partition by s.source_type order by e.embedding <=> origin.embedding) as rank
      from origin
      cross join public.semantic_embeddings e
      join public.semantic_sources() s on s.source_type = e.source_type and s.source_id = e.source_id
     where e.model = origin.model
       and e.source_type = any(coalesce(p_kinds, array['knowledge', 'insight', 'journal', 'writing', 'project', 'inbox']))
       and not s.archived
       and not (e.source_type = p_source_type and e.source_id = p_source_id)
       -- 示唆から元のナレッジ（とその逆）は近くて当然なので、同じナレッジに属するものは返さない
       and not (s.knowledge_id is not null and s.knowledge_id = (
         select o.knowledge_id from public.semantic_sources() o where o.source_type = p_source_type and o.source_id = p_source_id))
  )
  select r.source_type, r.source_id, r.title, r.body, r.meta, r.knowledge_id, r.entry_date, r.similarity
    from ranked r
   where r.rank <= p_limit and r.similarity >= p_min_similarity
   order by array_position(array['knowledge', 'insight', 'journal', 'writing', 'project', 'inbox'], r.source_type), r.similarity desc;
end
$$;

revoke all on function public.semantic_neighbors(text, text, text[], integer, double precision) from public, anon, authenticated;
grant execute on function public.semantic_neighbors(text, text, text[], integer, double precision) to service_role;
commit;
