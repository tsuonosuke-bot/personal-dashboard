-- ホームの「今日の再会」（#361）。蓄積した示唆・ナレッジ・日記から、1日1件を選ぶ。
-- 起点は前日の日記。無い日は、embeddingの付いた最近の未整理Inbox。どちらも無ければ0行（欄ごと出さない）。
-- 起点に近い（0.45以上）・30日以上前のものを上位7件まで取り、日付で順に回すので、同じものが続けて出にくい。
-- 読み取りだけ。出題・採点・復習予定には触れない。semantic_neighbors（#360）が前提。
begin;

create or replace function public.home_reunion(p_today date)
returns table (source_type text, source_id text, title text, body text, knowledge_id uuid, entry_date date,
               similarity double precision, anchor_type text, anchor_id text, anchor_label text)
language plpgsql
stable
set search_path = public, extensions, pg_temp
as $$
declare
  v_anchor_type text;
  v_anchor_id text;
  v_anchor_label text;
begin
  if p_today is null then
    raise exception 'today is required' using errcode = '22023';
  end if;

  select 'journal', e.source_id, left(coalesce(nullif(btrim(j.summary), ''), e.source_id || 'の日記'), 40)
    into v_anchor_type, v_anchor_id, v_anchor_label
    from public.semantic_embeddings e
    join public.daily_journal j on to_char(j.entry_date, 'YYYY-MM-DD') = e.source_id
   where e.source_type = 'journal' and j.entry_date = p_today - 1;

  if v_anchor_id is null then
    select 'inbox', e.source_id, left(x.content, 40)
      into v_anchor_type, v_anchor_id, v_anchor_label
      from public.semantic_embeddings e
      join public.idea_inbox x on x.id::text = e.source_id and x.status = 'pending'
     where e.source_type = 'inbox'
     order by x.created_at desc
     limit 1;
  end if;

  if v_anchor_id is null then
    return;
  end if;

  return query
  with candidates as (
    select n.*, row_number() over (order by n.similarity desc) as rn, count(*) over () as total
      from public.semantic_neighbors(v_anchor_type, v_anchor_id, array['knowledge', 'insight', 'journal'], 7) n
      left join public.knowledge k on n.source_type = 'knowledge' and k.id = n.knowledge_id
      left join public.knowledge_insights i on n.source_type = 'insight' and i.id::text = n.source_id
     where case n.source_type
             when 'journal' then n.entry_date <= p_today - 30
             when 'knowledge' then k.created_at <= (p_today - 30)::timestamptz
             when 'insight' then i.created_at <= (p_today - 30)::timestamptz
           end
  )
  select c.source_type, c.source_id, c.title, c.body, c.knowledge_id, c.entry_date, c.similarity,
         v_anchor_type, v_anchor_id, v_anchor_label
    from candidates c
   where c.rn = 1 + ((p_today - date '2026-01-01') % c.total);
end
$$;

revoke all on function public.home_reunion(date) from public, anon, authenticated;
grant execute on function public.home_reunion(date) to service_role;
commit;
