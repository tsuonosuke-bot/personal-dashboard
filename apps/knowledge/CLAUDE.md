共通の開発・マイグレーション・環境変数の手順は [OPERATIONS.md](../../OPERATIONS.md) を参照。

# CLAUDE.md

Supabase のナレッジDB（学習カード + クイズ履歴）を自分専用で管理する
ダッシュボード。Vite + React + TypeScript、グラフは recharts。
ブラウザはSupabaseへ直接接続せず、認証済みのCloudflare Pages Functions APIを使う。
ナレッジの追加・編集・アーカイブ・復元を行える。復習とは独立した英会話練習も記録する。

## コマンド

```bash
npm install
npm run dev        # UIのみのVite開発サーバー（APIなし）
npm run dev:pages  # ビルド + Functions込み (http://localhost:8788)
npm run build      # tsc -b + vite build
npm run typecheck  # 型チェックのみ
npm run preview    # ビルド結果のプレビュー（Functionsなし）
npm test           # ロジック、API、認証、入力・応答検証
```

変更後は最低限 `npm run typecheck` を通すこと。ビルドまで通せるとなお良い。

## 実行時の環境変数

ローカルでは `.dev.vars.example` を `.dev.vars` へコピーする。
`.dev.vars` はgitignore済みで、実値をコミットしない。

- `DASHBOARD_PASSWORD`（Basic認証時に必要、ASCII）
- `DASHBOARD_USER`（任意、既定 admin）
- `AUTH_MODE`（任意、`basic`（既定）または `access`）
- `TEAM_DOMAIN` / `POLICY_AUD`（Access時に必要）
- `SSO_SHARED_SECRET` / `SESSION_TTL_DAYS`（SSO引き継ぎとセッション。詳細はREADMEの「閲覧制限」）
- `HUB_SERVICE_TOKEN`（Hubからの読取専用API用。詳細はREADMEの「閲覧制限」）
- `SUPABASE_URL`（必須）
- `SUPABASE_SECRET_KEY`（必須、CloudflareではSecretとして保存）
- `ANTHROPIC_API_KEY`（必須、復習クイズの出題・採点に使用。CloudflareではSecretとして保存）
- `REVIEW_BATCH_TOKEN`（任意、32文字以上。pg_cronから生成・採点・embeddingバッチを呼ぶ合言葉。SupabaseのVault `review_batch_token` と同じ値。
  未設定なら定期実行は届かず、画面からの手動実行だけになる）
- `VOYAGE_API_KEY`（任意、意味検索のembeddingに使用。CloudflareではSecretとして保存。未設定ならembeddingバッチは見送り、検索は503）

Secret keyはRLSを迂回するサーバー専用キー。`VITE_` 接頭辞を付けたり、ブラウザ、
ソース、ログへ出したりしてはいけない。実値がない環境でも型チェックとビルドは可能。
実データ確認が必要な作業では判断を仰ぐこと。ANTHROPIC_API_KEY・VOYAGE_API_KEYも同様にサーバー専用。

## DBスキーマ（実データに基づく事実）

Supabase project ref: `plwlxwidpqbunugfxjhp`

### `knowledge`

- `id` はuuid文字列
- `mastery` は `未学習` / `学習中` / `習得中` / `定着` の4種。この語彙を変えない
- 他: `title`, `explanation`, `category`, `tags`, `accuracy`,
  `knowledge_kind`（`未分類` / `事実` / `著者の主張` / `自分のメモ`。既存行は未分類。DBのCHECK制約とAPI検証の両方で他の値を拒否）、
  `source_note`（出典元）、`claim_evidence`（`著者の主張`の根拠データ。5000文字まで）、
  `next_review_on`, `next_review_at`, `stability_hours`, `relearning_stage`, `relearning_quality`, `relearning_penalized`,
  `last_reviewed_at`, `scheduled_from_at`, `archived`, `created_at`, `content_version`, `priority`, `base_interval_days`
- `priority` は `最高` / `高` / `中` / `低` / `最低`。同じ期限内の出題順と、正解・不正解を問わず全ての次回間隔
  （`review_priority_factor`: 0.5 / 1 / 1.5 / 2 / 3倍。再学習の段階別時刻と四択正解後の24時間にも掛ける）に使う。`stability_hours` には掛けない
- `scheduled_from_at` は `record_answer` が次回時刻を計算した時刻。優先度だけの編集はトリガー
  （`reschedule_knowledge_for_priority`）がここから次回時刻を再計算する。同じ編集で日付を指定した場合は再計算しない。再学習中は最後の再学習の段階別時刻から計算する
- `next_review_at` が時刻を含む正本。`next_review_on` と日単位の列は互換表示用
- `stability_hours` は保持型の定着間隔、`relearning_stage` は `recognition` / `recall`
- 通常一覧は `archived = false`、アーカイブ一覧は `archived = true` が対象

### `review_queue`（問題キュー＝回答キュー）

- 1行が1問。`ready`（出題待ち）→ `answered`（採点待ち）→ `grading` → `graded`。採点の失敗が
  `review_grading_max_attempts()`（3回）に達したら `error`。カードの編集・アーカイブ・別経路の回答で古くなった問題は `discarded`
- 進行中（ready / answered / grading / error）の問題は1カードにつき1件まで（部分一意インデックス）
- 四択は `choices`・`correct_choice`・出題時に作った講評 `prepared_explanation` を持つ。正解はブラウザへ返さない
- 全形式で出題時に作った想定解 `expected_answer` を持つ。生成時に問題文への漏れを照合し（60文字以下の想定解だけ。
  四択は正解の選択肢）、回答を受け付けた後にだけ返して答え合わせに使う。出題（serve）では返さない
- おかしな問題は画面の「問いを直す」で取り下げる（`discard_review_question`、`discarded_reason = 'reported'`。下の `review_targets` を参照）。
  記録も予定の変更もせず、その場で作り直す
- 生成は `pick_review_generation_candidates_ahead`（期限到来または30分以内（定期実行は90分以内）、新規は1日10件の枠をキュー内と結果待ちの生成バッチの新規分も含めて数える。
  旧名の `pick_review_generation_candidates` は引数2つのまま残し、30分でこれを呼ぶ）
  → AI → `enqueue_review_questions`（`ready` が `review_queue_limit()`＝200件に達したら追加しない）
- AIには直近2回のメモ（`past_notes`）と、そのカードで問う対象（`pinned_target`、`review_targets`）・出題の指示（`user_instruction`）を項目ごとに渡す。
  1枚のカードで問うのは1つの対象だけで、毎回同じ対象を問う（間隔反復が同じ想起を測るため）。前回と違う論点を選ばせない。
  メモは手がかりを足す参考にだけ使う。対象がまだないカードは、AIが本文の中心を1つ選んで `target`・`target_answer`・`answer_kind` で返し、
  採用した問題の分を `save_review_targets` で保存する。AIは各カードが独立した事実を複数含むか（`compound`）も毎回返す
- 形式（`allowedFormats`）は思い出す難しさだけを上げ、答える中身は変えない: 四択（未学習・定着前・再学習の再認）→ 一問一答（再学習の想起・学習中）→
  対象の答えの種類（`answer_kind`）が short なら一問一答、explain なら記述説明（学習中でも explain なら記述説明）。産出は語学（英語・単語）だけ。
  対象がまだなければ一問一答・記述説明からAIに選ばせる
- 出題は `serve_review_queue`。期限が来た `ready` だけを、再学習（失敗度・優先度・正答率・期限の順）→ 期限到来 → 新規の順に
  返し、古い問題は先に破棄する。1回分のうち通常の期限到来が5件以上あれば少なくとも5件は通常の問題にする
