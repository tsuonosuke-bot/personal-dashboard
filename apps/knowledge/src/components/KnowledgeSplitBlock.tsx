import { useEffect, useState } from "react";
import { getKnowledgeSplit } from "../lib/api";
import type { Knowledge, KnowledgeSplitLinks } from "../types";
import { SplitEditor } from "./SplitEditor";

interface Props {
  knowledge: Knowledge;
  /** 渡したときだけ「このカードを分ける」を出す。分けたあとにナレッジの一覧を読み直す。 */
  onSplit?: () => void | Promise<void>;
}

/** ナレッジ詳細の分割の欄。元のナレッジ・分けたカードを示し、まだ分けていなければ分けられる。 */
export function KnowledgeSplitBlock({ knowledge, onSplit }: Props) {
  const [links, setLinks] = useState<KnowledgeSplitLinks | null>(null);
  const [splitting, setSplitting] = useState(false);

  useEffect(() => {
    let active = true;
    setLinks(null);
    getKnowledgeSplit(knowledge.id)
      .then((loaded) => {
        if (active) setLinks(loaded);
      })
      // 分割の情報が読めなくても詳細は使えるので、この欄だけ出さない。
      .catch(() => {
        if (active) setLinks({ parent: null, children: [] });
      });
    return () => {
      active = false;
    };
  }, [knowledge.id]);

  if (!links) return null;
  const canSplit =
    Boolean(onSplit) && !knowledge.archived && links.parent === null && links.children.length === 0;
  if (!links.parent && links.children.length === 0 && !canSplit) return null;

  return (
    <div className="content-block">
      {links.parent && (
        <>
          <h3>元のナレッジ</h3>
          <p>{links.parent.title}</p>
        </>
      )}
      {links.children.length > 0 && (
        <>
          <h3>分けたカード</h3>
          <ul className="split-children">
            {links.children.map((child) => (
              <li key={child.id}>
                <span>{child.title}</span>
                <span className={`mastery-pill mastery-${child.mastery}`}>{child.mastery}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {canSplit &&
        (splitting ? (
          <SplitEditor
            knowledgeId={knowledge.id}
            contentVersion={knowledge.content_version}
            onCancel={() => setSplitting(false)}
            onDone={() => {
              setSplitting(false);
              void onSplit?.();
            }}
          />
        ) : (
          <button type="button" className="text-button" onClick={() => setSplitting(true)}>
            このカードを分ける
          </button>
        ))}
    </div>
  );
}
