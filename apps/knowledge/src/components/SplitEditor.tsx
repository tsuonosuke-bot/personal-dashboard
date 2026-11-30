import { useEffect, useState } from "react";
import { splitKnowledge, suggestKnowledgeSplit } from "../lib/api";
import type { SplitCardDraft } from "../types";

const MIN_CARDS = 2;
const MAX_CARDS = 10;
const EMPTY_CARD: SplitCardDraft = { title: "", explanation: "", target: "", answer: "" };

interface Props {
  knowledgeId: string;
  /** 開いた時点の本文のキー。分ける前に本文が編集されていたら、DBが分割を断る。分からなければnull。 */
  contentKey: string | null;
  onCancel: () => void;
  /** 分け終えたとき。元のナレッジはアーカイブされ、分けたカードが新しくできている。 */
  onDone: () => void;
}

/**
 * 1枚のカードを、事実1つずつのカードに分ける。AIの案を読み込み、確認・編集してから分ける。
 * 分けたカードは新しいカードとして四択から出題され、元のナレッジは出題から外れる（アーカイブ）。
 */
export function SplitEditor({ knowledgeId, contentKey, onCancel, onDone }: Props) {
  const [cards, setCards] = useState<SplitCardDraft[] | null>(null);
  const [version, setVersion] = useState(contentKey);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** AIの案を作れなかった。もう一度作るか、自分で書く。 */
  const [suggestFailed, setSuggestFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setCards(null);
    setError(null);
    setSuggestFailed(false);
    suggestKnowledgeSplit(knowledgeId)
      .then((suggestion) => {
        if (!active) return;
        setCards(suggestion.cards.slice(0, MAX_CARDS));
        setVersion(suggestion.content_key ?? contentKey);
      })
      .catch((caught: unknown) => {
        if (!active) return;
        setError(caught instanceof Error ? caught.message : "分け方の案を作れませんでした。");
        setSuggestFailed(true);
      });
    return () => {
      active = false;
    };
  }, [knowledgeId, attempt]);

  const update = (index: number, field: keyof SplitCardDraft, value: string) => {
    setCards(
      (list) => list?.map((card, i) => (i === index ? { ...card, [field]: value } : card)) ?? list,
    );
  };
  const filled =
    cards?.every((card) => card.title.trim() && card.target.trim() && card.answer.trim()) ?? false;
  const canSplit = cards !== null && cards.length >= MIN_CARDS && filled && !saving;

  const submit = async () => {
    if (!cards || !canSplit) return;
    setSaving(true);
    setError(null);
    try {
      await splitKnowledge(
        knowledgeId,
        version,
        cards.map((card) => ({
          title: card.title.trim(),
          explanation: card.explanation.trim(),
          target: card.target.trim(),
          answer: card.answer.trim(),
        })),
      );
      onDone();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "分けられませんでした。");
      setSaving(false);
    }
  };

  return (
    <div className="split-editor">
      {error && (
        <p className="err compact" role="alert">
          {error}
        </p>
      )}
      {cards === null && !suggestFailed && (
        <p className="muted" role="status">
          分け方の案を作っています…
        </p>
      )}
      {cards === null && suggestFailed && (
        <div className="quiz-question-actions">
          <button type="button" onClick={() => setAttempt((value) => value + 1)}>
            もう一度案を作る
          </button>
          <button
            type="button"
            className="text-button"
            onClick={() => setCards([{ ...EMPTY_CARD }, { ...EMPTY_CARD }])}
          >
            自分で書く
          </button>
          <span className="action-spacer" />
          <button type="button" className="text-button" onClick={onCancel}>
            やめる
          </button>
        </div>
      )}
      {cards?.map((card, index) => (
        <fieldset key={index} className="split-card" disabled={saving}>
          <legend>
            {index + 1}枚目
            {cards.length > MIN_CARDS && (
              <button
                type="button"
                className="text-button"
                onClick={() => setCards((list) => list?.filter((_, i) => i !== index) ?? list)}
              >
                外す
              </button>
            )}
          </legend>
          <label className="field">
            タイトル
            <input
              value={card.title}
              maxLength={200}
              onChange={(event) => update(index, "title", event.target.value)}
            />
          </label>
          <label className="field">
            説明
            <textarea
              rows={3}
              value={card.explanation}
              maxLength={800}
              onChange={(event) => update(index, "explanation", event.target.value)}
            />
          </label>
          <label className="field">
            問うこと
            <input
              value={card.target}
              maxLength={300}
              onChange={(event) => update(index, "target", event.target.value)}
            />
          </label>
          <label className="field">
            答え
            <input
              value={card.answer}
              maxLength={500}
              onChange={(event) => update(index, "answer", event.target.value)}
            />
          </label>
        </fieldset>
      ))}
      {cards !== null && (
        <div className="quiz-question-actions">
          {cards !== null && cards.length < MAX_CARDS && (
            <button
              type="button"
              className="text-button"
              disabled={saving}
              onClick={() => setCards((list) => (list ? [...list, { ...EMPTY_CARD }] : list))}
            >
              カードを足す
            </button>
          )}
          <span className="action-spacer" />
          <button type="button" className="text-button" onClick={onCancel} disabled={saving}>
            やめる
          </button>
          <button
            type="button"
            className="primary-button"
            onClick={() => void submit()}
            disabled={!canSplit}
          >
            {saving ? "分けています…" : `${cards?.length ?? 0}枚に分ける`}
          </button>
        </div>
      )}
    </div>
  );
}
