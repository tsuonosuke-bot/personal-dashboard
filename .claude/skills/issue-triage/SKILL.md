---
name: issue-triage
description: personal-dashboard の開いているGitHub Issueを、今の仕様とコードに照らして「実装する価値がある」「もう済んでいる」「不要」に分け、表で提案し、1回の承認でクローズとコメントまで行う。「Issueを整理して」「Issueを棚卸しして」「価値のないIssueを閉じて」「Issue一覧から実装するものを選んで」などで使う。Issueを1件実装する依頼や、新しいIssueを作る依頼（pending-routes）には使わない。
---

# Issue整理（personal-dashboard）

開いているIssueを今の仕様に照らして仕分け、ユーザーの承認を1回もらってから閉じる。
**承認の前に、閉じる・コメントする・ラベルを変えることは一切しない。**

## 対象

- `tsuonosuke-bot/personal-dashboard`（正本）。旧リポジトリ `knowledge-dashboard`・`financial-dashboard` はアーカイブ済みで対象外。
- ユーザーが番号やラベルで絞ったら、その範囲だけを見る。

## 手順

1. 一覧を取る。
   ```bash
   gh issue list -R tsuonosuke-bot/personal-dashboard --state open --limit 200 \
     --json number,title,labels,createdAt,updatedAt,body,comments
   ```
2. 1件ずつ、今の状態と照らす。Issueの本文だけで判断しない。
   - 関係するコードとドキュメントを読む（`apps/hub/AGENTS.md`、`apps/knowledge/CLAUDE.md` と `docs/spec.md`、`apps/finance/README.md`）。
   - 関係しそうなマージ済みPRを探す：`gh pr list -R tsuonosuke-bot/personal-dashboard --state merged --search "<語>" --json number,title,mergedAt`
   - 機能が廃止されていないか確かめる（例：Habitsは #363 で廃止）。
3. 次の4つに分ける。
   | 区分     | 基準                                                                         | 閉じ方                     |
   | -------- | ---------------------------------------------------------------------------- | -------------------------- |
   | 実装する | 目的が今も生きていて、まだ満たされていない                                   | 開いたまま                 |
   | 済み     | 別のPRや仕様変更で、すでに満たされている                                     | `--reason completed`       |
   | 不要     | 前提の機能が廃止された、方針と合わない、効果が手間に見合わない、重複している | `--reason "not planned"`   |
   | 要確認   | 判断にユーザーの意図が要る                                                   | 開いたまま（質問を添える） |
4. 表で提案する。列は「番号・題名・区分・理由（根拠のファイルやPRを1つ以上）」。「実装する」には大きさの見積もり（小・中・大）と、まとめられる組み合わせを添える。
5. ユーザーの承認（「提案通りで」など）を待つ。一部だけ変えたい指示があれば、その通りに直してから実行する。
6. 実行する。コメントには、理由と根拠のリンクを1〜3行で書く。
   ```bash
   gh issue close <番号> -R tsuonosuke-bot/personal-dashboard --reason completed --comment "<理由>"
   gh issue close <番号> -R tsuonosuke-bot/personal-dashboard --reason "not planned" --comment "<理由>"
   ```
   一部だけ済んでいて開いたまま残すIssueには、どこまで済んだかのコメントだけを付ける。
7. 報告する。閉じた件数を区分ごとに示し、残った「実装する」Issueを、着手のおすすめ順に並べる。

## 注意

- 理由に「古いから」「動きがないから」だけを書かない。今の仕様のどこと合わないのかを書く。
- 迷ったら「要確認」にする。閉じたIssueは開き直せるが、ユーザーの意図を推測して閉じない。
- 実装まで頼まれたら、Issueごとに `scripts/worktree.sh new <名前>` でワークツリーを作り、OPERATIONS.md の手順で1Issue1PRにする。