- 旧方式の日次固定キュー（`daily_review_queues` / `daily_review_queue_items` / `pick_daily_review_queue`）は
  `20261004150000_drop_daily_review_queue.sql` で削除する（所有者が適用。旧スキル関数の削除後）。今日の数字（今日の回答・残り・
  期限超過・新規の保留）はトップのパネルのために `get_daily_review_status`（`GET /api/review/queue`）で残す。Hubは問題キューの状態（`GET /api/review-queue/status`）を読む
- 回答は `submit_review_answer`。採点は `claim_review_answers` → AI → `record_review_grade`。失敗は `release_review_answer`。
  採点中のまま10分経った回答は `claim_review_answers` が採点待ちへ戻す。ただし結果待ちの採点バッチ（`review_ai_batches`）に
  入っている回答は戻さない（25時間を過ぎたバッチは期限切れとして戻す）
- `record_review_grade` は回答時刻を `record_answer(..., p_answered_at)` に渡し、予定の起点・`quiz_log.created_at`・`asked_on` を
  回答時刻にする。別経路でより新しく回答済みのカードへの古い回答は記録せず `discarded` にする
- `review_batch_runs` はバッチの実行記録。`begin_review_batch` が同じ種類の同時実行を防ぐ（15分で打ち切り扱い）。
  生成はAIの呼び出しかDBで失敗したときだけ `failed`。AIが応答して一部（全部でも）のカードが条件を満たさなかっただけなら
  `succeeded` で、件数を `failed`、理由の例を `note` に残す
- バッチの健康状態は `get_review_batch_health()`（`GET /api/status` の `reviewBatches`）。`status = failed` をバッチ全体の失敗（AI・DB・打ち切り）、
  `succeeded` で `failed > 0` を一部のカードだけの失敗として分け、前者が3回続く、または最後の成功（見送りを含む）から生成3時間・採点2時間
  空く、またはpg_cronのジョブが止まる・失敗する・2時間動かないと `alerts` に出る。しきい値は `functions/_shared/reviewBatchHealth.ts`。
  Hubのトップと `/status/` がこれを表示する。

### `review_ai_batches`（Message Batches APIで依頼中のAI処理）

- 定期実行（`schedule`）の生成・採点は、AIへの依頼をMessage Batches API（料金が半額）で送り、結果を次以降の実行で回収する。
  終わったバッチはどの実行（手動・`after_grade` を含む）でも回収する。画面からの手動実行（`manual`）・採点直後の再学習分（`after_grade`）と、
  定期実行でも再学習中（pool `R`、q0の次は10分後）のカードの生成は、待たせないようその場でAIを呼ぶ
- 1行が送信した1バッチ。`kind`（`generate` / `grade`）、`provider_batch_id`（AnthropicのバッチID）、`status`（`pending` → `collected` / `failed`）、
  回収に要るもの（`payload`: 生成は候補と過去のメモ、採点は回答とナレッジ）、`knowledge_ids`（生成の候補）、`item_ids`（採点の `review_queue.id`）
- `register_review_ai_batch` で記録し（記録に失敗したらバッチを取り消す）、`list_pending_review_ai_batches` で結果待ちを読み、
  `finish_review_ai_batch` で閉じる（`pending` のものだけ。二重の回収を防ぐ）。閉じた行は30日で消す
- 結果待ちの生成バッチ（25時間以内）に入っているカードは、`pick_review_generation_candidates_ahead` がLIMITの前に候補から除き、
  新規カードは1日の枠に数える。アプリは結果待ちの件数だけ `p_limit` を減らす。定期実行の依頼は `p_lookahead_minutes` を90分にする
  （問題が届くのが次の回以降になるため。手動などその場の生成は従来どおり30分）。採点の回答は採点中のまま押さえる
- 回収した結果は通常の呼び出しと同じ検証を通す。条件を満たさない問題の作り直しと、採点の欠落・引用不一致の再依頼は
  その場の呼び出し（通常料金）で行う。採点バッチの失敗・期限切れ（25時間）も、その場の採点で取り戻す（まだ採点中の回答だけ）。
  生成バッチの失敗・期限切れはバッチを `failed` で閉じ、そのカードは次の生成で改めて候補になる（定期実行なら同じ実行でバッチで依頼し直し、
  手動ならその場で作る）。回収したバッチの失敗で実行を `failed` にするのは定期実行だけ（手動・`after_grade` はメモに残す）
- 状態の確認や結果の取得に失敗したバッチは、期限までは結果待ちのまま残し、実行記録の `note` に理由を残す

### `review_targets`（カードごとの問う対象と出題の指示）

- 1ナレッジ1行（`knowledge_id` がPK、ナレッジ削除で連動削除）。knowledge の列にしないのは、保存で `content_version` を進めない（出題待ちの問題を古くしない）ため
- `target`（問うこと、300字まで）・`answer`（その答え、500字まで）・`answer_kind`（`short` / `explain`）・`target_source`（`ai` / `user`）・`target_content_key`（作ったときの本文の `knowledge_content_key`）は、
  すべて埋まっているか、すべて空かのどちらか（CHECK制約）
- AIの対象は作ったときの本文だけに有効で、本文（タイトル・説明・カテゴリ・種類・出典・根拠）を編集すると `get_review_targets` が返さなくなり、次の生成で選び直す。
  `content_version` では判定しない（回答の記録で mastery・next_review_on が変わるたびに進むため）。自分で書いた対象（`user`）は編集後も残す
- `instruction`（出題の指示、1000字まで）は編集しても消さない。`compound` / `compound_content_key` はAIの「独立した事実を複数含む」判定、`split_decision` は分割するかの自分の判断（分割候補で使う）
- `save_review_targets` はAIの提案を、版が一致し、自分で書いた対象も今の版のAIの対象もないときだけ保存する（遅れて届いたバッチ結果で置き換えない）
- `set_review_target(p_knowledge_id, p_target_action, p_target, p_answer, p_answer_kind, p_instruction)`: `keep`（対象はそのまま）・`set`（自分の対象にする）・`clear`（外してAIに選び直させる）。指示は毎回置き換える
- 問いを直す（`POST /api/review-queue/fix`）: 設定を先に保存し、出題中（`ready`）なら `discard_review_question`、採点待ち（`answered`）で `withdraw` なら
  `withdraw_review_answer`（`discarded_reason = 'withdrawn'`、記録も予定の変更もしない。採点が始まっていたら変えない）で取り下げ、
  `pick_review_generation_item`（期限・新規の枠・保留を見ない1件）でその場で作り直す。採点が始まった回答は記録され、設定は次の出題から反映する
- ナレッジ詳細の「出題設定」は `GET/PUT /api/knowledge/:id/review-target`。保存しても出題待ちの問題は作り直さない

### `knowledge_splits`（独立した事実を複数含むカードの分割）

- 1行が分けたカード1枚（`child_id` がPK）。`parent_id` は分ける前の元のナレッジ、`position` は1〜10の順番。どちらもナレッジ削除で連動削除
- 元のナレッジは新しい状態を作らずにアーカイブする。出題・期限・集計の関数はすべてアーカイブ済みを外すので、スケジューラは変えない
- `split_knowledge(p_parent, p_expected_version, p_children)`: 2〜10枚を1トランザクションで作る。分けたカードは元の category・tags・priority・knowledge_kind・
  source_note・claim_evidence・learned_on を引き継ぐ新しいカード（未学習、四択から）で、最初の期限は1日ずつずらす（新規の1日の枠はそのまま効く）。
  各カードに確定した問う対象（`review_targets`、`user`）を付け、元の出題待ちの問題は `discarded_reason = 'split'` で破棄する。
  本文を編集済み（`knowledge_content_key` が違う）は `PT409`（409）、アーカイブ済み・存在しないは `PT404`（404）、分けたカードをさらに分けると 22023
