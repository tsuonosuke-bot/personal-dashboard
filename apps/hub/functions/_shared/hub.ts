/** Hub orchestration: independent sources may fail without discarding successful sections. */
import { type HubEnv, type InboxRow, type ExpenseRow, type KnowledgeRow, type KnowledgeReviewStatus, type HubAvailability, type HubCounts, HubError, normalizeHub } from "./hubModel.ts";
import { externalDashboardBase } from "./dashboardInternal.ts";
import { loadDatabaseUsage } from "./databaseUsage.ts";
import {
  fetchLocalHubSummary,
  sourceDeadline,
  fetchDashboardJson,
  loadJournalMoments,
  loadJournalTrend,
  type LocalHubSummary,
} from "./hubSources.ts";
import { readReviewBatches } from "./reviewBatches.ts";
import { type FocusRow } from "./focus.ts";
import { type HomeSection } from "./homeSettings.ts";

/** 各取得元を使うホームの欄。その欄がすべて非表示なら読まない。警告に使う取得元（knowledgeStatus・DB容量）は常に読む。 */
export const HUB_SOURCE_SECTIONS = {
  // closing（今日の締め）は Inbox・家計簿の未分類・日記の有無を使う（#337）。
  inbox: ["apps", "learning", "inbox", "closing"],
  wants: ["apps", "inbox"],
  focus: ["focus"],
  projects: ["apps", "learning"],
  writing: ["apps"],
  expenses: ["apps", "expenses", "closing"],
  knowledge: ["apps", "learning", "knowledge"],
  journal: ["journal"],
  journalTrend: ["journal", "closing"],
} as const satisfies Record<string, readonly HomeSection[]>;
type SkippableSource = keyof typeof HUB_SOURCE_SECTIONS;

/**
 * ホームが別々に読む取得元のまとまり（#334）。画面はまとまりごとに /api/hub?part= を並べて読み、
 * 届いたまとまりの欄から描く。遅い取得元（家計簿・ナレッジ）がFocusやInboxを待たせない。
 */
export const HUB_PARTS = {
  local: ["inbox", "wants", "focus", "projects", "writing", "databaseUsage"],
  finance: ["expenses"],
  knowledge: ["knowledge", "knowledgeStatus"],
  journal: ["journal", "journalTrend"],
} as const;
export type HubPart = keyof typeof HUB_PARTS;
type HubSourceName = (typeof HUB_PARTS)[HubPart][number];

export function isHubPart(value: unknown): value is HubPart {
  return typeof value === "string" && Object.hasOwn(HUB_PARTS, value);
}

type HubResult = ReturnType<typeof normalizeHub>;
type HubSummary = HubResult["summary"];

/** まとまりごとに返す件数。全体の応答の summary のキーを重ならずに分ける（テストで全キーを覆うことを確かめる）。 */
export const HUB_PART_SUMMARY = {
  local: ["pendingInbox", "activeWants", "untriagedWants", "activeProjects", "writingIdeas", "activeFocus", "databaseAlert", "activeHabits", "completedHabitsToday", "remainingHabitsToday"],
  finance: ["currentMonthSpend", "previousMonthSpend", "previousMonthToDateSpend", "unclassifiedExpenses"],
  knowledge: ["dueKnowledge", "weakKnowledge", "knowledgeAnsweredToday", "knowledgeAnsweredOn", "reviewReadyDue", "reviewWaitingGrading", "reviewGradingErrors", "reviewUnconfirmed", "reviewGenerationHeld", "reviewBatchAlerts"],
  journal: [],
} as const satisfies Record<HubPart, readonly (keyof HubSummary)[]>;

/** まとまりごとに返す一覧。 */
export const HUB_PART_LISTS = {
  local: ["inbox", "focus"],
  finance: ["recentExpenses"],
  knowledge: ["knowledge"],
  journal: ["journalMoments", "journalTrend"],
} as const satisfies Record<HubPart, readonly (keyof HubResult)[]>;

export function skippedHubSources(hidden: readonly HomeSection[]): SkippableSource[] {
  return (Object.keys(HUB_SOURCE_SECTIONS) as SkippableSource[])
    .filter((source) => HUB_SOURCE_SECTIONS[source].every((section) => hidden.includes(section)));
}

