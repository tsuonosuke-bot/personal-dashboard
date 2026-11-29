import type {
  DailyReviewStatus, InsightAnalysis, InsightGroup, InsightGroupMember, Knowledge, KnowledgeInsight, KnowledgeDraft, MasteryHistoryEvent, QuizLog, QuizVerdict,
  PendingReviewAnswer, ReviewAnswerResult, ReviewBatchSummary, ReviewConfirmation, ReviewGenerationHold, ReviewQuestion, ReviewQueueStatus,
  ReviewTargetEdit, ReviewTargetSettings, QuestionFixResult, SplitCandidate, SplitCardDraft, KnowledgeSplitLinks,
  SpeakingPracticeLog, SpeakingPracticeMode, SpeakingPracticeStart, SpeakingPracticeType,
  SpeakingPracticeWrite, EmbeddingBatchSummary, SemanticIndexStatus, SemanticSearchResult, SemanticSourceType, QuestionMaterials, RelatedItem, NoteTopic, ThemeNote,
} from "../types";
import {
  parseDailyReviewStatus,
  parseInsightAnalysis,
  parseInsightGroup,
  parseInsightGroupMember,
  parseKnowledgeInsight,
  parseKnowledge,
  parseMasteryHistoryEvent,
  parsePageEnvelope,
  parsePendingReviewAnswers,
  parseQuizLog,
  parseReviewAnswerResult,
  parseReviewBatchSummary,
  parseReviewConfirmation,
  parseReviewGenerationHolds,
  parseReviewQuestions,
  parseReviewQueueStatus,
  parseReviewTargetSettings,
  parseQuestionFixResult,
  parseSplitCandidates,
  parseSplitCheckResult,
  parseSplitSuggestion,
  parseKnowledgeSplitLinks,
  parseSpeakingPracticeLog,
  parseSpeakingPracticeStart,
  parseEmbeddingBatchSummary,
  parseSemanticIndexStatus,
  parseSemanticSearchResults,
  parseQuestionMaterials,
  parseNoteTopics,
  parseThemeNote,
  parseRelatedItems,
  parseAutoTag,
  type AutoTag,
} from "./apiValidation.ts";

interface ErrorBody {
  error?: unknown;
  stage?: unknown;
  reason?: unknown;
  action?: unknown;
  details?: unknown;
  reference?: unknown;
}

export interface ApiErrorContext {
  stage?: string;
  reason?: string;
  action?: string;
  details?: string[];
  reference?: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly stage?: string;
  readonly reason?: string;
  readonly action?: string;
  readonly details: string[];
  readonly reference?: string;

  constructor(message: string, status: number, context: ApiErrorContext = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.stage = context.stage;
    this.reason = context.reason;
    this.action = context.action;
    this.details = context.details ?? [];
    this.reference = context.reference;
  }
}

function appPath(path: string): string {
  if (typeof window === "undefined") return path;
  const basePath = new URL(import.meta.env.BASE_URL, window.location.href).pathname.replace(/\/$/, "");
  return `${basePath}${path}`;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function responseMessage(response: Response): string {
  if (response.status === 401) return "認証の有効期限が切れました。ページを再読み込みしてログインしてください。";
  if (response.status === 403) return "この操作を行う権限を確認できませんでした。";
  if (response.status === 404) return "要求した機能が見つかりませんでした。";
  if (response.status === 429) return "アクセスが集中しています。少し待ってから再試行してください。";
  if (response.status >= 500) return "サーバーへ接続できませんでした。少し待ってから再試行してください。";
  return response.ok
    ? "サーバーから想定外の応答を受信しました。再試行してください。"
    : "処理を完了できませんでした。再試行してください。";
}

export async function readApiResponse(response: Response): Promise<unknown> {
  const contentType = response.headers.get("Content-Type")?.toLowerCase() || "";
  if (!contentType.includes("json")) throw new ApiError(responseMessage(response), response.status);
  let text: string;
  try {
    text = await response.text();
  } catch {
    throw new ApiError(responseMessage(response), response.status);
  }
  if (!text.trim()) throw new ApiError(responseMessage(response), response.status);
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError("サーバーから想定外の応答を受信しました。再試行してください。", response.status);
  }
}