- 分けた元は、分けたカードが残っている間は復元できない（トリガー `prevent_restoring_split_original`、`PT409`）。
- 分ける候補は `list_split_candidates`（今の本文で `compound = true`、`split_decision` が空、分けたカードではない）。「そのまま」は `set_split_decision(..., 'keep')`。
  未判定のカードは `list_compound_check_items` から20件ずつAIで判定し、`save_review_targets` で `compound` を保存する（`POST /api/knowledge/split-candidates`）
- API: `GET/POST /api/knowledge/split-candidates`、`GET/POST /api/knowledge/:id/split`（`action`: suggest・split・keep・undecide）。
  画面は整理ページの「分ける候補」タブ（`?view=organize&tab=split`）と、ナレッジ詳細の「元のナレッジ」「分けたカード」「このカードを分ける」

### `review_generation_holds`（問題を作れなかったカード）

- 生成した問題が条件（`generationIssue`）を満たさなければ、その項目だけを前回の問題文と理由（`previous_attempt`）を添えて
  その場で1回だけ作り直す。それでも満たさないカードを `hold_review_generation_failures` が1行に記録する
- 列: `knowledge_id`（PK、ナレッジ削除で連動削除）, `content_version`, `failure_count`（同じ版での連続回数）, `last_reason`,
  `last_question`（最後に不採用になった問題文）, `last_failed_at`, `retry_after`
- `retry_after` までは `pick_review_generation_candidates_ahead` の候補にしない。待ち時間は `review_generation_backoff`:
  1回目2時間、2回目6時間、3回目以降24時間。手動の生成でも飛ばさない
- カードを編集して `content_version` が変われば待たずに候補へ戻り、次の失敗は1回目から数える。
  `enqueue_review_questions` が問題を入れたら記録を消す
- `list_review_generation_holds` と `get_review_queue_status.generation_held` は、アーカイブ済みと失敗後に編集されたカードを数えない

### `quiz_log`

- `verdict` は `正解` / `不正解` / `部分正解` の3種
- 正答率は `正解` だけを分子とし、`部分正解` は含めない
- `format` は `一問一答` / `四択` / `記述説明` / `産出` / `ソクラテス式`。
  ダッシュボードから出題するのは `ソクラテス式` を除く4種（対話の往復が要るため）。
  `四択` を許可するCHECK制約の変更は `supabase/migrations/baseline/allow-choice-quiz-format.sql`
- 他: `knowledge_id`, `asked_on`, `quality`, `note`, `attempt_id`（旧スキル契約v1の出題nonce）、
  `was_early`、`schedule_updated`
- キュー経由の回答は `question`・`user_answer`・`correct_answer`・`explanation`・`answered_at`・`review_queue_id` も持つ。
  `confirmed_at` が空の行が「未確認の採点結果」。正解はトリガー（`quiz_log_auto_confirm_correct`）が記録時に確認済みにするので、未確認は不正解・部分正解だけになる（ダッシュボードの「見直す講評」）。既存の行と都度採点の行はこれらが空

### `knowledge_mastery_history`

- 習熟度の変更履歴。`knowledge` のINSERTと`mastery`の変更時にトリガー
  （`log_knowledge_mastery_change`、SECURITY DEFINER）が1行追記する
- `is_baseline = true` は記録開始時点（2026-09-23のマイグレーション）の状態。それ以前の推移は存在しない
- 他: `knowledge_id`, `from_mastery`, `to_mastery`, `changed_at`。アプリからは読み取りのみ
- ナレッジ詳細の `KnowledgeReviewHistory` はそのカードの回答を `/api/learning-log?knowledge_id=...` で10件ずつ取得する。習熟度はその欄を開いた時点から `/api/mastery-history?knowledge_id=...` で10件ずつ取得し、ページ末尾の直前1件も使って変更前の値を組み立てる。回答と手動変更を同一視せず、閲覧では確認済みにしない

### `speaking_practice_log`

- 英会話練習専用。`quiz_log`、習熟度、次回復習日を変更しない
- `practice_type` は `instant_composition` / `read_aloud`
- `rating` は `smooth` / `almost` / `retry`
- 他: `attempt_id`（冪等キー）、`session_id`, `knowledge_id`, `answer_text`,
  `repetitions`, `practiced_at`
- 音声データは保存しない
- 学習ログページの「英会話練習」タブで見返す。記録は少量なので全件を1回取得し、期間・練習の種類・評価で画面側で絞る。
  日付は日本時間。日別の回数は評価別の積み上げ棒（1軸）で、評価は青1色の濃淡（ダークは段階を反転）で表す

### `knowledge_insights`

- ナレッジごとの「自分にとってどう役立つか」の付箋（示唆）。1ナレッジに複数、本文は1〜1,000文字
- 出題・採点・定着間隔の計算には一切使わない。`pick_quiz`・`record_answer`・クイズAPIから参照しない
- 他: `id`, `knowledge_id`（ナレッジ削除で連動削除）, `body`, `created_at`, `updated_at`

### 示唆の問いグループ

- `insight_groups` は問い。必須は問い文（`guiding_question`）だけで、短い名前（`title`）は空なら
  `deriveQuestionTitle` が問い文から付ける（末尾の「？」を外し、40文字を超えたら39文字＋「…」）。
  HubのInboxの振り分け先「問い」（`route_inbox_item` の出口 `question`）も同じ規則で作る
- 問いの材料（#95）: 問い文をVoyageで `input_type: query` としてembeddingにし（`question_embeddings`、問い文のsha256が
  変わったときだけ作り直す）、`list_question_materials` が `semantic_embeddings` から種類ごとに近い順で8件ずつ返し、APIが近さ0.45未満（`MIN_MATERIAL_SIMILARITY`）を除く。
  確認はしない。合わないものは「外す」と `question_material_exclusions` に残り、その問いには二度と出ない（戻せる）。
  自分で入れた示唆（`insight_group_members`）はAIの一覧から除き、別に表示する。API は
  `GET/POST /api/insight-groups/:id/materials`（POSTは `{action: "exclude" | "restore", source_type, source_id}`）
- `insight_group_members` は `knowledge_insights.id` とグループの多対多の所属だけを保持する。示唆本文は複製しない
- グループ削除では所属だけを消し、示唆本文を残す。示唆削除では所属を連動削除する
- グループを閲覧・整理しても `quiz_log`、習熟度、次回復習時刻を更新しない
- タグ別画面は既存の `knowledge.tags` を厳密一致で集計し、タグなしも表示する。タグの一括補完は行わない

### 整理ページ（問い・示唆・タグ・ノート）

- `?view=organize&tab=questions|insights|tags|notes&question=<id>` の1ページで、問い・すべての示唆・タグ・ノートをタブで切り替える。
  旧URLの `?view=insights` は問いタブ、`?view=tags` はタグタブで開く
- 画面上でカテゴリ＝分野、タグ＝分野の中の小分類や出典、問い＝分野をまたいで示唆を束ねるもの、と使い分けを示す
- 問いの状態（`useInsightGroups`）はAppで1つだけ持ち、整理ページ・ナレッジ詳細・採点結果で共有する
- 示唆を書く欄では任意で問いを選べる。示唆を保存してから所属を追加し、所属だけ失敗したら示唆を二重登録させず、
  後から「問いに入れる」でやり直してもらう
