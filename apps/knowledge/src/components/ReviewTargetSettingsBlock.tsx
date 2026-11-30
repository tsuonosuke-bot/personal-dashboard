import { useEffect, useState } from "react";
import { getReviewTarget, saveReviewTarget } from "../lib/api";
import type { ReviewTargetEdit, ReviewTargetSettings } from "../types";
import { QuestionFixPanel } from "./QuestionFixPanel";

/**
 * ナレッジ詳細の「出題設定」。このカードで毎回問うことと、出題への指示を見る・直す。
 * 保存しても出題待ちの問題は作り直さず、次に作る問題から反映される。
 */
export function ReviewTargetSettingsBlock({ knowledgeId }: { knowledgeId: string }) {
  const [settings, setSettings] = useState<ReviewTargetSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    setSettings(null);
    setError(null);
    getReviewTarget(knowledgeId)
      .then((loaded) => {
        if (active) setSettings(loaded);
      })
      .catch((caught: unknown) => {
        if (active)
          setError(caught instanceof Error ? caught.message : "出題設定を読み込めませんでした。");
      });
    return () => {
      active = false;
    };
  }, [knowledgeId]);

  const save = async (edit: ReviewTargetEdit) => {
    setSaving(true);
    setError(null);
    try {
      setSettings(await saveReviewTarget(knowledgeId, edit));
      setEditing(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "出題設定を保存できませんでした。");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="content-block review-target-settings">
      {!editing && <h3>出題設定</h3>}
      {error && (
        <p className="err compact" role="alert">
          {error}
        </p>
      )}
      {editing ? (
        <QuestionFixPanel
          knowledgeId={knowledgeId}
          phase="settings"
          busy={saving}
          onCancel={() => setEditing(false)}
          onSubmit={(edit) => void save(edit)}
        />
      ) : (
        <>
          {settings === null && !error && <p className="muted">読み込み中…</p>}
          {settings !== null && (
            <dl>
              <dt>問うこと</dt>
              <dd>{settings.target ?? "まだ決まっていません"}</dd>
              {settings.answer && (
                <>
                  <dt>答え</dt>
                  <dd>{settings.answer}</dd>
                </>
              )}
              {settings.instruction && (
                <>
                  <dt>出題への指示</dt>
                  <dd>{settings.instruction}</dd>
                </>
              )}
            </dl>
          )}
          <div>
            <button
              type="button"
              className="text-button"
              onClick={() => setEditing(true)}
              disabled={settings === null && !error}
            >
              出題設定を直す
            </button>
          </div>
        </>
      )}
    </div>
  );
}
