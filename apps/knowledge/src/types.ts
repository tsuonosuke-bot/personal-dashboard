import type { Tables } from "../../../packages/database-types/database.types";

/** DB の knowledge.mastery 制約で許可されている値。 */
export type Mastery = "未学習" | "学習中" | "習得中" | "定着";

/** 同じ期限内での出題順を調整するナレッジの優先度。 */
export type KnowledgePriority = "最高" | "高" | "中" | "低" | "最低";
export type KnowledgeKind = "未分類" | "事実" | "著者の主張" | "自分のメモ";

/** 誤答後の再学習段階。recognition=再認、recall=自由想起。 */
export type RelearningStage = "recognition" | "recall";

/** API columns from the generated DB row; auto_tags is an enrichment. */
export interface Knowledge extends Pick<Tables<"knowledge">,
  | "id" | "title" | "explanation" | "source_note" | "claim_evidence" | "category"
  | "ef" | "reps" | "interval_days" | "times_asked" | "times_correct" | "learned_on"
  | "last_asked_on" | "tags" | "accuracy" | "next_review_on" | "next_review_at"
  | "stability_hours" | "last_reviewed_at" | "mastery_streak" | "archived"
  | "created_at" | "content_version"
> {
  knowledge_kind: KnowledgeKind;
  mastery: Mastery;
  priority: KnowledgePriority;
  relearning_stage: RelearningStage | null;
  /** 自動タグは関連テーブルからAPIが補完する。 */
  auto_tags: string[];
}

export interface QuizLog extends Pick<Tables<"quiz_log">,
  | "id" | "knowledge_id" | "asked_on" | "quality" | "format" | "note" | "created_at"
  | "question" | "user_answer" | "correct_answer" | "explanation" | "answered_at"
  | "confirmed_at" | "review_queue_id"
> {
  verdict: QuizVerdict;
}

/** 新規更新数と、DBの再読取で確認済みと検証できたIDは区別する。 */
export interface ReviewConfirmation {
  confirmed: number;
  confirmedIds: number[];
}

/** 復習キューの件数と、直近の生成・採点バッチの結果。 */
export interface ReviewQueueStatus {
  ready_total: number;
  ready_due: number;
  waiting_grading: number;
  grading_errors: number;
  unconfirmed_results: number;
  queue_limit: number;
  queue_full: boolean;
  last_generate: { at: string | null; status: string | null; added: number | null; note: string | null } | null;
  last_grade: { at: string | null; status: string | null } | null;
  /** 問題を作り直しても条件を満たさず、生成を保留しているカードの数。 */
  generation_held: number;
}

/** 問題を作り直しても条件を満たさず、生成を保留しているカード。 */
export interface ReviewGenerationHold {
  knowledge_id: string;
  title: string;
  category: string;
  /** 連続で作れなかった回数。1回の失敗は、その場の作り直しを含めた2回の生成。 */
  failure_count: number;
  last_reason: string;
  /** 最後に不採用になった問題文。AIが問題文を返さなかったときはnull。 */
  last_question: string | null;
  last_failed_at: string;
  /** この時刻を過ぎると、次の生成バッチでまた作り直す。 */
  retry_after: string;
}

/** キューから出題された1問。正解の選択肢は含まない。 */
export interface ReviewQuestion {
  id: number;
  knowledge_id: string;
  format: QuizFormat;
  question: string;
  choices: string[] | null;
  category: string;
}

/**
 * ナレッジごとの出題設定。target・answer はこのナレッジで毎回問うことと、その答え。
 * まだ決まっていなければnull（次の出題でAIが本文の中心から選ぶ）。instruction は自分で残した出題の指示。
 */
export interface ReviewTargetSettings {
  target: string | null;
  answer: string | null;
  answer_kind: "short" | "explain" | null;
  /** ai はAIが選んだ対象（本文を編集すると選び直す）、user は自分で書いた対象。 */
  target_source: "ai" | "user" | null;
  instruction: string | null;
}

/** keep は今の対象のまま、set は書いた内容を自分の対象にする、clear はAIに選び直させる。 */
export type ReviewTargetAction = "keep" | "set" | "clear";

export interface ReviewTargetEdit {
  target_action: ReviewTargetAction;
  target?: string;
  answer?: string;
  /** set のときの答え方。short は一言、explain は説明。 */
  answer_kind?: "short" | "explain";
  instruction: string | null;
}

/**
 * 問いを直したとき、その問題をどうしたか。discarded は出題中に取り下げた、withdrawn は採点前の回答を
 * 記録せずに取り消した、kept は回答を残した（記録する）、already_graded は採点が始まっていて取り消せなかった。
 */
export type QuestionFixRemoval = "discarded" | "withdrawn" | "kept" | "already_graded";