- 既存の示唆は「問いに入れる」から既存の問いへ追加するか、その場で新しい問いを作って入れる
- 示唆には所属する問いのチップを表示し、押すと整理ページのその問いを開く
- AIまとめ（`/api/insights/analyze`）は各テーマに `guiding_question`（問い文の下書き、欠ければ空文字）を返す。
  テーマごとの「この問いとして保存」で、テーマ名と問い文を直してから問いを作り、根拠の示唆をまとめて入れる。
  まとめ結果そのものは保存しない

### ノート（問い・テーマ別、#96）

- 整理ページの「ノート」タブ（`NotesPanel`、`?view=organize&tab=notes&question=<id>` または `&theme=<タグ>`）。
  左に問いとテーマの一覧（件数つき、`GET /api/notes` → `list_note_topics`）、右に選んだノート
- テーマ＝自動タグの語彙（`knowledge_tag_vocabulary`、46個）。名前はタグそのもので、AIに名前を付けさせない。
  テーマのノートは `theme_material_keys` が決める: そのタグを自分で付けた・自動で付いた（外していない）現役のナレッジ全部、
  そのナレッジの示唆全部、タグの位置（`centroid`）に近い示唆・日記を種類ごとに8件まで（近さ0.65以上、`THEME_MIN_SIMILARITY`）。
  一覧の件数と1つのノートは同じ関数から出すので食い違わない
- 外す: テーマの示唆・日記は `theme_material_exclusions` に残り、そのテーマには二度と出ない（`POST /api/notes/theme`、
  ヘッダー `X-Dashboard-Action: knowledge-note`）。テーマのナレッジは自動タグを外して抜く（`/api/auto-tags`）。
  自分で付けたタグのナレッジは外せない（編集画面でタグを消す）。外したもの（外した自動タグを含む、`list_theme_exclusions`）から戻せる
- 問いのノートは問いの材料（#95）と自分で入れた示唆をそのまま使う。外すのも問いの材料と同じ
- 「このノートを復習」はノートのナレッジのIDを `POST /api/review-queue/serve` の `knowledge_ids`（1〜200件）で渡し、
  `serve_review_queue_filtered` が期限が来て問題ができているものだけを同じ順で返す。予定は前倒ししない。
  `serve_review_queue(integer, text[])` は knowledge-quiz スキルが引数の形を確かめるので、ID無しで呼ぶ薄い入口として残す。
  復習を終えると（「← ノートへ戻る」）そのノートへ戻る。URLには絞り込みを残さない（再読み込みすると通常の復習）

### 意味検索（`semantic_embeddings`、#45）

- ナレッジ・示唆・日記（`daily_journal`）のembeddingを1つの表に置く。キーは `(source_type, source_id)`。
  `source_type` は `knowledge` / `insight` / `journal`、`source_id` はナレッジのuuid・示唆のid・日記の日付（YYYY-MM-DD）
- 埋め込む文はDB関数 `semantic_sources()` が作る（ナレッジは題名・説明・カテゴリ、示唆は本文と元のナレッジ名、
  日記は要約・感情の要約・テーマ・登場するもの）。その `md5` を `input_hash` に持ち、文が変わった行・モデルが違う行・
  まだ無い行を `pick_semantic_embedding_targets` が返す。元の行が消えたembeddingもここで消す
- モデルはVoyage AIの `voyage-4`（1024次元、`_shared/voyageClient.ts` の `EMBEDDING_MODEL`）。保存する文は `input_type: document`、
  検索語は `query` で送る。モデルを変えると全件を付け直すまで検索結果が空になる
- `save_semantic_embeddings` は、選んだ後に文が変わった行を保存しない（次の実行で拾い直す）
- `search_semantic` はコサイン類似度の近い順。アーカイブ済みのナレッジとその示唆は返さない。行数が少ないのでANN索引は付けず全件を比べる
- バッチはpg_cronの `semantic-embeddings`（毎時40分、`trigger_embedding_batch()`）から `/api/embedding-batch` を呼ぶ。
  1回最大512件、Voyageへは128件ずつ。Voyageが失敗したらそこで止め、保存済みの分は残す
- 索引の拡張（#360）: Writing候補（`writing`、id）・Project（`project`、id）・未整理のInbox（`inbox`、`status='pending'` のidだけ）も
  `semantic_sources()` に入れ、同じバッチでembeddingを付ける。書き終えたWriting・完了/中止のProjectは `archived` 扱い、
  整理済みになったInboxは索引から消える。これらは検索画面・関連・問いの材料・ノートには出さない（`search_semantic` の既定と
  `list_question_materials` は従来の3種、画面の `SEMANTIC_SOURCE_TYPES` も3種のまま）。
  Claude（スキル・会話）は `semantic_neighbors(p_source_type, p_source_id, p_kinds, p_limit, p_min_similarity)` を
  `execute_sql` で呼ぶ。索引の行どうしを比べるのでembedding APIは呼ばない。種類ごとに近い順、近さ0.45以上・アーカイブと自分自身・
  同じナレッジに属するものは除く。例: `select * from semantic_neighbors('inbox', '305', array['journal','insight','writing'], 3);`
- `daily_journal.embedding` / `embedding_input` / `embedded_at` は使わない。journal-dailyスキルが `embedded_at` をNULLへ戻すので列は残す
- 自動タグ（#93）: `knowledge_auto_tags` に1枚1〜3個。語彙は `knowledge_tag_vocabulary`（46個、種カードのembeddingの平均）で固定し、
  `assign_auto_tags` がembeddingの新しくなったカードだけに付け直す（embeddingバッチの最後に呼ぶ）。英語カード・自分で付けた
  タグ・外したタグ（`removed_at`）は対象外。`knowledge.tags`（自分で付けたタグ）とは別に保存し、画面では `auto_tags` として
  合わせて表示・絞り込みする（`TagChips` が「自動」の印と外すボタンを出す）。出題（`questionGeneration`）には渡さない。
  API は `GET/POST /api/auto-tags`（POSTは `{knowledge_id, tag, action: "remove" | "restore"}`、ヘッダー `X-Dashboard-Action: auto-tag`）
- 答え合わせ画面の「関連」（#97、`RelatedKnowledgePanel`）は `GET /api/knowledge/:id/related` → `related_knowledge`。
  そのカードのembeddingに近い別のナレッジ・ほかのナレッジの示唆・問いを、種類ごとに4件まで（近さ0.45以上）返す。
  embedding APIは呼ばず、出題・採点・予定にも関わらない。回答前の問題には出さない（ヒントになるため）
- 画面は `?view=search`（`SemanticSearchView`）。検索・索引の件数・手動の「今すぐ索引を更新」

### 運用用のテーブル

- `dashboard_schema_versions`: アプリごとに最後に適用したmigrationを1行で持つ（`app_id` が主キー。このアプリは `knowledge-dashboard`）。
  migrationの末尾でupsertし、`GET /api/status` が読む。`service_role` 以外は触れない
- `knowledge_auto_tag_state`: 自動タグ（#93）を付けたときのembedding入力のハッシュ。新しく・編集されたカードだけを付け直すために使う
- `knowledge_schedule_backup_20260928`: 復習ペース調整（`20260928100000_review_pacing`）前の次回復習の控え。アプリからは使わない

### DBアクセス

Cloudflare APIはSecret keyでSupabase REST APIを呼ぶが、許可するのは次だけ。

- `GET /api/knowledge`: 明示した列。`status=active|archived|all` と制限付きページング
- `POST /api/knowledge`: 検証済みの編集可能項目だけで新規登録
- `PATCH /api/knowledge/:id`: UUIDと`content_version`で特定した1件の編集、アーカイブ、復元。
  競合時は409で止め、後勝ち上書きをしない