export async function requestJson(path: string, init: RequestInit): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(appPath(path), {
      credentials: "same-origin",
      ...init,
      headers: { Accept: "application/json", ...init.headers },
    });
  } catch {
    throw new ApiError("ネットワークへ接続できませんでした。通信状態を確認して再試行してください。", 0);
  }

  const responseBody = await readApiResponse(response);

  if (!response.ok) {
    let message = responseMessage(response);
    let context: ApiErrorContext = {};
    if (typeof responseBody === "object" && responseBody !== null) {
      const body = responseBody as ErrorBody;
      message = nonEmptyString(body.error) ?? message;
      context = {
        stage: nonEmptyString(body.stage),
        reason: nonEmptyString(body.reason),
        action: nonEmptyString(body.action),
        details: Array.isArray(body.details)
          ? body.details.flatMap((detail) => nonEmptyString(detail) ?? []).slice(0, 30)
          : [],
        reference: nonEmptyString(body.reference),
      };
    }
    throw new ApiError(message, response.status, context);
  }

  return responseBody;
}

const API_PAGE_SIZE = 1_000;
const MAX_PAGE_REQUESTS = 10_000;

async function getAllPages<T>(
  path: string,
  parseItem: (value: unknown) => T,
): Promise<T[]> {
  const separator = path.includes("?") ? "&" : "?";
  const readPage = async (offset: number) => {
    const data = await requestJson(
      `${path}${separator}limit=${API_PAGE_SIZE}&offset=${offset}`,
      { method: "GET" },
    );
    const page = parsePageEnvelope(data);
    if (page.offset !== offset || page.limit !== API_PAGE_SIZE) {
      throw new Error("APIのページ情報が要求内容と一致しません。");
    }
    if (page.total !== null && page.items.length === 0 && offset < page.total) {
      throw new Error("APIのページ件数が全件数と一致しません。再読み込みしてください。");
    }
    return page;
  };

  const first = await readPage(0);
  const result: T[] = first.items.map(parseItem);
  if (first.items.length === 0) return result;

  // 件数が分かっていれば、残りのページは1枚ずつ待たずにまとめて取る（quiz_logは数千件ある）。
  if (first.total !== null && first.items.length === API_PAGE_SIZE) {
    const offsets: number[] = [];
    for (let offset = API_PAGE_SIZE; offset < first.total; offset += API_PAGE_SIZE) offsets.push(offset);
    if (offsets.length + 1 > MAX_PAGE_REQUESTS) {
      throw new Error("データ件数が安全な取得上限を超えています。");
    }
    const pages = await Promise.all(offsets.map(readPage));
    // 並列取得の途中でサーバー側の上限が変わった場合、間の欠落を全件とはしない。
    if (pages.some((page) => page.total !== null
      && page.items.length < Math.min(API_PAGE_SIZE, Math.max(0, page.total - page.offset)))) {
      throw new Error("APIのページ件数が全件数と一致しません。再読み込みしてください。");
    }
    for (const page of pages) result.push(...page.items.map(parseItem));
    // 取得中に件数が増えていた場合は、続きを順に読む。
    const lastPage = pages[pages.length - 1];
    if (!lastPage || lastPage.items.length < API_PAGE_SIZE) return result;
  } else if (first.total !== null && first.items.length >= first.total) {
    return result;
  }

  let offset = result.length;
  let requestCount = Math.ceil(offset / API_PAGE_SIZE);
  while (true) {
    requestCount++;
    if (requestCount > MAX_PAGE_REQUESTS) {
      throw new Error("データ件数が安全な取得上限を超えています。");
    }
    const page = await readPage(offset);
    result.push(...page.items.map(parseItem));
    if (page.items.length === 0) break;
    offset += page.items.length;
    if (page.total !== null && offset >= page.total) break;
  }
  return result;
}

