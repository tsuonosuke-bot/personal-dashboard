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

## 守ること

詳しい仕様（テーブル、API一覧、DB関数、出題・採点の細部、ファイル構成、画面ごとの振る舞い）は
[docs/spec.md](docs/spec.md) にある。該当する機能を触る前に、関係する節を読む。

Supabase project ref: `plwlxwidpqbunugfxjhp`

**DB・API**

- APIは明示した列・検証済みの項目だけを扱う。任意テーブル・任意クエリを通すAPIを足さない。
- 一覧APIの `limit` は1〜1,000、`offset` は0以上、応答は `{ items, total, limit, offset }`。ブラウザは全ページを取得し、固定件数で黙って切り捨てない。
- 編集は `content_version` / `updated_at` で競合を検出して409で止める。後勝ちの上書きをしない。
- 復習キューAPIは出題時（`serve`）に正解・想定解を返さない。想定解は回答後の `answer` でだけ返し、四択の正解はサーバー側で照合する。
- Secret key は service_role で RLS を迂回する。anon key で `record_answer` 系に書き込めない設計を変えない。

**復習の計算**

- 定着間隔・再学習・昇格・期限前回答の判定はすべてDB関数にある。Functions やブラウザで再実装しない。
- 重複や再復習待ちは、アプリ側の事前SELECTで防ごうとせず、`record_answers_batch_once` の行ロックの下で判定する。
- 日付は必ず `jst_today()` を通す。DB関数は `supabase/migrations/` で管理する。

**出題・採点の品質**（チャットの `knowledge-quiz` スキルと同じ体験にそろえている。削ると露骨に質が落ちる）

- モデルは `anthropicClient.ts` の `QUIZ_MODEL`。軽量モデルに落とさない。
- JSONは構造化出力（`json_schema`）で受け取り、強制ツール呼び出しは使わない。スキーマから外れる制約（件数・範囲・文字数）は受け取った後に必ず検証する。
- `stop_reason` が `max_tokens` や `refusal` の応答は、「形式が正しくない」ではなく、その理由として返す。
- 採点の `answer_quotes` とユーザーの回答の照合を外さない（存在しない記述で講評・減点する事故が戻る）。
- 出題形式の決め方と値はスキル側とそろえる（`quiz_log` の履歴が形式で分断されるため）。問題文の文字数上限は、実績の分布を見てから変える。
- `skills/` のスキル（knowledge-quiz・claim-evidence など）はこのリポジトリが正本。変えたら claude.ai のスキル設定へアップロードし直す。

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

## 構成の方針

ファイルごとの役割は [docs/spec.md の「ファイル構成」](docs/spec.md#ファイル構成) を参照する。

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