- `GET /api/quiz-log`: 明示した列を新しい順に制限付きページング
- `GET /api/mastery-history`: 習熟度履歴の明示した列を古い順に制限付きページング
- `GET /api/speaking-practice`: 指定期間の英会話練習履歴を新しい順に取得
- `POST /api/speaking-practice`: 検証済みの1練習を`attempt_id`で冪等記録
- `POST /api/speaking-practice/start`: 選んだ英語ナレッジ（`knowledge_ids`）ごとに、Claude APIで練習用の英語例文（4〜20語）と
  日本語訳を作って返す。アクティブな英語ナレッジ以外は400。この時点では何も記録しない
  - 不足・不正な項目だけを1回再生成し、失敗しても有効な例文が1件以上あれば部分成功（`partial`・`requested_count`・`missing_knowledge_ids`）で返す。
    画面は作れた件数で開始するか、不足IDだけを再試行するか選べる。作成済みの例文は再依頼・上書きしない
- `POST /api/inbox`: 採点結果から「あとで深掘り」したい点を`idea_inbox`へ1件登録する（`status=pending`、
  `source=knowledge-quiz`）。出典ナレッジはIDで引き直してタイトルを添え、他の列や任意内容は受け付けない
- `POST /api/grading-report`: 「採点がおかしい」の報告を問題・回答・AIの採点と講評つきで`idea_inbox`へ1件登録する
  （`status=pending`、`source=knowledge-grading-report`、1行目は「採点がおかしい: タイトル」）。専用テーブルは無く、
  あとからIdeaの未整理Inboxか`source`での絞り込みで見直す。採点結果・復習予定は変えない
- `GET /api/insight-actions?sourceType=insight|journal&sourceId=<id>`: 行動の出典をIDで1件取得する。
  示唆は `knowledge_insights` と元ナレッジのタイトル、日記は `daily_journal` の日付と要約だけを読む。
- `POST /api/insight-actions`: 行動（1〜500文字）と出典の種類・IDだけを受け付け、本文をDBから引き直して
  `idea_inbox` へ登録（`status=pending`, `source=knowledge-insight-action`）。登録時の引用（最大1,000文字）と
  出典リンク用の末尾行を残す。AI・復習・元の示唆や日記は更新しない。スキーマ変更なし。
- `GET /api/insights`: 示唆の明示した列を新しい順に制限付きページング
- `POST /api/insights`: 存在を確認したナレッジに示唆を1件追加
- `PATCH /api/insights/:id` / `DELETE /api/insights/:id`: 示唆1件の編集・削除。編集は`updated_at`で競合を検出して409
- `GET /api/insights/analyze`: 現在の入力と分析条件に一致する保存済みのまとめ、またはnullを返す。AIは呼ばない
- `POST /api/insights/analyze`: 新しい順に最大300件の示唆とナレッジ名・カテゴリから共通するテーマを返す。
  実際の入力・プロンプト・出力形式・モデル・effort・トークン上限のSHA-256をキーに `insight_analysis_cache` へ保存し、一致する結果を再利用。
  `{force:true}` の明示的な再分析だけは一致する結果があってもAIを呼ぶ。根拠IDは渡した示唆に限る。
  保存先の読取エラーではAIを呼ばず、生成後の保存失敗は結果と `saved:false` を返す（結果を失わない）
- `GET/POST /api/insight-groups`、`PATCH/DELETE /api/insight-groups/:id`: 手動で問いグループを取得・作成・編集・削除する。編集・削除は `updated_at` で競合を検出する
- `GET/POST/DELETE /api/insight-group-members`: 示唆ID単位の所属を取得・追加・解除する。示唆本文には触れない
- `GET /api/review-queue/status`: 出題待ち・採点待ち・採点エラー・未確認・生成を保留中（`generation_held`）の件数、
  上限到達、直近のバッチ結果
- `GET /api/review-queue/generation-holds`: 問題を作れず保留中のカード（タイトル・理由・最後の問題文・次の挑戦時刻）
- `POST /api/review-queue/serve`: 期限が来た出題待ちの問題を優先度順に返す（`limit`、`categories`、ノートの復習なら `knowledge_ids`）。正解は返さない
- `POST /api/review-queue/answer`: 回答を受け付け、想定解を返す。四択と無回答はAIを呼ばずにその場で記録して結果も返し、
  それ以外は採点待ち
- `POST /api/review-queue/retry`: 採点エラーの回答を採点待ちへ戻す
- `POST /api/review-queue/discard`: 出題待ちのおかしな問題を取り下げる
- `POST /api/review-queue/confirm`: 採点結果（`quiz_log_ids`、1〜200件）を確認済みにする。
  `{ confirmed, confirmedIds }` を返す。`confirmed` はRPCの新規更新数、`confirmedIds` はRPC後のDB読取で
  確認済みと検証できた要求ID（他画面で確認されたものも含む）。件数だけで要求全件の成功とみなさない
- `GET /api/review-queue/pending`: 採点待ち・採点中・採点エラーの回答を新しい順に最大200件返す（正解の選択肢は返さない）
- `GET /api/status`: 接続先ホスト、適用済みmigration（`dashboard_schema_versions`）、認証方式、生成・採点バッチの状態
- `GET /api/export`: `knowledge` / `quiz_log` / `speaking_practice_log` を全件、明示した列でJSONにして返す（`knowledge-export.v1`、読み取り専用）
- `POST /api/review-batch/generate` / `grade`: 生成・採点バッチ。pg_cronからは `X-Review-Batch-Token`、画面からは
  同一オリジンと `X-Dashboard-Action: review-queue` で受け付ける。`AUTH_MODE=basic` の定期実行用トークンで
  Basic認証を省けるのは、合言葉が一致したこの2つと `/api/embedding-batch` のPOSTだけ。
  SSOセッションとHubサービストークンの認証範囲はREADMEの「閲覧制限」に従う。生成はキューが上限なら、採点は採点待ちがなければAIを呼ばない。採点で再学習に入った回答があれば、
  再学習分だけを続けて生成する（`after_grade`）。定期実行はBatches APIで依頼し、終わったバッチを次以降の実行で回収する（`review_ai_batches`）
- `POST /api/semantic-search`: 検索語（500文字以内）・種類・件数（1〜50、既定20）を受け取り、検索語だけをVoyageへ送って
  `search_semantic` の結果を返す。検索語をURLやログに残さないようPOSTにし、同一オリジンと `X-Dashboard-Action: semantic-search` を要求する
- `GET /api/notes`: 問いとテーマの一覧と件数。`GET/POST /api/notes/theme`: テーマのノートと、示唆・日記を外す・戻す
- `GET /api/semantic-search/status`: 種類ごとの対象数・今の文とモデルでembedding済みの数・最終更新、キーの設定有無
- `POST /api/embedding-batch`: embeddingバッチ。pg_cronからは `X-Review-Batch-Token`、画面からは同一オリジンと
  `X-Dashboard-Action: semantic-search` で受け付ける。Voyageへは `semantic_sources()` の文を送る（日記の要約を含む）
- 出題・採点のプロンプト、形式の決め方、検証、q値の補正は `_shared/questionGeneration.ts`・`_shared/answerGrading.ts` に
  集約し、生成・採点バッチと回答時の即時採点が使う

復習キューAPIはブラウザへ正解・想定解を出題時に返さない。`serve` は `{ id, knowledge_id, format, question, choices, category }`
だけを返し、想定解は回答を受け付けた後の `answer` 応答でだけ返す。四択の正解はDBに保存してサーバー側で照合する。

一覧APIの `limit` は1〜1,000、`offset` は0以上に限定し、応答は
`{ items, total, limit, offset }` とする。ブラウザ側は全ページを取得し、固定件数で
黙って切り捨てない。任意テーブル、任意クエリの追加は禁止。移行完了後、
`supabase/migrations/baseline/disable-anon-access.sql` でanon権限を外す。