interface KnowledgeHubSummary { dueCount: number; weakCount: number; items: KnowledgeRow[]; reviewStatus: KnowledgeReviewStatus; date?: unknown; todayAnswered?: unknown }
interface FinanceHubSummary { currentMonthSpend: number; previousMonthSpend: number; previousMonthToDateSpend?: unknown; unclassifiedCount?: unknown; recentExpenses: ExpenseRow[] }

function validRemoteSummary<T>(value: unknown, counts: string[], array: string): T {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new HubError("HUB_SERVICE_RESPONSE_INVALID", "Invalid summary.");
  const row = value as Record<string, unknown>;
  if (!Array.isArray(row[array]) || counts.some((name) => typeof row[name] !== "number" || !Number.isFinite(row[name]))) throw new HubError("HUB_SERVICE_RESPONSE_INVALID", "Invalid summary fields.");
  if (array === "items" && (!row.reviewStatus || typeof row.reviewStatus !== "object" || Array.isArray(row.reviewStatus))) throw new HubError("HUB_SERVICE_RESPONSE_INVALID", "Missing review queue counts.");
  return value as T;
}

type Settled<T> = PromiseSettledResult<T>;
const valueOf = <T>(result: Settled<T>): T | undefined => (result.status === "fulfilled" ? result.value : undefined);
const finiteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const countValue = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** 取得できた取得元の集計から、ホームの件数を一度で組み立てる。取得できなかった取得元の件数は入れない。 */
export function hubCounts(sources: {
  inbox?: LocalHubSummary;
  wants?: LocalHubSummary;
  projects?: LocalHubSummary;
  writing?: LocalHubSummary;
  expenses?: FinanceHubSummary;
  knowledge?: KnowledgeHubSummary;
}, today: string): Partial<HubCounts> {
  const { inbox, wants, projects, writing, expenses, knowledge } = sources;
  const counts: Partial<HubCounts> = {};
  if (inbox) counts.pendingInbox = inbox.pendingInbox!;
  if (wants) { counts.activeWants = wants.activeWants!; counts.untriagedWants = wants.untriagedWants!; }
  if (projects) counts.activeProjects = projects.activeProjects!;
  if (writing) counts.writingIdeas = writing.writingIdeas!;
  if (expenses) {
    counts.currentMonthSpend = expenses.currentMonthSpend;
    counts.previousMonthSpend = expenses.previousMonthSpend;
    // 古いFinanceの関数ではこの2つが欠ける。欠けたらnullのまま（画面は比較・未分類の行を出さない）。
    if (finiteNumber(expenses.previousMonthToDateSpend)) counts.previousMonthToDateSpend = expenses.previousMonthToDateSpend;
    if (countValue(expenses.unclassifiedCount)) counts.unclassifiedExpenses = expenses.unclassifiedCount;
  }
  if (knowledge) {
    counts.dueKnowledge = knowledge.dueCount;
    counts.weakKnowledge = knowledge.weakCount;
    // 前日の値を今日の回答数として出さない。
    if (knowledge.date === today && countValue(knowledge.todayAnswered)) {
      counts.knowledgeAnsweredToday = knowledge.todayAnswered;
      counts.knowledgeAnsweredOn = today;
    }
  }
  return counts;
}

export async function loadHub(env: HubEnv, now = new Date(), options: { sourceTimeoutMs?: number; hidden?: readonly HomeSection[] } = {}) {
  return loadHubSources(env, now, options);
}

/** まとまり1つ分の応答。そのまとまりの取得元だけを読み、そのまとまりが持つ件数・一覧だけを返す。 */
export async function loadHubPart(env: HubEnv, part: HubPart, now = new Date(), options: { sourceTimeoutMs?: number; hidden?: readonly HomeSection[] } = {}) {
  return pickHubPart(await loadHubSources(env, now, { ...options, part }), part, skippedHubSources(options.hidden ?? []));
}

