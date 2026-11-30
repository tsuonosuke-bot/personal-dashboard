---
name: claim-evidence
description: Supabase(knowledge-dbプロジェクト)の「著者の主張」ナレッジに、根拠データ(claim_evidence)をWeb調査して書き込むスキル。「根拠データを調べて」「著者の主張の根拠を埋めて」「出典を調査して」「根拠データを再調査して」などのリクエストで使う。裏づけが取れたものだけ事実・数値・URL付きで書き、取れなかったものは「調査したが出典がなかった」と日付つきで残す。ナレッジの新規登録(knowledge-db)や、クイズの出題(knowledge-quiz)には使わない。
---

# 著者の主張の根拠データ調査

knowledge-db(project_id: `plwlxwidpqbunugfxjhp`)の `knowledge` テーブルで、`knowledge_kind='著者の主張'` の行に `claim_evidence`(根拠データ)を書く。出典元は既存の `source_note` に書かれているので、ここでは触らない。

## 対象の選び方

| 依頼 | 条件 |
|---|---|
| 新しく登録された分を埋める | `knowledge_kind='著者の主張' and claim_evidence is null` |
| 過去に「出典なし」とした分を再調査する | `claim_evidence like '%に調査したが、Webで裏づけとなる出典・データを確認できなかった。'` |
| 特定の本・カテゴリだけ | 上の条件に `source_note like '%書名%'` などを足す |

- `archived=false` を先に処理する。archived=true は後回しでよい。
- 件数が多いとき(目安50件超)は、`source_note` の書名ごとに分けて、1バッチ50件前後にする。ユーザーが「分割して」と言ったら、バッチごとに別セッションで並行して実行する(行が重ならないように分ける)。
- 10〜15件ずつ読んで調べ、まとめて書き込む。

## 調べ方

1. 行の `title`(多くは本の抜粋そのもの)と `explanation` から、検証できる主張を取り出す。研究・統計・歴史的事例・人物・出来事・制度が手がかりになる。
2. WebSearch(standard)で一次資料や信頼できる解説を探す。必要なら WebFetch で本文を確認する。
3. 書いてよいのは、検索結果や取得ページで実際に確認したことだけ。URLも、実際に出たものだけ。
4. 次のような主張は、裏づけを探しても書かない(null のままにするか、下の「見送り」を書く):
   - 助言・価値観・一般論(「〜すべき」「〜が大切」)
   - 著者の経験談や解釈
   - 出典が曖昧で、どの研究・出来事を指すか特定できないもの

## 書き方

1行あたり日本語で約600字まで(上限5000字)。事実と数値、そのURLを改行して並べる。

```
(確認できた事実と数値。年・人名・数値は資料のとおりに)
https://（確認したURL）
（注記:下の該当するものを1文）
```

注記のルール:
- 二次情報だけのとき:「二次報道経由、原資料は未確認」のように明記する。
- 資料間で年や数値が食い違うとき:「資料により年が異なる(1828/1834/1835)」のように明記する。
- 本書の主張そのもので、Webでは検証できない部分があるとき:「本書の主張で、ここでは裏づけを取っていない」と1文添える。
- 推測、創作、それらしい数字は書かない。

### 見送り(裏づけが取れなかった行)

null のままにせず、次の一文を書く。日付は調査した日(JST)にする。

```
YYYY-MM-DDに調査したが、Webで裏づけとなる出典・データを確認できなかった。
```

これで「未調査」と「調査済みで出典なし」を区別できる。

## 書き込み

`execute_sql` で、他の列は触らずに更新する。複数行は values リストでまとめ、本文は `$$` ドルクォートで囲む。

```sql
update knowledge k set claim_evidence = v.e
from (values
  ('<uuid>'::uuid, $$本文$$),
  ('<uuid>'::uuid, $$本文$$)
) as v(id, e)
where k.id = v.id and k.knowledge_kind = '著者の主張' and k.claim_evidence is null
returning k.id;
```

- 再調査で上書きするときだけ、`k.claim_evidence is null` の代わりに `k.claim_evidence like '%に調査したが、Webで裏づけとなる出典・データを確認できなかった。'` を条件にする。URL付きの根拠は上書きしない。
- 書き込みは `content_version` を進めるので、生成済みで未回答の問題が失効する。回答済みの記録は変わらない。ユーザーが大量更新を依頼したときは、この点を一言伝える。
- `returning` の件数が、書こうとした件数と合うか確認する。

## 終わったら

次を報告する。
- 書いた件数(URL付き)/見送った件数(「出典なし」の注記)
- 見送りが多かった理由の傾向(例:助言や一般論が多かった)
- 二次情報のみで書いた件数

検証クエリの例:

```sql
select count(*) total, count(claim_evidence) filled,
  count(*) filter (where claim_evidence ~ 'https?://') with_url,
  count(*) filter (where claim_evidence like '%に調査したが、Webで裏づけとなる出典・データを確認できなかった。') no_source
from knowledge where knowledge_kind = '著者の主張';
```