### 復習クイズのDB関数

定着間隔、再学習、昇格、期限前回答の判定は全てDB関数側にあり、Functions側やブラウザ側で再実装しない。

- `pick_quiz(p_include, p_exclude, p_limit, p_include_mastered=false)`: 出題候補を返す
- `record_answer(p_knowledge_id, p_quality, p_verdict, p_note, p_format)`: 採点1件を
  SM-2更新・knowledge更新・quiz_log挿入までまとめて確定する（SECURITY INVOKER）
- `record_answers_batch(p_answers jsonb)`: `record_answer` を `cross join lateral` で
  複数件まとめて1SQLで呼ぶだけの薄いラッパー。採点全体の原子性のために追加した
  （SM-2ロジック自体は持たない）
- `record_answers_batch_once(p_answers jsonb)`: 対象行を安定順でロックし、
  出題nonceの重複判定と未記録分の`record_answer`を
  同一トランザクションで行う
- `get_recent_quiz_notes(p_knowledge_ids, p_per_item=2)`: 選択された各項目について直近N件を返す
- `consume_dashboard_handoff_nonce(p_nonce, p_expires_at)`: SSO引き継ぎnonceを一度だけ消費する
- `prune_dashboard_handoff_nonce()`: 期限切れから1日を過ぎたnonceを削除する。pg_cron `prune-dashboard-handoff-nonce` が毎日3:20（JST）に実行
- `jst_today()`: 日本時間の今日。日付判定は必ずこれを経由する

q別の基準間隔はq0=10分、q1=30分、q2=6時間、q3=12時間、q4=2日以上、q5=4日以上。
q0〜q3の定着保持率は40%・55%・70%・85%で、1再学習エピソードに1回だけ適用する。
期限到来の自由記述q4/q5は2倍/2.8倍へ伸ばす。次回間隔には、再学習の段階別時刻（`review_relearning_step_hours`、
四択正解後の自由想起確認は24時間）も含めて全て優先度の倍率を掛ける。
未出題カードが日次キューに入るのは1日 `review_new_cards_per_day()`（10件）まで。当日初回回答した件数が枠を使い、
超えた分は `get_daily_review_status` の `remaining` に数えず `new_held` として返す。
DB関数は `supabase/migrations/` で管理する。アプリ側の事前SELECTだけで重複や再復習待機を防ごうとせず、
必ず `record_answers_batch_once` の行ロック下で判定する。

### クイズの出題・採点品質

チャットの `knowledge-quiz` スキルと同じ体験になるよう揃えている。ここを削ると露骨に質が落ちる。

- 出題・採点とも `claude-sonnet-5-5`（`anthropicClient.ts` の `QUIZ_MODEL`）。問題文と講評が成果物そのものなので
  軽量モデルに落とさない
- JSONは構造化出力（`output_config.format` の `json_schema`）で受け取る。Sonnet 5.5は強制ツール呼び出し
  （`tool_choice` の `tool` / `any`）を400で拒否するため使わない。構造化出力が受け付けない制約（数値の範囲、
  文字数、`maxItems`、2以上の `minItems`）は `toStructuredOutputSchema` が外すので、件数や範囲は受け取った後に
  必ず検証する（四択の選択肢数、q値の範囲、引用の件数など）
- 思考の深さ（`output_config.effort`）は出題・採点・示唆のまとめが `medium`（`QUIZ_EFFORT`）、英会話の例文が `low`。
  Sonnet 5.5の既定の `high` より思考トークン（出力単価）を抑えるため。問題文や講評の質が落ちたと感じたら、まずここを `high` に戻す
- `max_tokens` は16,000。Sonnet 5.5は思考トークンも `max_tokens` に含まれるため、30問だと8,192では足りない。
  `stop_reason` が `max_tokens` の応答は途中までのJSONしか返らないため、
  「応答形式が正しくない」ではなく打ち切りとして返す。原因を取り違えさせないこと。`refusal` も理由つきで返す
- 出題時はカテゴリ・タグ・`times_asked` に加えて、直近2回分の `note`（前回どこでつまずいたか）を
  渡す。noteは次回出題に効かせるために書かせている
- 問題文の読みやすさは、プロンプトの「読みやすさ」の節（長さの目安、前置きは1文まで、条件を後付けしない、
  空所補充の英文は改行して別行。一問一答では用語とその説明を同時に求めず、答えを1つに絞る）と、サーバーの検査（`readabilityIssue`）の両方で保つ。形式ごとの上限
  （`QUESTION_CHAR_LIMITS`: 一問一答140・四択120・記述説明160・産出160字）を超えた問題文と、入力の名前
  （`past_notes` など）や「直近では〜を問うたので」のような出題側の事情に触れた問題文は不採用にして作り直す。
  一問一答で2つ以上の語句を答えさせる問題文（「2つ答えて」「両方答えて」「残り二つは何か」「また、〜は何か」など、
  `asksMultipleAnswers`）も、プロンプトの禁止事項と検査の両方で禁じる。
  上限を下げると作り直しと保留（`review_generation_holds`）が増えるので、実績の分布を見てから変える。
  復習画面の問題文（`.quiz-question-text`）は改行をそのまま表示する
- 出題形式は生成時に `おまかせ` で決める。`おまかせ` は未学習・
  低定着・再認を四択、次を一問一答にする。習得中・定着は、単一事実なら一問一答、理由・比較・
  手順なら記述説明、適用可能なら産出をAIが許可候補から選ぶ。語学カテゴリは産出を使う。
  値はスキル側と揃える。揃えないと `quiz_log` の履歴が形式で分断される
- 四択の選択肢はAIに4件作らせ、キューへ入れる時点で並べ替える。件数・重複・空文字が崩れた項目は
  ほかの条件違反と同じく、その場で1回だけ作り直し、それでも崩れていればキューに入れず保留する（`review_generation_holds`）。四択は出題時に保存した正解との一致でその場で記録し、
  AIのq値より優先する。正解でも当て勘が混じるぶんq値の上限は4、誤答は1
- 採点はキューに保存した出題時の問題文を使い、「この問いに答えられたか」で採点する。
  問題文を渡さないと、空所補充に単語で答えただけで「説明が足りない」と減点される
- 語学の空所補充では、単数・複数、時制、活用などの語形差を機械的に別語や0点扱いしない。
  完成文が問いの意味を満たして自然なら正解とし、登録済みの参考解答より一般的な表現も許容する
- 採点は `correct_answer`（模範解答）と `explanation`（この回答への講評）を分けて出させる
- 採点では `answer_quotes` にユーザーの回答から1〜3件そのまま引用させ、サーバー側で `user_answer`
  と照合する（NFKC・小文字化・空白除去のうえ部分一致）。q値が5未満なら減点の根拠になる箇所を
  引用に含めさせ、講評でユーザーの回答に言及するときもこの引用を使わせる。一致しない項目は採点を
  捨て、該当項目をまとめて再採点する。それでも残った項目は1問ずつ再採点し、一致しなければ記録せず次のバッチへ回す。
  この照合を外すと、of と誤答したのに「for を即答できている」と講評して正解になる事故と、
  書いていない「前提作業」を書いたことにして減点する事故が戻る
