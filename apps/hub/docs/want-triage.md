# Wantsトリアージ運用

## 目的

思いつきの捕獲はInboxだけが担い、扱いを決める操作もInboxの詳細で完結させます。Wantsは「欲しいもの」「今は動かさないので再訪日を決めて寝かせたもの」「振り分け履歴の器」を保持し、Inboxから内容を書き写すだけの中継段は設けません。

### Wantsタブの見え方（やりたいことのバックログ）

Active Wantsは「やりたいこと・欲しいもののバックログ」として扱い、Ideaの「Wants」タブでは分類ごとにまとめて並べる。

1. 分類の正本は `wants.category`（`place`=行きたい・`watch`=観たい・`play`=遊びたい・`read`=読みたい・`do`=やってみたい・`wish`=欲しい、nullは未分類）。既存行はNotionの出典タグ（`Notion Inbox［行きたい場所］` など）から埋めた（`202610060002_wants_category.sql`）。Inboxから作ったWantはnullで入り、`type='wish'` なら「欲しい」、それ以外は「未分類」に出る。
   分類はWantの詳細の「分類」セレクトで選ぶとすぐ保存される。「Wantを編集」でも変えられる（`PATCH /api/wants` の `category`。省略時は変更しない）。
2. 一覧の上の分類チップで1つの分類に絞り込める。件数は検索語を反映する。
3. 分類の中は「再訪日が来た → いつでも → 寝かせ中（再訪日が未来）」の順に並べ、寝かせ中は薄く表示する。
4. Activeのステータス名は「バックログ」、完了・見送りは従来どおりステータスで切り替えて確認する。Knowledge・GitHubの登録待ちと、Active以外のステータスは従来のカード一覧で出す。
5. 詳細の振り分けボタンは「次の一歩」として、予定に入れる・調べる・見送るなど、やりたいことを前に進める操作として並べる。

## 正本

| 内容 | 正本 |
| --- | --- |
| タスク・予定・調査時間 | Google Calendar |
| ソフトウェア実装 | GitHub Issue |
| エッセイ候補 | `writing_topics` |
| 習慣の定義・実施記録 | `habits` / `habit_logs` |
| 再利用可能な学び | Knowledge DB |
| 継続して意識する言葉 | `focus_items` |
| その日の記録 | 既存Journal |
| 欲しいもの | `wants`（`type='wish'`） |
| 思いつきの捕獲と処理結果 | `idea_inbox` |
| 再訪待ちの着想と振り分け履歴 | `wants` / `want_routes` |

## 操作

1. 思いついた時は、AIを呼ばずにInboxへそのまま登録する。
2. 後で未整理のInboxを開き、9つの扱い（予定・欲しいもの・執筆・調査・習慣・Focus・開発・日記・保留）から選ぶ。どれにも確信がない場合は「整理する」を開き、既存の扱いと振り分け先を段階的に選ぶ。
3. 「整理する」では「AIに整理案を聞く」を押すか、自分で扱いを選ぶ。AIへの送信はボタンを押した時だけ行う。
4. AIが確認質問を返した場合は回答を入力し、「回答をもとに再提案」を押す。回答しただけでは送信しない。
5. クイック操作またはAI案を使う場合も、タイトル・補足・頻度を編集し、確認画面を経由する。
6. プレビューを確認して「振り分けて完了」を明示的に押す。Google Calendarの場合は「Google Calendarに登録して完了」と表示する。
7. 確定後、内部の管理先へ登録、Google Calendarへ予定作成、または未接続の外部先について計画保存する。
8. 振り分けの登録または計画保存に成功したら、元Inboxを整理済みにし、処理結果へ振り分け先を記録する。
9. 振り分け先への登録に失敗した場合だけ元Inboxを未整理のまま残し、同じ確認内容から再試行する。
10. 再訪日が来て浮上したWantも、同じ「整理する」とクイック操作で振り分ける。

### 9つの扱いと保存・処理先

| 扱い | 保存・処理先 | 確定後 |
| --- | --- | --- |
| 予定 | Google Calendar | 予定を作成し、Inboxを整理済みにする |
| 欲しいもの | `wants`（`type='wish'`） | Active Wantとして残し、未整理件数からは除外する |
| 執筆 | `writing_topics` | Writing候補を作成する |
| 調査 | `want_routes`（`destination='knowledge'`, `status='planned'`） | Knowledge候補として積む。Knowledge DBへはまだ登録しない |
| 習慣（廃止） | `habits` | 2026-11に廃止。新規の振り分けは断る（#363） |
| Focus | `focus_items` | Active Focusを作成する |
| 開発 | `want_routes`（`destination='github'`, `status='planned'`） | GitHub Issue候補として積む |
| 日記 | `want_routes`（`destination='journal'`, `status='planned'`） | Journal候補として積む |
| 保留 | `wants`（`type='want'`, `revisit_on`あり） | 再訪日まで未整理件数から外す |

