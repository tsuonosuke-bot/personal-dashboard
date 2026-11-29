import { useEffect, useState } from "react";
import { splitKnowledge, suggestKnowledgeSplit } from "../lib/api";
import type { SplitCardDraft } from "../types";

const MIN_CARDS = 2;
const MAX_CARDS = 10;
const EMPTY_CARD: SplitCardDraft = { title: "", explanation: "", target: "", answer: "" };

interface Props {
  knowledgeId: string;
  /** 開いた時点の版。分ける前に編集されていたら、DBが分割を断る。 */
  contentVersion: number;
  onCancel: () => void;
  /** 分け終えたとき。元のナレッジはアーカイブされ、分けたカードが新しくできている。 */
  onDone: () => void;
}

/**
 * 1枚のカードを、事実1つずつのカードに分ける。AIの案を読み込み、確認・編集してから分ける。
 * 分けたカードは新しいカードとして四択から出題され、元のナレッジは出題から外れる（アーカイブ）。
 */
export function SplitEditor({ knowledgeId, contentVersion, onCancel, onDone }: Props) {
  const [cards, setCards] = useState<SplitCardDraft[] | null>(null);
  const [version, setVersion] = useState(contentVersion);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    suggestKnowledgeSplit(knowledgeId)
      .then((suggestion) => {
        if (!active) return;
        setCards(suggestion.cards.slice(0, MAX_CARDS));
        setVersion(suggestion.content_version);
      })
      .catch((caught: unknown) => {
        if (!active) return;
        setError(caught instanceof Error ? caught.message : "分け方の案を作れませんでした。");
        setCards([{ ...EMPTY_CARD }, { ...EMPTY_CARD }]);
      });
    return () => {
      active = false;
    };
  }, [knowledgeId]);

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
      {cards === null && (
        <p className="muted" role="status">
          分け方の案を作っています…
        </p>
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
              maxLength={10_000}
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
    </div>
  );
}