export interface QuestionFixResult {
  removal: QuestionFixRemoval;
  target: ReviewTargetSettings;
  /** その場で作り直した問題。作れなかったらnull（次の問題生成で作る）。 */
  question: ReviewQuestion | null;
  note: string | null;
}

/** AIが「独立した事実を複数含む」と判定し、分けるかどうかをまだ決めていないカード。 */
export interface SplitCandidate {
  id: string;
  title: string;
  explanation: string | null;
  category: string;
  mastery: string;
  times_asked: number;
  /** 判定した時点の本文のキー。分ける前に本文が編集されていないかの確認に使う。 */
  content_key: string | null;
}

/** 分けたあとの1枚。target・answer はそのカードで毎回問うことと、その答え。 */
export interface SplitCardDraft {
  title: string;
  explanation: string;
  target: string;
  answer: string;
}

/** 分割のつながり。parent は分ける前の元のナレッジ、children はそこから分けたカード。 */
export interface KnowledgeSplitLinks {
  parent: { id: string; title: string } | null;
  children: { id: string; title: string; mastery: string; archived: boolean }[];
}

/** 回答の受付結果。四択と無回答はその場で記録された結果を持つ。 */
export interface ReviewAnswerResult {
  id: number;
  status: string;
  /** 問題を作ったときの想定解。回答直後の答え合わせに使う。古い問題ではnull。 */
  expected_answer: string | null;
  result: {
    quiz_log_id: number | null;
    quality: number;
    verdict: QuizVerdict;
    correct_answer: string;
    explanation: string;
  } | null;
}

export type PendingReviewStatus = "answered" | "grading" | "error";

/** 採点待ち・採点中・採点エラーの回答。 */
export interface PendingReviewAnswer {
  id: number;
  knowledge_id: string;
  format: string;
  question: string;
  answer_text: string;
  answered_at: string;
  status: PendingReviewStatus;
  last_error: string | null;
}

/** 生成・採点バッチの実行結果。busyは同じ種類のバッチが実行中だったことを表す。 */
export interface ReviewBatchSummary {
  kind: "generate" | "grade";
  status: "succeeded" | "skipped" | "failed" | "busy";
  processed: number;
  succeeded: number;
  failed: number;
  note: string | null;
  followUp?: ReviewBatchSummary;
}

/** 意味検索（#45）で横断する種類。 */
export type SemanticSourceType = "knowledge" | "insight" | "journal";

export interface SemanticSearchResult {
  source_type: SemanticSourceType;
  /** ナレッジのuuid、示唆のid、日記の日付（YYYY-MM-DD）。 */
  source_id: string;
  /** ナレッジと示唆はナレッジの題名、日記は「YYYY-MM-DDの日記」。 */
  title: string;
  /** ナレッジの説明、示唆の本文、日記の要約。 */
  body: string;
  /** ナレッジのカテゴリ、日記のテーマなど。 */
  meta: string | null;
  /** ナレッジと示唆で開くナレッジ。日記はnull。 */
  knowledge_id: string | null;
  entry_date: string | null;
  /** コサイン類似度（1に近いほど近い）。 */
  similarity: number;
}

export interface SemanticIndexStatus {
  model: string;
  /** サーバーにVOYAGE_API_KEYが設定されているか。 */
  configured: boolean;
  items: { source_type: SemanticSourceType; total: number; embedded: number; last_embedded_at: string | null }[];
}

export interface EmbeddingBatchSummary {
  status: "succeeded" | "skipped" | "failed";
  picked: number;
  saved: number;
  tokens: number;
  note: string | null;
}

/** 答え合わせ画面の「関連」欄（#97）。そのナレッジに意味の近いナレッジ・示唆・問い。 */
export interface RelatedItem {
  kind: "knowledge" | "insight" | "question";
  item_id: string;
  title: string;
  body: string;
  knowledge_id: string | null;
  similarity: number;
}

/** 問いにAIが集めた材料（#95）。外したものは excluded に入り、二度と materials には出ない。 */
export interface QuestionMaterials {
  materials: SemanticSearchResult[];
  excluded: { source_type: SemanticSourceType; source_id: string; title: string; body: string; excluded_at: string }[];
  /** 材料を集められなかった理由（キー未設定など）。集められたときはnull。 */
  note: string | null;
}

/** ノートの一覧（#96）。問いと、自動タグの語彙から作ったテーマ。 */
export interface NoteTopic {
  kind: "question" | "theme";
  /** 問いはid、テーマはタグ名。 */
  key: string;
  title: string;
  guiding_question: string | null;
  knowledge_count: number;
  insight_count: number;
  journal_count: number;
  /** 問い文のembeddingがまだ無いときはfalse（件数は自分で入れた示唆だけ。ノートを開くと集まる）。 */
  materials_ready: boolean;
}

/** なぜテーマのノートに入ったか。 */
export type ThemeOrigin = "own_tag" | "auto_tag" | "tagged_knowledge" | "nearby";