この9つは同格の入口であり、既存の「行動する・継続する・掘り下げる・残しておく・今回は見送る」は、詳細な手動整理とAI提案のための分類として残す。「その他」への置き換えは行わない。

### 一括変更

1. Inboxの「一括変更」で複数の未整理Inboxを選び、振り分け先（欲しいもの・執筆・調査・Focus・開発・日記・保留）を選ぶ。保留は共通の再訪日を指定する。
2. 予定と習慣は日時・頻度を1件ずつ決める必要があるため、一括では選べない。個別に振り分ける。
3. 各Inboxの内容をそのまま登録する（1行目をタイトル、複数行なら全文を補足にする）。整理済みなど未整理以外の選択分は対象外にする。
4. 失敗した項目だけを選択状態で残し、原因を表示する。同じ振り分け先で再試行するときは作成済みのWantを使い回す。
5. 振り分けを伴わずステータスだけ変える操作（整理済み・見送り・未整理）も引き続き選べる。

### 欲しいものの運用

1. 物やサービスを欲しい状態として残す場合は「欲しいもの」を選び、名称と任意メモを確認する。
2. 確定するとWantsへ`type='wish'`・`status='active'`で登録し、元Inboxを整理済みにする。
3. 購入日を勝手に予定化せず、必要になった時点で予定・調査・見送りなどへ明示的に振り分ける。
4. `type='wish'`はActive Wants一覧には残るが、Hubの「未整理Wants」には含めない（再訪日が来ていても数えない）。

### 保留の運用

1. 今は動かさないものは「保留」を選び、内容・再訪日・メモを確認して確定する。
2. 再訪日は必須で、既定は1ヶ月後。今日より前の日付は保存しない。
3. 確定するとWantsへ`type='want'`・`revisit_on`つきで登録し、元Inboxを「保留（再訪 日付）」として整理済みにする（2026-09以前の「寝かせる（再訪 日付）」も同じ意味として読む）。
4. 再訪日が来たWantはHubの未整理Wantsとして浮上し、そこで動かすか、寝かせ直すかを決める。
5. 「未整理Wants」は `status='active'`・`type<>'wish'`・`revisit_on <= 今日（JST）` だけを数える。再訪日の無いActive Wantはやりたいことのバックログであり、未整理とはみなさない。定義は `functions/_shared/hub.ts`・`functions/_shared/dashboard.ts`・`public/compass/list.js`（`?filter=untriaged`）の3か所で揃える。

### Knowledge登録待ちの見分け方

1. Inboxから振り分けた項目は、作成したWantに `source_inbox_id` が入り、元のInboxと振り分け先が結びつく。
2. Ideaの一覧カードには振り分け先が表示される。Knowledge・GitHub・Journalは計画保存のままなので「登録待ち」として別の色で示す。
3. 一覧の「Knowledge登録待ち」を押すと、実際のナレッジDB登録がまだの項目だけに絞り込める（`?filter=knowledge`）。
4. この機能より前に処理したInboxは、処理結果の「〜へ振り分け」「保留（再訪 日付）」「寝かせる（再訪 日付）」という文言から振り分け先を復元する。「Wantsに登録」とだけ記録された旧データは振り分け先不明として扱う。
5. 登録待ちは`want_routes`の`status='planned'`だけで判定する。ナレッジDBのタイトルとの一致では判定しない。

### 画面外で登録したKnowledgeを登録済みにする

ナレッジDBへの登録はダッシュボードの外（LLMとの会話）で行うため、登録しただけでは`want_routes`は`planned`のまま残り、「Knowledge登録待ち」に出続ける。登録済みにするのは利用者の明示操作とする。

