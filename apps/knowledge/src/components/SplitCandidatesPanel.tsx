import { useCallback, useEffect, useRef, useState } from "react";
import { getSplitCandidates, keepKnowledgeUnsplit, runSplitCheck } from "../lib/api";
import type { SplitCandidate } from "../types";
import { SplitEditor } from "./SplitEditor";

interface Props {
  /** 分けたあと。ナレッジの一覧を読み直す（元のナレッジはアーカイブされ、分けたカードが増える）。 */
  onSplit: () => void | Promise<void>;
}

/**
 * 分ける候補。AIが「独立した事実を複数含む」と判定したカードを並べ、1枚ずつ「分ける」か「そのまま」を決める。
 * 未判定のカードは「AIで判定する」で20件ずつ判定する。
 */
export function SplitCandidatesPanel({ onSplit }: Props) {
  const [items, setItems] = useState<SplitCandidate[] | null>(null);
  const [unchecked, setUnchecked] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [splittingId, setSplittingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const loaded = await getSplitCandidates();
      setItems(loaded.items);
      setUnchecked(loaded.unchecked);
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "分ける候補を読み込めませんでした。");
    }
  }, []);

  /** 画面を離れたら、続きの判定を止める。 */
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

  /** 未判定がなくなるまで20件ずつ判定する。途中で失敗したら止めて、判定できた分を表示する。 */
  const check = async () => {
    setChecking(true);
    setError(null);
    try {
      let remaining = unchecked;
      while (remaining > 0 && mounted.current) {
        const result = await runSplitCheck();
        remaining = result.unchecked;
        setUnchecked(remaining);
        if (result.checked === 0) break;
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "判定できませんでした。");
    } finally {
      setChecking(false);
      await load();
    }
  };

  const keep = async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      await keepKnowledgeUnsplit(id);
      setItems((list) => list?.filter((item) => item.id !== id) ?? list);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "保存できませんでした。");
    } finally {
      setBusyId(null);
    }
  };

  const finishSplit = async (id: string) => {
    setSplittingId(null);
    setItems((list) => list?.filter((item) => item.id !== id) ?? list);
    await onSplit();
  };

  return (
    <section className="split-candidates card" aria-label="分ける候補">
      {error && (
        <p className="err compact" role="alert">
          {error}
        </p>
      )}
      <div className="split-candidates-head">
        <span className="muted">{unchecked > 0 ? `未判定 ${unchecked}件` : "すべて判定済み"}</span>
        {unchecked > 0 && (
          <button type="button" onClick={() => void check()} disabled={checking}>
            {checking ? `判定中… 残り${unchecked}件` : "AIで判定する"}
          </button>
        )}
      </div>
      {items === null && !error && (
        <p className="muted" role="status">
          読み込み中…
        </p>
      )}
      {items?.length === 0 && <p className="muted">分ける候補はありません。</p>}
      <ul className="split-candidate-list">
        {items?.map((item) => (
          <li key={item.id} className="split-candidate">
            <div className="split-candidate-title">
              <strong>{item.title}</strong>
              <span className="tag">{item.category}</span>
            </div>
            {item.explanation && <p className="split-candidate-text">{item.explanation}</p>}
            {splittingId === item.id ? (
              <SplitEditor
                knowledgeId={item.id}
                contentKey={item.content_key}
                onCancel={() => setSplittingId(null)}
                onDone={() => void finishSplit(item.id)}
              />
            ) : (
              <div className="quiz-question-actions">
                <span className="action-spacer" />
                <button
                  type="button"
                  className="text-button"
                  disabled={busyId === item.id || splittingId !== null}
                  onClick={() => void keep(item.id)}
                >
                  そのまま
                </button>
                <button
                  type="button"
                  className="primary-button"
                  disabled={busyId === item.id || splittingId !== null}
                  onClick={() => setSplittingId(item.id)}
                >
                  分ける
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