export interface ThemeMaterial extends Omit<SemanticSearchResult, "similarity"> {
  /** テーマとの意味の近さ。自分で付けたタグのナレッジなどはnull。 */
  similarity: number | null;
  origin: ThemeOrigin;
}

/** テーマのノート。外したもの（示唆・日記）は excluded に入り、二度と materials には出ない。 */
export interface ThemeNote {
  tag: string;
  materials: ThemeMaterial[];
  excluded: QuestionMaterials["excluded"];
}

/** 習熟度の変更履歴。is_baselineは記録開始時点の状態。 */
export interface MasteryHistoryEvent {
  id: number;
  knowledge_id: string;
  to_mastery: Mastery;
  is_baseline: boolean;
  changed_at: string;
}

/** 復習スケジュールとは独立して記録する英会話練習の種別。 */
export type SpeakingPracticeType = "instant_composition" | "read_aloud";

export type SpeakingPracticeMode = "mixed" | SpeakingPracticeType;

/** 英会話練習後の自己評価。 */
export type SpeakingPracticeRating = "smooth" | "almost" | "retry";

/** AIがナレッジを基に生成した、1件分の発話練習カード。 */
export interface SpeakingPracticePrompt {
  knowledge_id: string;
  practice_type: SpeakingPracticeType;
  /** 瞬間英作文では出題文、音読では英語例文の自然な日本語訳。 */
  prompt_ja: string;
  /** 元の表現を実際のビジネス場面で使った短い英語例文。 */
  target_en: string;
}

export interface SpeakingPracticeStart {
  items: SpeakingPracticePrompt[];
  partial?: boolean;
  requested_count?: number;
  missing_knowledge_ids?: string[];
}

export interface SpeakingPracticeLog {
  id: number;
  attempt_id: string;
  session_id: string;
  knowledge_id: string;
  practice_type: SpeakingPracticeType;
  rating: SpeakingPracticeRating;
  answer_text: string | null;
  repetitions: number;
  practiced_at: string;
}

export interface SpeakingPracticeWrite {
  attempt_id: string;
  session_id: string;
  knowledge_id: string;
  practice_type: SpeakingPracticeType;
  rating: SpeakingPracticeRating;
  answer_text: string | null;
  repetitions: number;
}

export type QuizVerdict = "正解" | "不正解" | "部分正解";

export type ReviewFilter = "all" | "today" | "overdue" | "due";
export type SortKey = "created_at" | "title" | "category" | "mastery" | "priority" | "accuracy" | "next_review_on";
export type SortDirection = "asc" | "desc";

export interface Filters {
  search: string;
  category: string;
  knowledge_kind: string;
  mastery: string;
  priority: string;
  review: ReviewFilter;
}

export interface SortState {
  key: SortKey;
  direction: SortDirection;
}

export interface KnowledgeDraft {
  title: string;
  explanation: string | null;
  source_note: string | null;
  claim_evidence: string | null;
  category: string;
  knowledge_kind: KnowledgeKind;
  mastery: Mastery;
  priority: KnowledgePriority;
  tags: string[];
  next_review_on: string | null;
}

/** DB の quiz_log.format 制約のうち、ダッシュボードから出題できる形式。 */
export type QuizFormat = "一問一答" | "四択" | "記述説明" | "産出";


export interface DailyReviewCategoryCount {
  category: string;
  count: number;
}

export interface DailyReviewStatus {
  review_on: string;
  limit: number;
  total: number;
  completed: number;
  completed_unique: number;
  remaining: number;
  due_total: number;
  overdue_total: number;
  retry_ready: number;
  retry_waiting: number;
  next_retry_at: string | null;
  remaining_by_category: DailyReviewCategoryCount[];
  /** 1日に日次キューへ入れる未出題カードの上限 */
  new_limit: number;
  /** 期限到来済みだが上限のため明日以降へ回した未出題カード */
  new_held: number;
}


/** ナレッジごとに残す「自分にとってどう役立つか」の付箋。出題・採点には使わない。 */
export interface KnowledgeInsight {
  id: number;
  knowledge_id: string;
  body: string;
  created_at: string;
  updated_at: string;
}

/** 自分で名付けた問い。示唆そのものは既存のknowledge_insightsを参照する。 */
export interface InsightGroup {
  id: number;
  title: string;
  guiding_question: string;
  created_at: string;
  updated_at: string;
}

export interface InsightGroupMember {
  group_id: number;
  insight_id: number;
}

export interface InsightTheme {
  title: string;
  /** 問いとして保存するときの問い文の下書き。空文字のこともある。 */
  guiding_question: string;
  summary: string;
  importance: string;
  insight_ids: number[];
}

export interface InsightAnalysis {
  themes: InsightTheme[];
  analyzed_count: number;
  input_hash?: string;
  analyzed_at?: string;
  reused?: boolean;
  saved?: boolean;
}
