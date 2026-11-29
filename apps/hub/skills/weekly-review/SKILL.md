---
name: weekly-review
description: 週に1回、その週のInbox・示唆・日記・よく間違えたナレッジ・Projectの動きをまとめ、問いの候補・Writing壁打ちの題材・各Projectの今週の一手を1つの表で提案するスキル（Supabase knowledge-db）。「週次まとめ」「今週のまとめ」「週次レビュー」「今週どうだった」などのリクエストと、日曜夜の定期実行から使う。提案は承認された番号だけ実行する。Inboxの振り分け（idea-inbox）・クイズ（knowledge-quiz）の代わりには使わない。
---

# 週次まとめ（#362）

使われるのは「向こうから来る」ものだけ、という前提で作ったスキル。本人は表を見て、直したい番号・実行する番号を返すだけで済むようにする。

## 接続

- Supabase: knowledge-db / project ref `plwlxwidpqbunugfxjhp`。Supabase MCP の `execute_sql`。
- 近いものを探すときは `semantic_neighbors(p_source_type, p_source_id, p_kinds, p_limit)`（#360）を使う。
  embeddingがまだ無い項目（今週入ったばかりのもの）は結果が空になるので、その項目は「つながり」を空欄にする。

## 守ること

- **承認を得るまでは、どのテーブルにも INSERT / UPDATE しない。ナレッジ登録・Inbox登録・Action作成・予定作成も同じ。**
- 無人の定期実行では、提案の表を出したところで止める（実行はしない）。
- 1回のレポートで本人の返事が1往復で済むよう、提案には番号を振り、既定の扱い（実行する／しない）を書いておく。
- 期間は日本時間の月曜0時〜実行時点。今日の日付を確認してから計算する。

## 手順

### 1. 今週の動きを読む

```sql
select 'inbox' as kind, id::text, left(content, 120) as text, created_at from public.idea_inbox
 where created_at >= date_trunc('week', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo'
union all
select 'insight', i.id::text, left(i.body, 120), i.created_at from public.knowledge_insights i
 where i.created_at >= date_trunc('week', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo'
union all
select 'journal', to_char(j.entry_date, 'YYYY-MM-DD'), left(j.summary, 120), j.entry_date::timestamptz from public.daily_journal j
 where j.entry_date >= (date_trunc('week', now() at time zone 'Asia/Tokyo'))::date
order by 1, 4;
```

よく間違えたナレッジは `quiz_log` から今週の採点が低いもの（上位5件）を見る。列は実行前に `information_schema.columns` で確かめる。

### 2. つながりを探す

今週の Inbox・示唆・日記それぞれについて、`semantic_neighbors(<種類>, <id>, array['writing','project','insight','journal'], 3)` を呼び、
Writing候補・Project・過去の示唆や日記で近いものを拾う。近さと、何に近いかを1行の根拠にする。

### 3. Projectの今週

進行中のProject（`projects.status = 'active'`）ごとに、先週終えたAction・期日が来たAction・2週間動きがないかを見る。
今週の一手の考え方は `project-coach` スキル（#364）の「毎週の確認」と同じ。ここでは提案だけを表に入れる。

### 4. 提案の表を1つ出す

| # | 種類 | 提案 | 根拠 | 既定 |
|---|---|---|---|---|
| 1 | 問いの候補 | 「…」を問いにする | 今週の日記と示唆2件が近い（0.6） | 実行しない |
| 2 | Writing題材 | Writing候補29で壁打ちする | Inbox #305 が近い | 実行しない |
| 3 | Project | マイホーム: 「見に行く3件を選ぶ」（期日12/6） | 段取り②の最初 | 実行する |

最後に「実行する番号・やめる番号・直したい番号を返してください」とだけ書く。

### 5. 承認された番号だけ実行する

- 問い → `route_inbox_item` の `question` か、Knowledgeの問い作成の既存経路
- Writing題材 → その場で壁打ちを始める（エッセイはNotion Journalsのカテゴリ「ミニエッセイ」に、承認後保存）
- Project → `project-coach` の書き込み手順（読んだ値との一致を条件にする）
- ナレッジ登録が必要になったら、knowledge-db スキルの手順で登録案を見せ、別途承認を得る