export function getKnowledge(status: "active" | "all" = "all"): Promise<Knowledge[]> {
  return getAllPages(`/api/knowledge?status=${status}`, parseKnowledge);
}

/** Explicit source IDs for an opened view; never expands into all archived cards. */
export async function getKnowledgeSources(ids: readonly string[]): Promise<Knowledge[]> {
  const chunks: string[][] = [];
  for (let start = 0; start < ids.length; start += 100) chunks.push(ids.slice(start, start + 100));
  const pages = await Promise.all(chunks.map(async (chunk) => {
    const page = parsePageEnvelope(await requestJson(`/api/knowledge?${new URLSearchParams({ status: "all", ids: chunk.join(","), limit: "100", offset: "0" })}`, { method: "GET" }));
    if (page.total === null || page.total !== page.items.length || page.items.length > chunk.length) throw new Error("出典の取得件数が一致しません。");
    return page.items.map(parseKnowledge);
  }));
  return pages.flat();
}

/** 外されていない自動タグ（#93）の一覧。 */
export function getAutoTags(): Promise<AutoTag[]> {
  return getAllPages("/api/auto-tags", parseAutoTag);
}

/** 自動タグを外す（remove）・戻す（restore）。外したタグは次の自動処理でも付かない。 */
export async function changeAutoTag(knowledgeId: string, tag: string, action: "remove" | "restore"): Promise<void> {
  await requestJson("/api/auto-tags", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Dashboard-Action": "auto-tag" },
    body: JSON.stringify({ knowledge_id: knowledgeId, tag, action }),
  });
}

/** このナレッジに意味の近いナレッジ・示唆・問い。読み取りだけで、復習記録には関わらない。 */
export async function getRelatedKnowledge(id: string): Promise<RelatedItem[]> {
  return parseRelatedItems(await requestJson(`/api/knowledge/${encodeURIComponent(id)}/related`, { method: "GET" }));
}

export async function getKnowledgeItem(id: string): Promise<Knowledge> {
  return parseKnowledge(await requestJson(`/api/knowledge/${encodeURIComponent(id)}`, { method: "GET" }));
}

export function getQuizLog(): Promise<QuizLog[]> {
  return getAllPages("/api/quiz-log", parseQuizLog);
}

export function getMasteryHistory(): Promise<MasteryHistoryEvent[]> {
  return getAllPages("/api/mastery-history", parseMasteryHistoryEvent);
}

export async function getCardMasteryHistory(knowledgeId: string, offset: number) {
  const raw = await requestJson(`/api/mastery-history?${new URLSearchParams({ knowledge_id: knowledgeId, limit: "10", offset: String(offset) })}`, { method: "GET" });
  const page = parsePageEnvelope(raw);
  const previous = (raw as Record<string, unknown>).previous;
  if (page.offset !== offset || page.limit !== 10 || page.total === null) throw new Error("履歴のページ情報が正しくありません。");
  return { items: page.items.map(parseMasteryHistoryEvent), total: page.total,
    previous: previous == null ? null : parseMasteryHistoryEvent(previous) };
}

export function getSpeakingPracticeLog(from: string): Promise<SpeakingPracticeLog[]> {
  return getAllPages(
    `/api/speaking-practice?from=${encodeURIComponent(from)}`,
    parseSpeakingPracticeLog,
  );
}

const INSIGHT_HEADERS = {
  "Content-Type": "application/json",
  "X-Dashboard-Action": "knowledge-insight",
};

export function getInsights(): Promise<KnowledgeInsight[]> {
  return getAllPages("/api/insights", parseKnowledgeInsight);
}