/** 全体の結果から1つのまとまりの応答を切り出す。開発用モック（dev/mockApi.ts）もこれを使い、応答の形をサーバーとそろえる。 */
export function pickHubPart(result: HubResult, part: HubPart, skipped: readonly SkippableSource[] = []) {
  const sources: readonly string[] = HUB_PARTS[part];
  const availability = Object.fromEntries(Object.entries(result.availability).filter(([name]) => sources.includes(name)));
  const partSkipped = skipped.filter((name) => sources.includes(name));
  const unavailable = Object.entries(availability).filter(([name, available]) => !available && !partSkipped.includes(name as SkippableSource)).map(([name]) => name);
  const summary = Object.fromEntries(HUB_PART_SUMMARY[part].map((key) => [key, result.summary[key]]));
  const lists = Object.fromEntries(HUB_PART_LISTS[part].map((key) => [key, result[key]]));
  return {
    part,
    app: result.app,
    source: { system: result.source.system, state: unavailable.length ? "partial" : "live", fetchedAt: result.source.fetchedAt, unavailable, ...(partSkipped.length ? { skipped: partSkipped } : {}) },
    availability,
    navigation: result.navigation,
    summary,
    ...lists,
  };
}

async function loadHubSources(env: HubEnv, now: Date, options: { sourceTimeoutMs?: number; hidden?: readonly HomeSection[]; part?: HubPart }) {
  const financialUrl = externalDashboardBase(env.NAV_FINANCIAL_URL);
  const knowledgeUrl = externalDashboardBase(env.NAV_KNOWLEDGE_URL);
  // DB容量は失敗してもnullで返るので、「すべての取得元が失敗したら503」の判定（results）には入れない。
  const today = new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const timeout = Math.max(1, Math.min(6_000, options.sourceTimeoutMs ?? 6_000));
  const part = options.part;
  /** 頼まれたまとまりの外の取得元は読まない（まとまりを指定しなければ全部読む）。 */
  const outside = (source: HubSourceName) => part !== undefined && !(HUB_PARTS[part] as readonly string[]).includes(source);
  const databaseUsage = outside("databaseUsage") ? Promise.resolve(null) : sourceDeadline(loadDatabaseUsage(env), timeout).catch(() => null);
  const skipped = skippedHubSources(options.hidden ?? []);
  /** 非表示の欄だけが使う取得元は読まずに失敗扱いにする。どの取得元も期限つき。 */
  const read = <T>(source: HubSourceName, work: () => Promise<T>): Promise<T> => {
    if (outside(source)) return Promise.reject(new HubError("HUB_SOURCE_NOT_REQUESTED", `${source} is in another part.`));
    return sourceDeadline(skipped.includes(source as SkippableSource) ? Promise.reject(new HubError("HUB_SOURCE_SKIPPED", `${source} is hidden.`)) : work(), timeout);
  };
  // Habitsは廃止した（#363）ので読まない。
  const [inbox, wants, focus, projects, writing, expenses, knowledge, knowledgeStatus, journal, journalTrend] = await Promise.allSettled([
    read("inbox", () => fetchLocalHubSummary(env, "inbox", today)),
    read("wants", () => fetchLocalHubSummary(env, "wants", today)),
    read("focus", () => fetchLocalHubSummary(env, "focus", today)),
    read("projects", () => fetchLocalHubSummary(env, "projects", today)),
    read("writing", () => fetchLocalHubSummary(env, "writing", today)),
    read("expenses", () => fetchDashboardJson(env, "finance", financialUrl, `/api/hub-summary?today=${today}`).then((value) => validRemoteSummary<FinanceHubSummary>(value, ["currentMonthSpend", "previousMonthSpend"], "recentExpenses"))),
    read("knowledge", () => fetchDashboardJson(env, "knowledge", knowledgeUrl, `/api/hub-summary?today=${today}`).then((value) => validRemoteSummary<KnowledgeHubSummary>(value, ["dueCount", "weakCount"], "items"))),
    read("knowledgeStatus", () => fetchDashboardJson(env, "knowledge", knowledgeUrl, "/api/status")),
    read("journal", () => loadJournalMoments(env, now)),
    read("journalTrend", () => loadJournalTrend(env, now)),
  ]);
  const results = { inbox, wants, focus, projects, writing, expenses, knowledge, knowledgeStatus, journal, journalTrend };
  const availability: HubAvailability = {
    inbox: inbox.status === "fulfilled",
    wants: wants.status === "fulfilled",
    focus: focus.status === "fulfilled",
    projects: projects.status === "fulfilled",
    writing: writing.status === "fulfilled",
    expenses: expenses.status === "fulfilled",
    knowledge: knowledge.status === "fulfilled",
    journal: journal.status === "fulfilled",
    journalTrend: journalTrend.status === "fulfilled",
  };
  // 非表示で読まなかった取得元と、ほかのまとまりの取得元は失敗に数えない。
  const loaded = Object.entries(results).filter(([name]) => !skipped.includes(name as SkippableSource) && !outside(name as HubSourceName));
  for (const [name, result] of loaded) {
    if (result.status === "rejected") {
      const code = result.reason instanceof HubError ? result.reason.code : "UNKNOWN";
      console.error(`hub ${name} load failed: ${code}`);
    }
  }
  const rejected = loaded.filter(([, result]) => result.status === "rejected") as Array<[string, PromiseRejectedResult]>;
  // 読んだ取得元がすべて失敗したら全体を失敗にする。まとまりの欄がすべて非表示なら、何も読まずに空で返す。
  if (loaded.length && rejected.length === loaded.length) throw rejected[0][1].reason;
  const knowledgeValue = valueOf(knowledge);
  const statusValue = valueOf(knowledgeStatus);
  const result = normalizeHub({
    now,
    availability,
    counts: hubCounts({ inbox: valueOf(inbox), wants: valueOf(wants), projects: valueOf(projects), writing: valueOf(writing), expenses: valueOf(expenses), knowledge: knowledgeValue }, today),
    inboxRows: valueOf(inbox)?.items as InboxRow[] | undefined,
    expenseRows: valueOf(expenses)?.recentExpenses,
    knowledgeRows: knowledgeValue?.items,
    focusRows: valueOf(focus)?.items as FocusRow[] | undefined,
    reviewStatus: knowledgeValue?.reviewStatus ?? null,
    journalMoments: valueOf(journal),
    journalTrend: valueOf(journalTrend),
    reviewBatches: knowledgeStatus.status === "fulfilled" ? readReviewBatches(statusValue) : null,
    databaseUsage: await databaseUsage,
  });
  if (!skipped.length) return result;
  const unavailable = result.source.unavailable.filter((name) => !skipped.includes(name as SkippableSource));
  return { ...result, source: { ...result.source, state: unavailable.length ? "partial" : "live", unavailable, skipped } };
}