1. Ideaで対象Wantの詳細を開き、振り分け履歴のKnowledge候補にある「Knowledge登録済みにする」を押す。
2. Knowledge IDは任意。分かる場合はナレッジDBのUUIDを入力すると、存在を確認したうえで`target_id`に記録し、`/knowledge/?knowledge=<id>`を正本リンクとして残す。
3. 空欄で確定した場合は`target_id`へ`manual`を記録し、正本リンクは残さない。
4. 確定すると`want_routes`が`created`になり、「Knowledge登録待ち」とHubの件数から外れる。
5. この操作はナレッジDBへ書き込まない。元のWantの状態（振り分け時に`completed`済み）も変更しない。
6. 二重送信しても最初の結果を返し、記録済みの対象IDは書き換えない。`planned`以外へ変わっていた場合は409で拒否して再読込を求める。

### 画面外で作成したGitHub Issueを登録済みにする

GitHub Issueの作成もダッシュボードの外（LLMとの会話やGitHub上）で行うため、Knowledgeと同じく利用者の明示操作で登録済みにする。

1. Ideaの「GitHub登録待ち」（`?filter=github`）で対象Wantの詳細を開き、振り分け履歴のGitHub候補にある「GitHub登録済みにする」を押す。
2. Issue URLは任意。`https://github.com/<owner>/<repo>/issues/<番号>` を入力すると、Issue番号を`target_id`、URLを`target_url`に記録し、正本リンクとして残す。
3. 空欄で確定した場合は`target_id`へ`manual`を記録し、正本リンクは残さない。
4. 確定すると`want_routes`が`created`になり、「GitHub登録待ち」とHubの件数から外れる。
5. この操作はGitHubへ書き込まない。Issueの実在確認もしない（サーバーにGitHubの認証情報を持たせない）。
6. 二重送信・競合時の扱いはKnowledgeと同じ。

### 登録待ちをまとめて片付ける（pending-routes スキル）

`skills/pending-routes/SKILL.md` は、GitHub・Knowledgeの登録待ち（`want_routes` の `status='planned'`）を会話でまとめて処理するスキル。

1. 既存のGitHub Issue（本文の `idea_inbox #<id>` / `want_routes #<id>` の印、またはタイトル）とナレッジDBを照合し、本当に未登録の項目を中心に示す。
2. 項目ごとに「登録する（Issue作成・ナレッジ登録）」「登録済みにする」「不要（`cancelled`）」「保留」を提案し、承認を得てから実行する。
3. 登録済みにするときの書き込みは画面の「登録済みにする」と同じ（`status='created'`、`target_id`、`target_url`）。`planned` 以外の行は上書きしない。
4. `idea_inbox`（`status`・`result`）と `wants` は変更しない。
5. 書き込みの内容を変えるときは、`functions/_shared/wantRouteCompletion.ts` とスキルを同時に更新する（`tests/pendingRoutesSkill.test.ts` が食い違いを検出する）。

### Knowledge候補を後でまとめて処理する

1. 「調査」を確定しても`public.knowledge`へは書き込まない。`want_routes`の`destination='knowledge'`かつ`status='planned'`が候補キューになる。
2. 後続のLLM処理は、この候補と元の`wants`をSupabaseから読み込み、関連候補をまとめて調査する。
3. 調査結果を正式登録する前にKnowledge DB内の重複、カテゴリ、タグ、根拠を検証する。
4. 登録できた候補だけをKnowledgeへ追加し、対応する`want_routes`を`created`と対象IDで更新する。調査不足・重複・登録失敗の候補は`planned`のまま残す。この更新をしない場合は、画面の「Knowledge登録済みにする」で解除する。
5. この後続処理はInbox整理とは別の明示実行とし、候補保存時には外部調査もKnowledge登録も開始しない。

### 振り分け履歴の持ち方

`want_routes`・`writing_topics`・`habits`・`focus_items`はいずれも元のWantを参照するため、Inboxから直接振り分けた場合も、確定時にそのInboxの内容でWantを1件作成してから履歴を記録し、そのWantは振り分け完了と同時に自動で完了する。画面上の段はInboxだけ、履歴上の正本はWantという形を保つ。

### Focusの運用

1. Compassで対象Wantを「残す → Focus」に振り分け、言葉と補足を確認して確定する。
2. Personal Hubの先頭にActive Focusが指定順で表示される。
3. Hubの「管理」から文言・補足を編集し、上下で並び替える。
4. 今は表示しない項目は「表示から外す」にする。元Wantと振り分け履歴は削除しない。
5. Active Focusは5件まで。満杯のときに新しく振り分けたFocusは失敗させず「表示解除中」（控え）として登録する。
6. 表示解除中のFocusは、満杯なら管理画面の「入れ替えて表示」で表示中の1件を選んで入れ替える（`swap_focus_items`で1トランザクション。新しいFocusは外した項目の順番に入り、外した項目は表示解除中に残る）。空きがあれば「再び表示」で戻す。