export async function createInsight(knowledgeId: string, body: string): Promise<KnowledgeInsight> {
  const data = await requestJson("/api/insights", {
    method: "POST",
    headers: INSIGHT_HEADERS,
    body: JSON.stringify({ knowledge_id: knowledgeId, body }),
  });
  return parseKnowledgeInsight(data);
}

export async function updateInsight(insight: KnowledgeInsight, body: string): Promise<KnowledgeInsight> {
  const data = await requestJson(`/api/insights/${insight.id}`, {
    method: "PATCH",
    headers: INSIGHT_HEADERS,
    body: JSON.stringify({ body, expected_updated_at: insight.updated_at }),
  });
  return parseKnowledgeInsight(data);
}

export async function deleteInsight(id: number): Promise<void> {
  await requestJson(`/api/insights/${id}`, {
    method: "DELETE",
    headers: { "X-Dashboard-Action": "knowledge-insight" },
  });
}

export async function getInsightAnalysis(): Promise<InsightAnalysis | null> {
  const data = await requestJson("/api/insights/analyze", { method: "GET" });
  return data === null ? null : parseInsightAnalysis(data);
}

export async function analyzeInsights(force = false): Promise<InsightAnalysis> {
  const data = await requestJson("/api/insights/analyze", {
    method: "POST",
    headers: { "X-Dashboard-Action": "knowledge-insight", "Content-Type": "application/json" },
    body: JSON.stringify({ force }),
  });
  return parseInsightAnalysis(data);
}

const INSIGHT_GROUP_HEADERS = {
  "Content-Type": "application/json",
  "X-Dashboard-Action": "knowledge-insight-group",
};

/** 問いに近いナレッジ・示唆・日記と、外したもの。問い文が変わっていればサーバーがembeddingを作り直す。 */
export async function getQuestionMaterials(groupId: number): Promise<QuestionMaterials> {
  return parseQuestionMaterials(await requestJson(`/api/insight-groups/${groupId}/materials`, { method: "GET" }));
}

/** 材料をこの問いから外す（exclude）、外したものを戻す（restore）。 */
export async function changeQuestionMaterial(
  groupId: number,
  action: "exclude" | "restore",
  sourceType: SemanticSourceType,
  sourceId: string,
): Promise<void> {
  await requestJson(`/api/insight-groups/${groupId}/materials`, {
    method: "POST",
    headers: INSIGHT_GROUP_HEADERS,
    body: JSON.stringify({ action, source_type: sourceType, source_id: sourceId }),
  });
}

/** ノートの一覧（#96）。すべての問いとテーマを件数つきで受け取る。 */
export async function getNoteTopics(): Promise<NoteTopic[]> {
  return parseNoteTopics(await requestJson("/api/notes", { method: "GET" }));
}

/** テーマのノート。そのテーマに集まったナレッジ・示唆・日記と、外したもの。 */
export async function getThemeNote(tag: string): Promise<ThemeNote> {
  return parseThemeNote(await requestJson(`/api/notes/theme?${new URLSearchParams({ tag })}`, { method: "GET" }));
}

/** 示唆・日記をテーマから外す（exclude）、外したものを戻す（restore）。ナレッジは自動タグを外す。 */
export async function changeThemeMaterial(
  tag: string,
  action: "exclude" | "restore",
  sourceType: "insight" | "journal",
  sourceId: string,
): Promise<void> {
  await requestJson("/api/notes/theme", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Dashboard-Action": "knowledge-note" },
    body: JSON.stringify({ tag, action, source_type: sourceType, source_id: sourceId }),
  });
}

export function getInsightGroups(): Promise<InsightGroup[]> {
  return getAllPages("/api/insight-groups", parseInsightGroup);
}

export function getInsightGroupMembers(): Promise<InsightGroupMember[]> {
  return getAllPages("/api/insight-group-members", parseInsightGroupMember);
}

export async function createInsightGroup(title: string, guidingQuestion: string): Promise<InsightGroup> {
  const data = await requestJson("/api/insight-groups", {
    method: "POST",
    headers: INSIGHT_GROUP_HEADERS,
    body: JSON.stringify({ title, guiding_question: guidingQuestion }),
  });
  return parseInsightGroup(data);
}