- 無回答（空文字）はAIの判定に関わらずq0・不正解で記録する。空欄のまま提出した項目を進めない
- 復習画面（`ReviewView` / `useReviewSession`）は出題時にAIを呼ばない。通常の復習は全カテゴリですぐに開始する。
  「カテゴリを選んで復習」ではアクティブなナレッジのカテゴリを1つ選べる（空なら全カテゴリ）。開始時のカテゴリを
  `useReviewSession.start(categories)` が保持し、キューから30問ずつ受け取る追加取得にも同じ指定を送る。
  通常と同じキュー・予定・記録を使い、期限の前倒しや別キューの作成はしない。ノートの復習は従来のID指定を使う。
  問題を受け取り終わる前に終了・再開始した場合、古い出題応答で新しい復習を上書きしない。
  いつでも「終了する」で終えられ、答えた分は残る。
  回答した直後に答え合わせを出す（四択・無回答は確定した結果と講評、それ以外は想定解）。AIの採点と講評は学習ログで見る。
  答え合わせでは、そのカードの優先度変更とアーカイブ（元に戻せる）もできる。採点前の回答は、カードがアーカイブされたままだと
  `record_review_grade` が記録せずに `discarded` にするため、確認ダイアログでその旨を伝える
  スキップした問題は出題待ちのまま残るので、その回では手元で除き、次回また出す。「おかしな問題を報告」で取り下げられる。
  終了画面と学習ログから採点・生成バッチを手動で動かせる
- チャットの knowledge-quiz スキル（`skills/knowledge-quiz/`、契約 quiz-engine-v2）も同じキューから出題する。
  採点はチャットのClaudeが行い、`direct_quiz_queue_record` が問題・回答・模範解答・講評を `quiz_log` に残して確認済みにする。
  回答はbase64で包んだSQLで渡す。四択と空欄の補正はDB関数側でもかける。スキルを変えたら claude.ai のスキル設定へ
  アップロードし直す（このリポジトリが正本）
- チャットの claim-evidence スキル（`skills/claim-evidence/`）は、`knowledge_kind='著者の主張'` の行の `claim_evidence` を
  Web調査で埋める。書き込みはSupabaseコネクタの `execute_sql` で行い、アプリのAPIは通らない。
  こちらもこのリポジトリが正本で、変えたら claude.ai のスキル設定へアップロードし直す
Secret keyはservice_roleのためRLSを迂回する。ブラウザのanon keyでは
`record_answer` / `record_answers_batch` は書き込めない設計を変えない。

## UIの方針

- 見た目はPersonal Dashboard共通のもの（Hubと同じトークン）。白い面、Hubの深緑に寄せた中間色、薄い区切り線、小さめの角丸、枠や塗りのないボタン、主役の操作だけをKnowledgeのテーマカラーの紫（`--accent`）で塗る。紫はほかのダッシュボードと見分けるための色なので、青などに変えない
- 色・文字サイズ・角丸・影は `src/index.css` 先頭の `:root` のトークンを使い、個別のルールに色の値を直接書かない。
  足りないときはトークンを追加する。ダーク版は `packages/dashboard-shell/build-dark-theme.mjs` がトークンから作る
- 文字は12px未満にしない。スマホ幅（560px以下）ではボタンの高さを40px以上にする
- 画面には数字と操作だけを出す。仕組み・定義・使い方の説明は `HelpView`（`?view=help`、ヘッダーの「?」）に書き、
  画面の文言を変えたらヘルプも合わせて直す
- 上部の「ナレッジ一覧へ」は既存一覧の見出しへスクロール・フォーカスするだけ。入力欄を自動フォーカスせず、
  一覧の条件・ページ・URL履歴を変更しない。遅延グラフの高さが変わったら、次の利用者操作まで到達位置を保つ（#313）
- Hub用サマリーの `date` / `todayAnswered` は `quiz_log.asked_on = p_today` の件数。Knowledgeの `today.answered` と同じ定義で、
  未採点の送信受理・スキップ・取り下げを推測で加えない。欠落・古い日付は未知として扱う（#319）

## 構成

```text
src/
  App.tsx                   画面の組み立て、フィルタとページ番号の状態、復習クイズへの導線
  constants.ts              習熟度の色・並び順、円グラフ配色、PAGE_SIZE
  types.ts                  Knowledge / QuizLog / Filters / クイズ関連の型
  lib/api.ts                同一オリジンAPIクライアントと全ページ取得、クイズAPI呼び出し
  lib/apiValidation.ts      DB応答・クイズAPI応答の実行時型検証
  lib/knowledge.ts          絞り込み・並び替え・復習分析
  lib/（他）                dashboardRoute（画面のURL）、listState（一覧の絞り込み・ページをURLへ）、
                            learningLog / learningSummary（学習ログと今日・今週の集計）、speakingLog / speakingPractice（英会話練習）、
                            masteryTrend / registrationTrend（推移グラフ）、tagGroups（手動タグと自動タグの集計）
  hooks/
    useKnowledgeData.ts     現役カード・自動タグの取得。学習集計は別の状態で取得し、一覧表示を待たせない
    useLearningLogPage.ts   検索条件をDBへ渡す学習ログのページ取得（通常30件）
    useCardAnswers.ts / useCardMasteryHistory.ts
                            カードごとの回答と習熟度変更を10件ずつ取得
    useJstDate.ts           JST午前0時・タブ復帰時に日付依存の集計を更新
    useFilteredKnowledge.ts 検索・カテゴリ・習熟度での絞り込み
    useModalDialog.ts       モーダルのフォーカス管理
    useReviewSession.ts     キューから出題された問題への回答の流れ
    useReviewQueueStatus.ts 出題待ち・採点待ち・未確認の件数
    useDailyReview.ts / useInsights.ts / useInsightGroups.ts / useMasteryHistory.ts
                            今日の復習状況、示唆、問いグループ、習熟度履歴の取得
  components/               表示、編集、詳細、アーカイブ復元、復習画面（ReviewView）、学習ログ（LearningLogView。
                            採点待ちと採点結果への操作は ReviewLogParts）、
                            英会話練習画面（SpeakingPracticeView）、整理ページ（OrganizeView）と
                            その各タブ（InsightGroupsPanel / InsightListPanel / TagGroupsPanel / NotesPanel）、
                            意味検索（SemanticSearchView）、答え合わせの「関連」（RelatedKnowledgePanel）、
                            問いの材料（QuestionMaterialsPanel）、あとで深掘り（DeepDiveInbox）、ヘルプ（HelpView）
functions/
  _middleware.ts            共通認証ミドルウェアの設定（Access・SSO・Basic・専用トークン）とセキュリティヘッダー
  _shared/supabaseRest.ts   Supabase REST API / RPC呼び出し。同時リクエストでキーが一時的に拒否された401（PGRST303）だけ1回やり直す
  _shared/knowledgeValidation.ts 書き込み要求と入力の検証
  _shared/quizValidation.ts 問題と回答の上限、出題形式の定数
  _shared/reviewQueue.ts / reviewBatch.ts / reviewBatchHandler.ts / reviewBatchHealth.ts
                            復習キューAPIの共通部分と、生成・採点バッチ（Message Batches）の入口・回収・健康状態
  _shared/questionGeneration.ts / answerGrading.ts / questionMaterials.ts
                            問題の生成、回答の採点（引用照合・q値の補正）、問いの材料
  _shared/semanticSearch.ts / voyageClient.ts / relatedKnowledge.ts / notes.ts
                            意味検索とembedding（Voyage）、関連ナレッジ、問い・テーマ別のノート
  _shared/*Validation.ts    insight・insightGroup・inbox・speakingPractice の要求検証
  _shared/sessionAuth.ts    Knowledge固有のSSO引き継ぎ設定（共通部分は packages/dashboard-auth）
  _shared/anthropicClient.ts Claude APIを構造化出力（JSONスキーマ）で叩く共通クライアント
  api/knowledge.ts          ナレッジ一覧・新規登録API
  api/knowledge/[id].ts     ナレッジ編集・アーカイブ・復元API
  api/quiz-log.ts           クイズ履歴読み取りAPI
  api/learning-summary.ts   今日・週別・日別の学習集計、記憶のもち、アーカイブ込みの登録推移・カテゴリ・タグの語彙
  api/learning-log.ts       条件付きページと未確認IDの固定スナップショット。confirmation-state.ts は固定IDの状態だけを照合
  api/hub-summary.ts        Hub用の件数と最大9件の候補。DBで絞り、全カードを読み出さない
  api/speaking-practice.ts  復習とは独立した英会話練習履歴API
  api/inbox.ts              採点結果から深掘りしたい点をidea_inboxへ登録するAPI
  api/grading-report.ts     「採点がおかしい」の報告をidea_inboxへ登録するAPI
  api/insights.ts           示唆（付箋）の一覧・追加API。insights/[id].ts で編集・削除、insights/analyze.ts でAIまとめ
  api/review-queue/         復習キュー（status / pending / serve / answer / retry / discard / confirm / generation-holds）
  api/review-batch/         生成・採点バッチ（generate / grade）。api/embedding-batch.ts がembeddingバッチ
  api/review/               今日の復習状況（queue.ts）と復習の立て直し（recovery.ts）
  api/semantic-search*      意味検索と、その状態（semantic-search/status.ts）
  api/auto-tags.ts / notes*.ts / insight-groups/ / insight-group-members.ts
                            自動タグ、ノート、問いグループ（材料は insight-groups/[id]/materials.ts）
  api/status.ts / export.ts 接続状態の確認と、JSONの書き出し
public/
  manifest.webmanifest      PWA用マニフェスト
  sw.js                     ホーム画面起動のための最小限のService Worker（キャッシュしない）
  icon.svg / icon-maskable.svg PWAアイコン
```