export function publicHubError(error: unknown) {
  const code = error instanceof HubError ? error.code : "HUB_LOAD_FAILED";
  const status = error instanceof HubError ? error.status : 502;
  const messages: Record<string, string> = {
    SUPABASE_NOT_CONFIGURED: "サーバーのSupabase接続設定が未完了です。",
    HUB_SERVICE_NOT_CONFIGURED: "Hub用の読み取り接続設定が未完了です。",
    HUB_SERVICE_ACCESS_DENIED: "家計簿またはナレッジへのHub読取が許可されていません。",
    HUB_SERVICE_UNAVAILABLE: "家計簿またはナレッジへ接続できませんでした。",
    HUB_SERVICE_REQUEST_FAILED: "家計簿またはナレッジからデータを取得できませんでした。",
    HUB_SERVICE_RESPONSE_INVALID: "家計簿またはナレッジから想定外の応答を受信しました。",
    SUPABASE_CONFIG_INVALID: "サーバーのSupabase接続設定が正しくありません。",
    SUPABASE_ACCESS_DENIED: "Supabaseへの読取権限がありません。",
    SUPABASE_UNAVAILABLE: "Supabaseへ接続できませんでした。",
    SUPABASE_REQUEST_FAILED: "Supabaseからデータを取得できませんでした。",
    SUPABASE_RESPONSE_INVALID: "Supabaseから想定外の応答を受信しました。",
  };
  return { code, status, message: messages[code] || "Hubを読み込めませんでした。" };
}

export {
  type HubEnv,
  type HubAvailability,
  type JournalMomentKey,
  type JournalMoment,
  type JournalTrend,
  HubError,
  journalTargets,
  journalTrendRange,
  normalizeJournalTrend,
  normalizeJournalMoment,
  type HubCounts,
  type HubInput,
  normalizeHub,
} from "./hubModel.ts";