export async function updateInsightGroup(group: InsightGroup, title: string, guidingQuestion: string): Promise<InsightGroup> {
  const data = await requestJson(`/api/insight-groups/${group.id}`, {
    method: "PATCH",
    headers: INSIGHT_GROUP_HEADERS,
    body: JSON.stringify({ title, guiding_question: guidingQuestion, expected_updated_at: group.updated_at }),
  });
  return parseInsightGroup(data);
}

export async function deleteInsightGroup(group: InsightGroup): Promise<void> {
  await requestJson(`/api/insight-groups/${group.id}`, {
    method: "DELETE",
    headers: INSIGHT_GROUP_HEADERS,
    body: JSON.stringify({ expected_updated_at: group.updated_at }),
  });
}

export async function addInsightGroupMember(groupId: number, insightId: number): Promise<InsightGroupMember> {
  const data = await requestJson("/api/insight-group-members", {
    method: "POST",
    headers: INSIGHT_GROUP_HEADERS,
    body: JSON.stringify({ group_id: groupId, insight_id: insightId }),
  });
  return parseInsightGroupMember(data);
}

export async function addInsightGroupMembers(groupId: number, insightIds: readonly number[], expectedUpdatedAt: string) {
  const raw = await requestJson("/api/insight-group-members/batch", {
    method: "POST", headers: INSIGHT_GROUP_HEADERS,
    body: JSON.stringify({ group_id: groupId, insight_ids: [...new Set(insightIds)], expected_updated_at: expectedUpdatedAt }),
  });
  if (!raw || typeof raw !== "object") throw new Error("所属を確認できませんでした。");
  const body = raw as Record<string, unknown>;
  const group = parseInsightGroup(body.group);
  if (group.id !== groupId || !Array.isArray(body.members) || !Array.isArray(body.failedIds)) throw new Error("所属を確認できませんでした。");
  const members = body.members.map(parseInsightGroupMember);
  if (members.some((member) => member.group_id !== groupId || !insightIds.includes(member.insight_id))
    || body.failedIds.some((id) => typeof id !== "number" || !insightIds.includes(id))) throw new Error("所属を確認できませんでした。");
  const covered = new Set([...members.map((member) => member.insight_id), ...body.failedIds]);
  if (insightIds.some((id) => !covered.has(id))) throw new Error("所属を確認できませんでした。");
  return { group, members, failedIds: body.failedIds as number[] };
}

export async function removeInsightGroupMember(groupId: number, insightId: number): Promise<void> {
  await requestJson("/api/insight-group-members", {
    method: "DELETE",
    headers: INSIGHT_GROUP_HEADERS,
    body: JSON.stringify({ group_id: groupId, insight_id: insightId }),
  });
}

export async function addDeepDiveToInbox(knowledgeId: string, note: string): Promise<{ id: number }> {
  const data = await requestJson("/api/inbox", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Dashboard-Action": "inbox-deep-dive",
    },
    body: JSON.stringify({ knowledgeId, note }),
  });
  const id = typeof data === "object" && data !== null ? (data as { id?: unknown }).id : undefined;
  if (typeof id !== "number" || !Number.isSafeInteger(id)) {
    throw new ApiError("Inboxへの登録結果を確認できませんでした。", 502);
  }
  return { id };
}

export interface GradingReport {
  knowledgeId: string;
  question: string;
  userAnswer: string;
  correctAnswer: string;
  explanation: string;
  quality: number;
  verdict: QuizVerdict;
  comment: string;
}

export interface ActionReference { sourceType: "insight" | "journal"; sourceId: string }
export interface ActionSource extends ActionReference { title: string; body: string; knowledgeId: string | null }

