---
name: project-coach
description: Personal HubのProject（Supabase knowledge-db の projects / project_actions / project_milestones）を、Claudeが伴走して立ち上げ・毎週確認するスキル。「Project立ち上げたい」「〇〇をProjectにして」「Projectの週次確認」「週次レビュー」「マイホームの計画を見直して」などで使う。質問は1つずつ、計画は1つの表で提案し、書き込みは必ず承認後に行う。Inboxの振り分け（idea-inbox）や、ToDo単体の登録には使わない。
---

# Projectの伴走（立ち上げ・毎週の確認）

Projectは「自分で管理するもの」ではなく「Claudeが計画し、毎週声をかけるもの」として扱う（#364）。
本人は答える・承認する・印を付けるだけ。分解・計画・確認・見直しの提案はClaudeが担う。

## 接続と正本

- Supabase: knowledge-db / project ref `plwlxwidpqbunugfxjhp`。Supabase MCP の `execute_sql`。
- 使うテーブルは `projects`（title・outcome・target_on・status、#365 以降は kind・why）、`project_milestones`（段取り）、`project_actions`（今週の一手。本文は `content`）、
  #365 以降は `project_checkins`（確認の記録）、#366 以降は `project_metrics`（積み上げ型の指標の定義）だけ。列やテーブルがまだ無いDBでは、その部分を飛ばす。
  他のProject系テーブル（reviews・action_todos・habits・goal_requests・schedule_operations・items）には書かない。
- 確認の記録は、`project_checkins` があればそこへ（承認後に1行）、無ければ会話の報告と完了時のNotion Journalsに残す。DBに新しいテーブルは作らない。
  ```sql
  insert into public.project_checkins (project_id, checked_on, summary, proposals, decisions)
  values (<id>, '<YYYY-MM-DD>', $t$<まとめ>$t$, '<提案の配列(jsonb)>'::jsonb, $t$<決めたこと>$t$);
  ```

## 守ること

- **承認を得るまでは、projects・project_milestones・project_actions への INSERT / UPDATE を一切しない。** 振り分けや会話の合意は、書き込みの承認ではない。
- 無人実行（スケジュール）では、提案の表を出したところで止める。
- 質問は1回に1つ。本人の言葉を先に受け止めてから次へ進む。
- 期日は日本時間。今日の日付を確認してから計算する。

## 型

- **達成型**: 完了条件 → 段取り3〜6個（目安の月）→ 今週の一手1〜3個（期日付き）。段取りを1つ終えるごとに次の分解を提案する。
- **積み上げ型**（英語の上達など）: 目指す状態 → 既存データの指標 → 今の練習メニュー。`projects.kind = 'accumulate'`。
  指標は自分で記録させない。`project_metrics` に次のどれかを承認後に入れると、画面に週ごとの値が出る（集計は `project_metric_weekly`）:
  `quiz_accuracy`（カテゴリ別の正答率）・`quiz_answers`（回答数）・`speaking_sessions`（英会話練習の回数）・`knowledge_added`（カテゴリ別の登録数）・`spend`（家計簿の特定カテゴリの支出。カテゴリ必須）。
  見直しは月1回。週次の確認では指標の変化だけを伝える。
  ```sql
  insert into public.project_metrics (project_id, metric, category, label, sort_order)
  values (<id>, 'quiz_accuracy', '英語', '英語の正答率', 1), (<id>, 'speaking_sessions', null, '英会話練習', 2);
  ```

## 立ち上げ

1. 既存のProjectを読む（同じ目標があれば作り直さず、その行を更新する案にする）。
   ```sql
   select id, title, outcome, status, target_on from public.projects where status in ('active','waiting','on_hold') order by id;
   ```
2. 質問を1つずつ、5〜7問。なぜやるか／どうなったら完了か／期限／制約（お金・時間・家族）／分かっていること・いないこと。
   本人が「流れ自体が分からない」と言ったら、質問を止めて一般的な流れを表で説明してから計画に進む。
3. 1つの表で提案する: 完了条件、段取り（目安の月）、最初の週の一手（期日付き）、調べること。調べることは承認後にInboxへ入れる。
4. 承認後に書き込む。`expected` として読んだ値と一致するときだけ更新する。
   ```sql
   update public.projects set outcome = $t$<完了条件>$t$, target_on = '<YYYY-MM-DD>', updated_at = now()
   where id = <id> and outcome = $t$<読んだ値>$t$ returning id;
   ```
   段取りは `project_milestones`、一手は `project_actions`（`status='next'` は最大1件、残りは `queued`、`due_on` を入れる）へ。

## 毎週の確認

1. 前回以降に終えたAction、期日が来たAction、関係しそうなInbox（`idea_inbox` の pending）を集める。
   関係しそうなものは `semantic_neighbors('project', '<id>', array['inbox','journal','insight','knowledge','writing'], 3)`（#360）で探し、近さを根拠に添える。
2. 質問は1〜2問だけ（例: 「先週の一手はどうでしたか」）。
3. 今週の一手を1〜3個提案し、承認後にActionを作る。予定が要るものは承認時にGoogle Calendarへ作る。
4. 2週間動きがなければ「続ける・保留・やめる」を尋ねる。段取りを1つ終えたら次の段取りの分解案を出す。

## 完了

振り返りを短く書き、承認後にNotion Journals（カテゴリは内容に応じて）へ保存してから、`projects.status='completed'` にする。ナレッジ登録は別途承認を得たときだけ。
