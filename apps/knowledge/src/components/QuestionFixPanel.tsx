import { useEffect, useId, useState } from "react";
import { getReviewTarget } from "../lib/api";
import type { ReviewTargetAction, ReviewTargetEdit, ReviewTargetSettings } from "../types";

/** 問いを直すときの段階。question は回答前、answered は採点待ち、graded は記録済み、settings はナレッジ詳細から。 */
export type QuestionFixPhase = "question" | "answered" | "graded" | "settings";

/** 指示欄に足す定型文。押すと指示欄の末尾に入る（同じ文は二度入れない）。 */
const QUICK_REASONS: { label: string; phrase: string; retarget?: boolean }[] = [
  { label: "問うポイントが違う", phrase: "問うポイントが違う。", retarget: true },
  { label: "答えが1つに決まらない", phrase: "答えが1つに決まるよう手がかりを足してほしい。" },
  { label: "答えが見えている", phrase: "問題文に答えが出ないようにしてほしい。" },
  { label: "本文にないことを聞いている", phrase: "本文に書かれていることだけを聞いてほしい。" },
];

const MAX_TARGET_CHARS = 300;
const MAX_ANSWER_CHARS = 500;
const MAX_INSTRUCTION_CHARS = 1_000;

interface Props {
  knowledgeId: string;
  phase: QuestionFixPhase;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (edit: ReviewTargetEdit, withdraw: boolean) => void;
}

/**
 * 意図と違う問いを直す欄。このカードで毎回問うこと（問う対象）と、出題への指示を直す。
 * 回答前は問う対象に答えが書かれているので、開くまで隠す。
 */