export async function getActionSource(ref: ActionReference): Promise<ActionSource> {
  const query = new URLSearchParams({ sourceType: ref.sourceType, sourceId: ref.sourceId });
  const data = await requestJson(`/api/insight-actions?${query}`, { method: "GET" });
  if (typeof data !== "object" || data === null) throw new ApiError("出典の内容を確認できませんでした。", 502);
  const row = data as Record<string, unknown>;
  if (row.sourceType !== ref.sourceType || row.sourceId !== ref.sourceId || typeof row.title !== "string"
    || typeof row.body !== "string" || !(row.knowledgeId === null || typeof row.knowledgeId === "string")) {
    throw new ApiError("出典の内容を確認できませんでした。", 502);
  }
  return row as unknown as ActionSource;
}

export async function addInsightActionToInbox(ref: ActionReference, note: string): Promise<{ id: number }> {
  const data = await requestJson("/api/insight-actions", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Dashboard-Action": "insight-action" },
    body: JSON.stringify({ ...ref, note }),
  });
  const id = typeof data === "object" && data !== null ? (data as { id?: unknown }).id : undefined;
  if (typeof id !== "number" || !Number.isSafeInteger(id)) throw new ApiError("Inboxへの登録結果を確認できませんでした。", 502);
  return { id };
}

/** AI採点がおかしいときに、問題・回答・採点結果をそのままInboxへ報告する。 */
export async function reportGrading(report: GradingReport): Promise<{ id: number }> {
  const data = await requestJson("/api/grading-report", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Dashboard-Action": "grading-report",
    },
    body: JSON.stringify(report),
  });
  const id = typeof data === "object" && data !== null ? (data as { id?: unknown }).id : undefined;
  if (typeof id !== "number" || !Number.isSafeInteger(id)) {
    throw new ApiError("採点の報告を登録できたか確認できませんでした。", 502);
  }
  return { id };
}

export async function recordSpeakingPractice(
  input: SpeakingPracticeWrite,
): Promise<SpeakingPracticeLog> {
  const data = await requestJson("/api/speaking-practice", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Dashboard-Action": "speaking-practice",
    },
    body: JSON.stringify(input),
  });
  return parseSpeakingPracticeLog(data);
}

export async function startSpeakingPractice(
  knowledgeIds: string[],
  mode: SpeakingPracticeMode,
  practiceTypes?: Record<string, SpeakingPracticeType>,
): Promise<SpeakingPracticeStart> {
  const data = await requestJson("/api/speaking-practice/start", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Dashboard-Action": "speaking-practice",
    },
    body: JSON.stringify({ knowledge_ids: knowledgeIds, mode, ...(practiceTypes ? { practice_types: practiceTypes } : {}) }),
  });
  return parseSpeakingPracticeStart(data, knowledgeIds);
}

async function writeKnowledge(
  path: string,
  method: "POST" | "PATCH",
  input: unknown,
): Promise<Knowledge> {
  const data = await requestJson(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Dashboard-Action": "knowledge-write",
    },
    body: JSON.stringify(input),
  });
  return parseKnowledge(data);
}

export function createKnowledge(input: KnowledgeDraft): Promise<Knowledge> {
  return writeKnowledge("/api/knowledge", "POST", input);
}

function patchKnowledge(
  id: string,
  expectedVersion: number,
  input: Partial<KnowledgeDraft> | { archived: boolean },
): Promise<Knowledge> {
  return writeKnowledge(`/api/knowledge/${encodeURIComponent(id)}`, "PATCH", {
    expected_version: expectedVersion,
    changes: input,
  });
}

/**
 * 優先度とアーカイブ状態だけの変更は、他の項目を書き換えない「この値にする」操作。
 * 復習の記録や採点バッチでcontent_versionが進んでいても、最新版に対してそのまま適用してよい。
 */
function isVersionIndependentChange(input: Partial<KnowledgeDraft> | { archived: boolean }): boolean {
  const keys = Object.keys(input);
  return keys.length > 0 && keys.every((key) => key === "priority" || key === "archived");
}