## AIを呼ぶタイミングと権限

```text
Inboxへ登録
  ↓（AIなし）
「整理する」
  ↓
「AIに整理案を聞く」 ── ここで初めてClaude APIへ送信
  ↓
分類・振り分け先・下書きの提案
  ↓
人が編集・プレビュー・確定
  ↓
振り分けアダプタが登録または計画保存
  ↓
元Inboxを整理済みにし、履歴用のWantを完了
```

- Inbox登録時、クイック操作、Idea表示時、定期実行ではAIを呼ばない。
- AIは提案専用で、Google Calendar、GitHub、Knowledge DB、Journal、Supabaseを操作できない。
- AIの出力は許可済みの分類・振り分け先だけを受け付け、サーバー側でも再検証する。
- AI案は未保存。ユーザーが既存の確認画面で確定するまで正本も履歴も変えない。
- AI整理は、後で再利用可能な知識へ育てたい未解決の問いをKnowledge候補として提案できる。予定を確保して自分で調査したい場合だけCalendarを提案する。
- Knowledge候補の一括調査・正式登録は、Inbox整理とは別の後続LLM処理が担う。

## 現在の接続境界

| 振り分け先 | 現在の動作 |
| --- | --- |
| Writing | `writing_topics` へ登録し、対象IDを確認 |
| Habits | `habits` へ登録し、対象IDを確認 |
| Focus | `focus_items` へ登録し、対象IDを確認 |
| アーカイブ | 振り分け完了として履歴を保存（「整理する」から選ぶ） |
| 欲しいもの | `wants`へ`type='wish'`で登録。購入処理なし |
| 保留 | `wants`へ`revisit_on`つきで登録し、再訪日に浮上させる |
| Google Calendar | OAuth接続後、日付・時間を確認してメインカレンダーへ作成し、再取得したID・URLを保存 |
| GitHub | `planned` として保存。外部送信なし。Issue作成後に「GitHub登録済みにする」で`created`にする |
| Knowledge DB | Knowledge候補を`planned`として保存。後続LLMがまとめて調査し、重複・カテゴリ検証後に登録する。画面外で登録した場合は「Knowledge登録済みにする」で`created`にする |
| Journal | `planned` として保存。既存Journalの書込仕様確定前には登録しない |

Google Calendarは `calendar.events` scopeだけを要求し、`primary` カレンダーへ `Asia/Tokyo` で予定を作成します。日付のみなら終日、日時なしなら登録を拒否します。ToDo表示時にはGoogle側の現在日時・取消・削除を再確認し、「日程を決め直す」は同じ予定をETag付きで更新します。別画面で変更済みなら上書きを拒否します。予定が削除・取消済みの場合は、同じToDoから新しい予定を重複安全に再作成して接続し直せます。ToDoの完了・見送りではGoogle Calendar予定を変更しません。

更新トークンはサーバーで暗号化し、Claudeとブラウザには渡しません。GitHub・Knowledge DB・Journalは、認証方法、下書き内容、重複防止、作成後の再取得方法を個別に合意してから有効化します。

## DB関数への集約

Inboxからの振り分け（9つの扱い・アーカイブ・Project・Inboxクローズ）は、すべて `route_inbox_item` などのDB関数（契約 `inbox-route-v1`）で1トランザクションに確定する。ダッシュボードは `/api/inbox-route` 経由でこれを呼び、Claude.aiの `idea-inbox` スキルも同じ関数を直接呼ぶ。出口ごとのパラメータと予定の2段階確定は [inbox-route-rpc.md](inbox-route-rpc.md) を正本とする。Wantからの振り分け（`/api/want-routes`）は従来どおり。

## 失敗時

- 振り分け先への登録に失敗した場合は、元Inbox・元Wantの内容や状態を変更しない。
- 内部登録またはGoogle Calendar登録に失敗した振り分けは `failed` として記録する。
- 同じ処理IDを再送しても、作成済みの対象を重複登録しない。
- 振り分け成功後に元Wantの完了だけ失敗した場合、同じ処理IDで完了処理だけを再試行する。
- Inboxからの振り分けは、Want作成・振り分け先登録・Inboxの整理済み化を1トランザクションで行うため、Inboxだけ未整理で残る途中状態はない（予定はGoogle Calendar作成の成否で確定・失敗記録する）。
- InboxまたはWantが別画面で変更されていた場合は409で拒否し、再読込を求める。