export function QuestionFixPanel({ knowledgeId, phase, busy, onCancel, onSubmit }: Props) {
  const headingId = useId();
  const [settings, setSettings] = useState<ReviewTargetSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [action, setAction] = useState<ReviewTargetAction>("keep");
  const [target, setTarget] = useState("");
  const [answer, setAnswer] = useState("");
  const [answerKind, setAnswerKind] = useState<"short" | "explain">("short");
  const [instruction, setInstruction] = useState("");
  const [withdraw, setWithdraw] = useState(true);
  const [showTarget, setShowTarget] = useState(phase !== "question");

  useEffect(() => {
    let active = true;
    getReviewTarget(knowledgeId)
      .then((loaded) => {
        if (!active) return;
        setSettings(loaded);
        setTarget(loaded.target ?? "");
        setAnswer(loaded.answer ?? "");
        setAnswerKind(loaded.answer_kind ?? "short");
        setInstruction(loaded.instruction ?? "");
      })
      .catch((caught: unknown) => {
        if (active)
          setLoadError(
            caught instanceof Error ? caught.message : "出題設定を読み込めませんでした。",
          );
      });
    return () => {
      active = false;
    };
  }, [knowledgeId]);

  const hasTarget = Boolean(settings?.target);
  const addReason = (reason: (typeof QUICK_REASONS)[number]) => {
    setInstruction((current) => {
      if (current.includes(reason.phrase)) return current;
      return current.trim() ? `${current.trim()}\n${reason.phrase}` : reason.phrase;
    });
    // 問うポイントが違うなら、今の対象のままにはしない（書き換え中ならそのまま）。
    if (reason.retarget && hasTarget && action === "keep") setAction("clear");
  };

  const setInvalid = action === "set" && (!target.trim() || !answer.trim());
  const submit = () => {
    if (setInvalid || busy) return;
    onSubmit(
      {
        target_action: action,
        ...(action === "set"
          ? { target: target.trim(), answer: answer.trim(), answer_kind: answerKind }
          : {}),
        instruction: instruction.trim() || null,
      },
      phase === "answered" && withdraw,
    );
  };

  const submitLabel =
    phase === "question"
      ? "直して作り直す"
      : phase === "answered" && withdraw
        ? "記録せずに作り直す"
        : "保存する";

  return (
    <section className="question-fix" aria-labelledby={headingId}>
      <h3 id={headingId}>{phase === "settings" ? "出題設定を直す" : "問いを直す"}</h3>
      {loadError && (
        <p className="err compact" role="alert">
          {loadError}
        </p>
      )}

      <div className="filter-chips question-fix-reasons">
        {QUICK_REASONS.map((reason) => (
          <button
            key={reason.label}
            type="button"
            className="filter-chip"
            disabled={busy}
            onClick={() => addReason(reason)}
          >
            {reason.label}
          </button>
        ))}
      </div>

      <div className="question-fix-target">
        <span className="question-fix-label">このカードで問うこと</span>
        {settings === null && !loadError && <p className="muted">読み込み中…</p>}
        {settings !== null && !showTarget && hasTarget && (
          <button type="button" className="text-button" onClick={() => setShowTarget(true)}>
            表示する（答えが見えます）
          </button>
        )}
        {settings !== null && (showTarget || !hasTarget) && (
          <>
            {hasTarget && action !== "set" && (
              <p className="question-fix-current">
                {settings.target}
                <span>答え: {settings.answer}</span>
              </p>
            )}
            {!hasTarget && action !== "set" && <p className="muted">まだ決まっていません</p>}
            {/* 対象がまだなければ「自分で書く」だけ。あれば、そのまま・選び直し・自分で書くから選ぶ。 */}
            {hasTarget ? (
              <div className="question-fix-actions" role="radiogroup" aria-label="問うことの扱い">
                {(
                  [
                    ["keep", "このまま"],
                    ["clear", "AIに選び直してもらう"],
                    ["set", "自分で書く"],
                  ] as const
                ).map(([value, label]) => (
                  <label key={value}>
                    <input
                      type="radio"
                      name={`${headingId}-action`}
                      checked={action === value}
                      disabled={busy}
                      onChange={() => setAction(value)}
                    />
                    {label}
                  </label>
                ))}
              </div>
            ) : (
              <div>
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  onClick={() => setAction(action === "set" ? "keep" : "set")}
                >
                  {action === "set" ? "書くのをやめる" : "自分で書く"}
                </button>
              </div>
            )}
            {action === "set" && (
              <div className="question-fix-fields">
                <label className="field">
                  問うこと
                  <input
                    value={target}
                    maxLength={MAX_TARGET_CHARS}
                    disabled={busy}
                    placeholder="例: 金利上昇で銀行株が恩恵を受ける理由"
                    onChange={(event) => setTarget(event.target.value)}
                  />
                </label>
                <label className="field">
                  答え
                  <input
                    value={answer}
                    maxLength={MAX_ANSWER_CHARS}
                    disabled={busy}
                    placeholder="例: 貸出と預金の利ざやが広がるから"
                    onChange={(event) => setAnswer(event.target.value)}
                  />
                </label>
                {/* 答えの種類で、定着後の形式（一問一答か記述説明か）が決まる。 */}
                <div className="question-fix-actions" role="radiogroup" aria-label="答え方">
                  {(
                    [
                      ["short", "一言で答える"],
                      ["explain", "説明で答える"],
                    ] as const
                  ).map(([value, label]) => (
                    <label key={value}>
                      <input
                        type="radio"
                        name={`${headingId}-kind`}
                        checked={answerKind === value}
                        disabled={busy}
                        onChange={() => setAnswerKind(value)}
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <label className="field">
        出題への指示
        <textarea
          rows={3}
          value={instruction}
          maxLength={MAX_INSTRUCTION_CHARS}
          disabled={busy}
          placeholder="どう聞いてほしいか（例: 具体的な場面から聞いてほしい）"
          onChange={(event) => setInstruction(event.target.value)}
        />
      </label>

      {phase === "answered" && (
        <label className="question-fix-withdraw">
          <input
            type="checkbox"
            checked={withdraw}
            disabled={busy}
            onChange={(event) => setWithdraw(event.target.checked)}
          />
          この回答は記録しない
        </label>
      )}

      <div className="quiz-question-actions">
        <span className="action-spacer" />
        <button type="button" className="text-button" onClick={onCancel} disabled={busy}>
          やめる
        </button>
        <button
          type="button"
          className="primary-button"
          onClick={submit}
          disabled={busy || setInvalid || settings === null}
        >
          {busy ? "保存中…" : submitLabel}
        </button>
      </div>
    </section>
  );
}