export async function updateKnowledge(
  id: string,
  expectedVersion: number,
  input: Partial<KnowledgeDraft> | { archived: boolean },
): Promise<Knowledge> {
  try {
    return await patchKnowledge(id, expectedVersion, input);
  } catch (caught) {
    if (!(caught instanceof ApiError && caught.status === 409) || !isVersionIndependentChange(input)) throw caught;
    // 回答の記録で版が進んだだけなら、最新版を取り直して一度だけ送り直す。内容の編集は上書きしない。
    const latest = await getKnowledgeItem(id);
    return patchKnowledge(id, latest.content_version, input);
  }
}

async function postReviewQueue(path: string, body: unknown, method: "POST" | "PUT" = "POST"): Promise<unknown> {
  return requestJson(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Dashboard-Action": "review-queue",
    },
    body: JSON.stringify(body),
  });
}

export async function getReviewQueueStatus(): Promise<ReviewQueueStatus> {
  return parseReviewQueueStatus(await requestJson("/api/review-queue/status", { method: "GET" }));
}

/** 期限が来た出題待ちの問題を、今の優先度順に受け取る。カテゴリ指定が空なら全カテゴリ。 */
export async function serveReviewQuestions(
  limit: number,
  categories: string[] = [],
  knowledgeIds?: string[],
): Promise<ReviewQuestion[]> {
  // knowledgeIds はノートの復習（#96）。渡したナレッジの問題だけを同じ順で受け取る。
  const body = knowledgeIds ? { limit, categories, knowledge_ids: knowledgeIds } : { limit, categories };
  return parseReviewQuestions(await postReviewQueue("/api/review-queue/serve", body));
}

export async function submitReviewAnswer(id: number, answer: string): Promise<ReviewAnswerResult> {
  return parseReviewAnswerResult(await postReviewQueue("/api/review-queue/answer", { id, answer }));
}

/** このナレッジで毎回問うことと、出題の指示。 */
export async function getReviewTarget(knowledgeId: string): Promise<ReviewTargetSettings> {
  const body = await requestJson(`/api/knowledge/${encodeURIComponent(knowledgeId)}/review-target`, { method: "GET" });
  return parseReviewTargetSettings((body as { target?: unknown } | null)?.target);
}

/** 出題設定を保存する。出題待ちの問題は作り直さず、次に作る問題から反映される。 */
export async function saveReviewTarget(knowledgeId: string, edit: ReviewTargetEdit): Promise<ReviewTargetSettings> {
  const body = await postReviewQueue(`/api/knowledge/${encodeURIComponent(knowledgeId)}/review-target`, edit, "PUT");
  return parseReviewTargetSettings((body as { target?: unknown } | null)?.target);
}

/**
 * 意図と違う問いを直す。出題設定を保存し、出題中の問題は取り下げ、採点前の回答は withdraw のときだけ
 * 記録せずに取り消して、その場で作り直した問題を返す。
 */
export async function fixReviewQuestion(
  id: number,
  edit: ReviewTargetEdit & { withdraw: boolean },
): Promise<QuestionFixResult> {
  return parseQuestionFixResult(await postReviewQueue("/api/review-queue/fix", { id, ...edit }));
}

/** AIが「独立した事実を複数含む」と判定し、まだ決めていないカードと、未判定の件数。 */
export async function getSplitCandidates(): Promise<{ items: SplitCandidate[]; unchecked: number }> {
  return parseSplitCandidates(await requestJson("/api/knowledge/split-candidates", { method: "GET" }));
}

/** 未判定のカードを最大20件AIで判定する。 */
export async function runSplitCheck(): Promise<{ checked: number; unchecked: number }> {
  return parseSplitCheckResult(await postReviewQueue("/api/knowledge/split-candidates", {}));
}

function splitPath(knowledgeId: string): string {
  return `/api/knowledge/${encodeURIComponent(knowledgeId)}/split`;
}