- データ取得とフィルタ計算はhooksに置き、componentsは表示に徹する。
- 習熟度の色と並び順は `constants.ts` に集約する。
- `index.css` はクラス名ベース。CSS ModulesやTailwindは使わない。
- rechartsの親要素には高さが必要（`.chart-box` は `height: 240px`）。
- フィルタ変更時と更新時はページ番号を1へ戻す。
- モーダルはフォーカスを内部に保ち、閉じたら呼び出し元へ戻す。
- 復習画面の出題カテゴリは登録済みカテゴリから組み立てる。固定の選択肢を持たない。
- ダークモードは `public/theme.js`（Hubと共通、`dashboard-theme` をlocalStorageに保存）が
  `<html data-theme>` を自動/ライト/ダークで決める。CSSはライトだけを書き、変更後は `npm run theme` で
  `src/index.dark.css` を再生成する（手で編集しない。古いとテストが落ちる）。rechartsの色は
  `index.css` 末尾の `:root[data-theme="dark"]` ルールで上書きする。
- 配色の選択肢は自動・ライト・ダークの3つだけ（#348で追加の6配色を削除した）。保存値がそれ以外なら `theme.js` が消して自動に戻す。
- `KnowledgeDetailModal` は `onEdit` / `onArchive` を省くと読み取り専用になる。
  学習ログの採点結果から出典を開くときは読み取り専用で開く。
- 採点画面にあった操作（習熟度・優先度の変更、確認ダイアログつきのアーカイブと元に戻す、示唆、あとで深掘り、
  詳細表示）は学習ログの各採点結果（`ReviewResultActions`）にある。分類は変更させない（編集画面で行う）。
- 学習ログの「問題を作れなかったカード」（`GenerationHoldsPanel`）は、出典を直してもらうための欄なので、
  「ナレッジを開く」は編集できる詳細（Appの `selected`）で開く。採点結果の出典（読み取り専用）とは分ける
- 学習ログで「問題と講評を見る」を開いた採点結果は確認済みになる（`confirm_review_results`）。
- 学習ログの一括確認は検索条件に一致する未確認の全ページが対象。現ページ30件だけの操作は設けない。
  `reviewConfirmation` の固定ID集合・200件分割・同期ロックを単票確認と共有する。チャンク成功ごとに表示へ反映し、
  部分失敗後は固定対象IDの確認状態をDBで照合して残る未確認だけを再送する。`useKnowledgeData.reload` の成否結果と最新の確認状態で
  対象を照合し、再取得失敗は完了と断定しない。未存在/対象外は確認済みと区別する。
  一覧からは消さず、その場では「未確認」の印だけを外す
- 初期一覧は現役カード・自動タグだけを待つ。`learning-summary` は別に取得し、全履歴の本文・アーカイブ本文を初期ロードやバックグラウンドで全取得しない。学習ログ・講評・アーカイブは画面の条件とページで取得し、登録推移はアーカイブ込みのDB集計を使う。問い・示唆の出典はその画面を開いたときに参照IDで取得する。問いのノートへの直リンクも選択中の問いに所属する示唆の出典だけを取得し、失敗時は取得失敗の表示と同じ参照IDでの再試行を出す。取得済みの自動タグは本文と別に保持し、遅延取得した出典・アーカイブのページ・保存と復元の応答にも付け直す
- 複数示唆の所属追加は `/api/insight-group-members/batch`。`expected_updated_at` をグループ行ロックの下で比較し、成功した所属・失敗ID・更新後のグループを1回で返す。既存の単件APIも残す
- 採点の保存と失敗回答の解放は `record_review_grades_batch` でまとめ、内部では既存の `record_review_grade` を使う。項目ごとのsavepointで部分失敗を扱い、二重記録・古い回答・アーカイブの判定は既存関数へ集約する
- 再学習の後続生成は、採点保存と同じDBトランザクションで `review_generation_jobs` に記録する。`claim_relearning_generation` が既存の生成ロックと実行記録を確保した後、Pages Functionsの `waitUntil` で応答後も処理する。失敗・中断は通常の生成または後続の採点から再取得し、採点やAI採点をやり直さない

## デプロイと閲覧制限

モノレポ `personal-dashboard` の `apps/knowledge` をCloudflare PagesにGitHub連携でデプロイする
（Root directory `apps/knowledge`）。mainへのpushで本番が更新される。
本番: https://knowledge-50b.pages.dev

Functionsの環境変数はCloudflareのVariables and SecretsでProduction/Preview双方に設定し、
値を変更したら再デプロイする。

`functions/_middleware.ts` は `packages/dashboard-auth` の共通ミドルウェアを使い、静的アセットと `/api/*` を保護する。
`AUTH_MODE=basic` では署名付き引き継ぎ・有効なSSOセッション・用途を限定した専用トークンを先に検証し、
それらで認証されなければBasic認証を要求する。この段階でパスワード未設定なら503を返す。
`AUTH_MODE=access` はAccess JWTを必須とし、パスワード設定には依存しない。パスワードの削除だけでは全体を停止できない。
HTML・APIなどは `Cache-Control: private, no-store`、認証済みのGET/HEADで200を返すハッシュ付き静的ファイルだけは
`private, max-age=31536000, immutable`。非公開レスポンスの検索エンジン登録は禁止する。認証範囲の詳細はREADMEの「閲覧制限」を参照する。
CSPは外部スクリプト・外部スタイルを禁止する。rechartsが生成するstyle属性だけは
`style-src-attr` で許可し、アプリ固有の色分けはCSSクラスで行う。

`functions/` はtsconfigのincludeに入っており、`npm run typecheck` の対象。
ローカル統合確認は `.dev.vars` を用意して `npm run dev:pages` を使う。

グラフを非表示ブラウザで確認すると、`requestAnimationFrame` が止まって初回アニメーションが
進まず、棒・円グラフが空に見えることがある。実際に表示されたブラウザでも確認する。

## Git運用

`claude/*` ブランチを切ってPRを作る。mainへの直接コミットは避ける。
