import type { InsightGroupStore } from "../hooks/useInsightGroups";
import type { InsightStore } from "../hooks/useInsights";
import type { OrganizeTab } from "../lib/dashboardRoute";
import { allTagNames } from "../lib/knowledge";
import type { Knowledge } from "../types";
import { InsightGroupsPanel } from "./InsightGroupsPanel";
import { InsightListPanel } from "./InsightListPanel";
import { NotesPanel, type NoteSelection } from "./NotesPanel";
import { SplitCandidatesPanel } from "./SplitCandidatesPanel";
import type { ReviewScope } from "./ReviewView";
import { TagGroupsPanel } from "./TagGroupsPanel";

interface Props {
  tab: OrganizeTab;
  questionId: number | null;
  /** 問い・示唆の出典表示にはアーカイブ済みも含めたナレッジを使う。 */
  allKnowledge: Knowledge[];
  /** タグは現役のナレッジだけを集計する。 */
  activeKnowledge: Knowledge[];
  insightStore: InsightStore;
  groupStore: InsightGroupStore;
  loading: boolean;
  error: string | null;
  onTabChange: (tab: OrganizeTab) => void;
  onOpenKnowledge: (item: Knowledge) => void;
  onExit: () => void;
  /** 整理の考え方や各タブの使い方はヘルプページに置き、ここからその節を開く。 */
  onOpenHelp: () => void;
  /** ノートタブ（#96）で開いているノート。 */
  noteSelection: NoteSelection | null;
  onNoteSelect: (selection: NoteSelection | null) => void;
  onReviewNote: (scope: ReviewScope) => void;
  onRemoveAutoTag: (knowledgeId: string, tag: string) => Promise<void>;
  onRestoreAutoTag: (knowledgeId: string, tag: string) => Promise<void>;
  sourceLoading: boolean;
  sourceError: string | null;
  onRetrySources: () => void;
  /** 分ける候補でカードを分けたあと、ナレッジの一覧を読み直す。 */
  onSplit: () => void | Promise<void>;
}

const TABS: { tab: OrganizeTab; label: string }[] = [
  { tab: "questions", label: "問い" },
  { tab: "insights", label: "示唆" },
  { tab: "tags", label: "タグ" },
  { tab: "notes", label: "ノート" },
  { tab: "split", label: "分ける候補" },
];

/** ナレッジ→示唆→問いを整理する画面。問い・示唆・タグを1ページのタブで切り替える。説明はヘルプページに置く。 */
export function OrganizeView({
  tab, questionId, allKnowledge, activeKnowledge, insightStore, groupStore, loading, error,
  onTabChange, onOpenKnowledge, onExit, onOpenHelp, noteSelection, onNoteSelect, onReviewNote, onRemoveAutoTag, onRestoreAutoTag,
  sourceLoading, sourceError, onRetrySources, onSplit,
}: Props) {
  // ノートは問いとテーマの数。テーマの数はノートの一覧を読むまで分からないので出さない。
  const counts: Record<OrganizeTab, number | null> = {
    notes: null,
    split: null,
    questions: groupStore.groups.length,
    insights: insightStore.insights.length,
    tags: new Set(activeKnowledge.flatMap((item) => allTagNames(item))).size,
  };

  return (
    <div className="quiz-page">
      <header className="quiz-header">
        <div className="quiz-header-row">
          <button className="text-button" onClick={onExit}>← ダッシュボードへ戻る</button>
          <button className="text-button" onClick={onOpenHelp}>使い方</button>
        </div>
        <h1>問い・示唆・タグ</h1>
      </header>
      <main className="quiz-body organize-view">
        <div className="organize-tabs card" role="group" aria-label="表示する内容">
          {TABS.map((item) => (
            <button key={item.tab} type="button" aria-pressed={tab === item.tab} onClick={() => onTabChange(item.tab)}>
              {item.label} {counts[item.tab] !== null && <span>{counts[item.tab]}</span>}
            </button>
          ))}
        </div>

        {sourceLoading && <p className="muted" role="status">出典を取得中…</p>}
        {sourceError && (
          <div className="err compact" role="alert">
            出典を取得できませんでした。{sourceError}
            <button type="button" onClick={onRetrySources} disabled={sourceLoading}>出典を再試行</button>
          </div>
        )}
        {tab === "notes" && (
          <NotesPanel
            knowledge={allKnowledge}
            insights={insightStore.insights}
            groupStore={groupStore}
            selection={noteSelection}
            onSelect={onNoteSelect}
            onOpenKnowledge={onOpenKnowledge}
            onReview={onReviewNote}
            onRemoveAutoTag={onRemoveAutoTag}
            onRestoreAutoTag={onRestoreAutoTag}
            sourceLoading={sourceLoading}
            sourceError={sourceError}
          />
        )}
        {tab === "split" && <SplitCandidatesPanel onSplit={onSplit} />}
        {tab === "questions" && (
          <InsightGroupsPanel
            key={questionId ?? "none"}
            knowledge={allKnowledge}
            insights={insightStore.insights}
            store={groupStore}
            initialGroupId={questionId}
          />
        )}
        {tab === "insights" && (
          <InsightListPanel knowledge={allKnowledge} store={insightStore} groupStore={groupStore} />
        )}
        {tab === "tags" && (
          <TagGroupsPanel
            knowledge={activeKnowledge}
            insights={insightStore.insights}
            loading={loading}
            error={error}
            onOpenKnowledge={onOpenKnowledge}
          />
        )}
      </main>
    </div>
  );
}