export async function getKnowledgeSplit(knowledgeId: string): Promise<KnowledgeSplitLinks> {
  return parseKnowledgeSplitLinks(await requestJson(splitPath(knowledgeId), { method: "GET" }));
}

/** AIの分け方の案。保存はしない。 */
export async function suggestKnowledgeSplit(knowledgeId: string): Promise<{ cards: SplitCardDraft[]; content_version: number }> {
  return parseSplitSuggestion(await postReviewQueue(splitPath(knowledgeId), { action: "suggest" }));
}

/** 確認した案でカードを分ける。元のナレッジはアーカイブし、分けたカードを新しく作る。 */
export async function splitKnowledge(knowledgeId: string, expectedVersion: number, cards: SplitCardDraft[]): Promise<void> {
  await postReviewQueue(splitPath(knowledgeId), { action: "split", expected_version: expectedVersion, cards });
}

/** 分けずにこのままにする（候補に二度と出さない）。 */
export async function keepKnowledgeUnsplit(knowledgeId: string): Promise<void> {
  await postReviewQueue(splitPath(knowledgeId), { action: "keep" });
}

export async function getPendingReviewAnswers(): Promise<PendingReviewAnswer[]> {
  return parsePendingReviewAnswers(await requestJson("/api/review-queue/pending", { method: "GET" }));
}

/** 問題を作り直しても条件を満たさず、生成を保留しているカード。 */
export async function getReviewGenerationHolds(): Promise<ReviewGenerationHold[]> {
  return parseReviewGenerationHolds(await requestJson("/api/review-queue/generation-holds", { method: "GET" }));
}

export async function retryReviewAnswer(id: number): Promise<void> {
  await postReviewQueue("/api/review-queue/retry", { id });
}

export async function confirmReviewResults(quizLogIds: number[]): Promise<number> {
  return (await confirmReviewResultsDetailed(quizLogIds)).confirmed;
}

export async function confirmReviewResultsDetailed(quizLogIds: number[]): Promise<ReviewConfirmation> {
  const ids = [...new Set(quizLogIds)];
  const data = await postReviewQueue("/api/review-queue/confirm", { quiz_log_ids: ids });
  return parseReviewConfirmation(data, ids);
}

/** 生成・採点バッチを画面から手動で動かす。 */
export async function runReviewBatch(kind: "generate" | "grade"): Promise<ReviewBatchSummary> {
  return parseReviewBatchSummary(await postReviewQueue(`/api/review-batch/${kind}`, {}));
}

export async function getDailyReviewStatus(limit = 15): Promise<DailyReviewStatus> {
  const data = await requestJson(`/api/review/queue?limit=${encodeURIComponent(limit)}`, { method: "GET" });
  return parseDailyReviewStatus(data);
}

const SEMANTIC_SEARCH_HEADERS = {
  "Content-Type": "application/json",
  "X-Dashboard-Action": "semantic-search",
};

/** ナレッジ・示唆・日記を意味で横断検索する。 */
export async function searchSemantic(query: string, types: SemanticSourceType[], limit = 20): Promise<SemanticSearchResult[]> {
  return parseSemanticSearchResults(await requestJson("/api/semantic-search", {
    method: "POST",
    headers: SEMANTIC_SEARCH_HEADERS,
    body: JSON.stringify({ query, types, limit }),
  }));
}

export async function getSemanticIndexStatus(): Promise<SemanticIndexStatus> {
  return parseSemanticIndexStatus(await requestJson("/api/semantic-search/status", { method: "GET" }));
}

/** embeddingが無い・古い項目に、定期実行を待たずにembeddingを付ける。 */
export async function runEmbeddingBatch(): Promise<EmbeddingBatchSummary> {
  return parseEmbeddingBatchSummary(await requestJson("/api/embedding-batch", {
    method: "POST",
    headers: SEMANTIC_SEARCH_HEADERS,
    body: "{}",
  }));
}
