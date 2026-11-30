/** Pure Hub summary and journal mapping; upstream access lives in hubSources. */
import { type DashboardEnv } from "./dashboard.ts";
import { type FocusRow, normalizeFocusRows, FOCUS_LIMIT } from "./focus.ts";
import { type ReviewBatchesStatus } from "./reviewBatches.ts";
import { type DatabaseUsage } from "./databaseUsage.ts";

export interface HubEnv extends DashboardEnv {
  HUB_SERVICE_TOKEN?: string;
}

export interface HubAvailability {
  inbox: boolean;
  wants: boolean;
  focus: boolean;
  projects: boolean;
  writing: boolean;
  expenses: boolean;
  knowledge: boolean;
  journal: boolean;
  journalTrend?: boolean;
  habits?: boolean;
}

type TableName = "idea_inbox" | "wants" | "focus_items" | "projects" | "writing_topics" | "expenses" | "knowledge" | "daily_journal";

export interface InboxRow {
  id?: unknown;
  content?: unknown;
  status?: unknown;
  created_at?: unknown;
}

export interface ExpenseRow {
  id?: unknown;
  transaction_date?: unknown;
  amount?: unknown;
  title?: unknown;
  category?: unknown;
  payer?: unknown;
  created_at?: unknown;
}

export interface KnowledgeRow {
  id?: unknown;
  title?: unknown;
  category?: unknown;
  mastery?: unknown;
  times_asked?: unknown;
  times_correct?: unknown;
  accuracy?: unknown;
  next_review_on?: unknown;
  created_at?: unknown;
  archived?: unknown;
}

/** Knowledgeの問題キューの状態（GET /api/review-queue/status）のうちHubが使う件数。 */
export interface KnowledgeReviewStatus {
  ready_due?: unknown;
  waiting_grading?: unknown;
  grading_errors?: unknown;
  unconfirmed_results?: unknown;
  generation_held?: unknown;
}

export interface DailyJournalRow {
  entry_date?: unknown;
  summary?: unknown;
  emotion_summary?: unknown;
  mood?: unknown;
  emotions?: unknown;
  themes?: unknown;
  entities?: unknown;
  categories?: unknown;
  source_pages?: unknown;
}

export type JournalMomentKey = "oneMonth" | "sixMonths" | "oneYear";

export interface JournalMoment {
  key: JournalMomentKey;
  label: string;
  targetDate: string;
  entry: null | {
    entryDate: string;
    daysBeforeTarget: number;
    summary: string;
    emotionSummary: string | null;
    mood: number | null;
    emotions: string[];
    themes: string[];
    entities: string[];
    categories: string[];
    sourcePageUrls: string[];
  };
}

export interface JournalTrend {
  startDate: string;
  endDate: string;
  /** recorded: その日のJournalの行があるか（気分が空でもtrue）。昨日の記録漏れを知らせるのに使う。 */
  days: Array<{ date: string; mood: number | null; recorded: boolean }>;
}

export interface QueryDefinition {
  table: TableName;
  select: string;
  order?: string;
  filters?: Record<string, string>;
}

const FULL_AVAILABILITY: HubAvailability = {
  inbox: true,
  wants: true,
  focus: true,
  projects: true,
  writing: true,
  expenses: true,
  knowledge: true,
  journal: true,
  journalTrend: true,
  habits: true,
};

export class HubError extends Error {
  code: string;
  status: number;

  constructor(code: string, message: string, status = 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function number(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function queueCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function integer(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function moodValue(value: unknown): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || value.trim() === "")) return null;
  const parsed = integer(value);
  return parsed !== null && parsed >= -2 && parsed <= 2 ? parsed : null;
}

function date(value: unknown): string | null {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) return null;
  return value;
}

function plainDate(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value ? null : value;
}

function textArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim())
    : [];
}

function sourcePageUrls(value: unknown): string[] {
  const seen = new Set<string>();
  return textArray(value).flatMap((pageId) => {
    const compact = pageId.replace(/-/g, "").toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(compact) || seen.has(compact)) return [];
    seen.add(compact);
    return [`https://app.notion.com/${compact}`];
  });
}

export function safeUrl(value: string | undefined, fallback: string): string {
  const candidate = value?.trim() || fallback;
  try {
    const parsed = new URL(candidate);
    const local = parsed.protocol === "http:" && ["127.0.0.1", "localhost"].includes(parsed.hostname);
    return parsed.protocol === "https:" || local ? parsed.toString() : fallback;
  } catch {
    return fallback;
  }
}

function jstDateParts(now: Date) {
  const shifted = new Date(now.getTime() + 9 * 60 * 60 * 1_000);
  return {
    today: shifted.toISOString().slice(0, 10),
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
  };
}

function subtractCalendarMonths(year: number, month: number, day: number, months: number): string {
  const monthStart = new Date(Date.UTC(year, month - months, 1));
  const targetYear = monthStart.getUTCFullYear();
  const targetMonth = monthStart.getUTCMonth();
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return new Date(Date.UTC(targetYear, targetMonth, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

export function journalTargets(now = new Date()): Array<Omit<JournalMoment, "entry">> {
  const { year, month, day } = jstDateParts(now);
  return [
    { key: "oneMonth", label: "1か月前", targetDate: subtractCalendarMonths(year, month, day, 1) },
    { key: "sixMonths", label: "半年前", targetDate: subtractCalendarMonths(year, month, day, 6) },
    { key: "oneYear", label: "1年前", targetDate: subtractCalendarMonths(year, month, day, 12) },
  ];
}

function daysBetween(earlier: string, later: string): number {
  return Math.round((Date.parse(`${later}T00:00:00.000Z`) - Date.parse(`${earlier}T00:00:00.000Z`)) / 86_400_000);
}

export function journalTrendRange(now = new Date()): { startDate: string; endDate: string } {
  const endDate = jstDateParts(now).today;
  const startDate = new Date(Date.parse(`${endDate}T00:00:00.000Z`) - 89 * 86_400_000).toISOString().slice(0, 10);
  return { startDate, endDate };
}

export function normalizeJournalTrend(rows: DailyJournalRow[], now = new Date()): JournalTrend {
  const { startDate, endDate } = journalTrendRange(now);
  const byDate = new Map<string, number>();
  const recordedDates = new Set<string>();
  for (const row of rows) {
    const entryDate = plainDate(row.entry_date);
    if (!entryDate || entryDate < startDate || entryDate > endDate) continue;
    recordedDates.add(entryDate);
    const mood = moodValue(row.mood);
    if (mood !== null) byDate.set(entryDate, mood);
  }
  const start = Date.parse(`${startDate}T00:00:00.000Z`);
  const days = Array.from({ length: 90 }, (_, index) => {
    const date = new Date(start + index * 86_400_000).toISOString().slice(0, 10);
    return { date, mood: byDate.get(date) ?? null, recorded: recordedDates.has(date) };
  });
  return { startDate, endDate, days };
}

export function normalizeJournalMoment(
  target: Omit<JournalMoment, "entry">,
  row: DailyJournalRow | null,
): JournalMoment {
  const entryDate = plainDate(row?.entry_date);
  if (!row || !entryDate || entryDate > target.targetDate) return { ...target, entry: null };
  const mood = moodValue(row.mood);
  return {
    ...target,
    entry: {
      entryDate,
      daysBeforeTarget: daysBetween(entryDate, target.targetDate),
      summary: text(row.summary) || "要約なし",
      emotionSummary: text(row.emotion_summary) || null,
      mood,
      emotions: textArray(row.emotions),
      themes: textArray(row.themes),
      entities: textArray(row.entities),
      categories: textArray(row.categories),
      sourcePageUrls: sourcePageUrls(row.source_pages),
    },
  };
}

export function emptyJournalMoments(now: Date): JournalMoment[] {
  return journalTargets(now).map((target) => ({ ...target, entry: null }));
}

function jstPlainDate(value: string | null): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Date(parsed.getTime() + 9 * 60 * 60 * 1_000).toISOString().slice(0, 10);
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

/** 今見るナレッジの候補を選ぶ。件数（期限・苦手）はKnowledgeの集計を使い、ここでは数えない。 */
function selectKnowledge(rows: KnowledgeRow[], today: string) {
  const items = rows
    .filter((row) => row.archived !== true)
    .map((row) => {
      const asked = integer(row.times_asked) ?? 0;
      const correct = integer(row.times_correct) ?? 0;
      const hasSuppliedAccuracy = typeof row.accuracy === "number"
        || (typeof row.accuracy === "string" && row.accuracy.trim() !== "");
      const suppliedAccuracy = Number(row.accuracy);
      const accuracy = hasSuppliedAccuracy && Number.isFinite(suppliedAccuracy)
        ? suppliedAccuracy
        : (asked > 0 ? Math.round((correct / asked) * 100) : null);
      const id = text(row.id);
      return {
        id,
        url: isUuid(id) ? `/knowledge/?knowledge=${encodeURIComponent(id)}` : "/knowledge/",
        title: text(row.title) || "タイトルなし",
        category: text(row.category) || "未分類",
        mastery: text(row.mastery) || "未学習",
        timesAsked: asked,
        accuracy,
        nextReviewOn: typeof row.next_review_on === "string" ? row.next_review_on : null,
        createdAt: date(row.created_at),
      };
    });
  const byWeakness = [...items]
    .filter((item) => item.timesAsked > 0 && item.accuracy !== null && item.accuracy < 80)
    .sort((left, right) => (left.accuracy ?? 101) - (right.accuracy ?? 101) || right.timesAsked - left.timesAsked);
  const byDue = [...items]
    .filter((item) => item.nextReviewOn !== null && item.nextReviewOn <= today)
    .sort((left, right) => (left.nextReviewOn || "").localeCompare(right.nextReviewOn || ""));
  const byNewest = [...items].sort((left, right) => (right.createdAt || "").localeCompare(left.createdAt || ""));

  const selected: Array<(typeof items)[number] & { reason: "weak" | "due" | "new" }> = [];
  const used = new Set<string>();
  const add = (item: (typeof items)[number], reason: "weak" | "due" | "new") => {
    if (!item.id || used.has(item.id) || selected.length >= 5) return;
    used.add(item.id);
    selected.push({ ...item, reason });
  };
  byWeakness.slice(0, 2).forEach((item) => add(item, "weak"));
  byDue.slice(0, 2).forEach((item) => add(item, "due"));
  byNewest.slice(0, 3).forEach((item) => add(item, "new"));
  byNewest.forEach((item) => add(item, "new"));

  return selected;
}

/**
 * 取得元の集計（RPC・各ダッシュボードのhub-summary）から入れる件数。行からは数えない。
 * 取得できなかった件数は入れない（nullのまま）。
 */
export interface HubCounts {
  pendingInbox: number;
  activeWants: number;
  untriagedWants: number;
  activeProjects: number;
  writingIdeas: number;
  currentMonthSpend: number;
  previousMonthSpend: number;
  /** 先月の同じ日までの支出。古いFinanceの関数では欠ける。 */
  previousMonthToDateSpend: number;
  /** 未分類（97_未分類）の明細の件数。古いFinanceの関数では欠ける。 */
  unclassifiedExpenses: number;
  dueKnowledge: number;
  weakKnowledge: number;
  /** 今日の回答数。Knowledgeが今日（JST）の値として返したときだけ入れる。 */
  knowledgeAnsweredToday: number;
  knowledgeAnsweredOn: string;
}

export interface HubInput {
  now?: Date;
  availability?: HubAvailability;
  counts?: Partial<HubCounts>;
  /** 未整理Inboxのプレビュー（古い順に最大3件を出す）。 */
  inboxRows?: InboxRow[];
  /** 最近の支出（新しい順に最大5件を出す）。 */
  expenseRows?: ExpenseRow[];
  /** 今見るナレッジの候補。 */
  knowledgeRows?: KnowledgeRow[];
  focusRows?: FocusRow[];
  reviewStatus?: KnowledgeReviewStatus | null;
  journalMoments?: JournalMoment[];
  journalTrend?: JournalTrend;
  reviewBatches?: ReviewBatchesStatus | null;
  databaseUsage?: DatabaseUsage | null;
}

export function normalizeHub(input: HubInput = {}) {
  const now = input.now ?? new Date();
  const availability = input.availability ?? FULL_AVAILABILITY;
  const counts = input.counts ?? {};
  const reviewStatus = input.reviewStatus ?? null;
  const { today } = jstDateParts(now);
  const count = <K extends keyof HubCounts>(available: boolean, key: K): HubCounts[K] | null => (available ? counts[key] ?? null : null);
  const pendingInbox = (input.inboxRows ?? [])
    .map((row) => {
      const id = integer(row.id);
      const createdAt = date(row.created_at);
      const createdDate = jstPlainDate(createdAt);
      return {
        id,
        url: id !== null && id > 0 ? `/compass/?view=inbox&id=${id}` : "/compass/?view=inbox",
        content: text(row.content) || "内容なし",
        status: text(row.status).toLowerCase(),
        createdAt,
        ageDays: createdDate ? Math.max(0, daysBetween(createdDate, today)) : null,
      };
    })
    .filter((item) => item.status === "pending")
    .sort((left, right) => (left.createdAt || "9999").localeCompare(right.createdAt || "9999") || (left.id ?? 0) - (right.id ?? 0));
  const focus = normalizeFocusRows(input.focusRows ?? [])
    .filter((item) => item.status === "active")
    .slice(0, FOCUS_LIMIT);
  const expenses = (input.expenseRows ?? []).map((row) => ({
    id: integer(row.id),
    transactionDate: typeof row.transaction_date === "string" ? row.transaction_date : null,
    amount: number(row.amount),
    title: text(row.title) || "名称なし",
    category: text(row.category) || "未分類",
    payer: text(row.payer) || null,
    createdAt: date(row.created_at),
  }));
  const knowledge = selectKnowledge(input.knowledgeRows ?? [], today);
  const unavailable = (Object.entries(availability) as Array<[keyof HubAvailability, boolean]>)
    .filter(([, available]) => !available)
    .map(([name]) => name);

  return {
    app: { appId: "personal-hub", version: "1.0.0", mode: "read-write" },
    source: { system: "personal-hub", state: unavailable.length ? "partial" : "live", fetchedAt: now.toISOString(), unavailable },
    availability,
    navigation: {
      compass: "/compass/",
      projects: "/projects/",
      writing: "/writing/",
      financial: "/finance/",
      knowledge: "/knowledge/",
      knowledgeReview: "/knowledge/?view=quiz&mode=daily",
      knowledgeLog: "/knowledge/?view=log",
      // Habitsは廃止した（#363）。応答の形を保つため残す（/habits/ は廃止の案内を出す）。
      habits: "/habits/",
    },
    summary: {
      currentMonthSpend: count(availability.expenses, "currentMonthSpend"),
      previousMonthSpend: count(availability.expenses, "previousMonthSpend"),
      // 先月の同じ日までの支出と、未分類（97_未分類）の明細の件数。取得できなければnull。
      previousMonthToDateSpend: count(availability.expenses, "previousMonthToDateSpend"),
      unclassifiedExpenses: count(availability.expenses, "unclassifiedExpenses"),
      pendingInbox: count(availability.inbox, "pendingInbox"),
      dueKnowledge: count(availability.knowledge, "dueKnowledge"),
      knowledgeAnsweredToday: count(availability.knowledge, "knowledgeAnsweredToday"),
      knowledgeAnsweredOn: count(availability.knowledge, "knowledgeAnsweredOn"),
      // 問題キューの件数。すぐ解ける問題（期限が来た出題待ち）を主に、採点待ちと未確認の採点結果を添える。
      reviewReadyDue: availability.knowledge ? queueCount(reviewStatus?.ready_due) : null,
      reviewWaitingGrading: availability.knowledge ? queueCount(reviewStatus?.waiting_grading) : null,
      reviewGradingErrors: availability.knowledge ? queueCount(reviewStatus?.grading_errors) : null,
      reviewUnconfirmed: availability.knowledge ? queueCount(reviewStatus?.unconfirmed_results) : null,
      reviewGenerationHeld: availability.knowledge ? queueCount(reviewStatus?.generation_held) : null,
      // 生成・採点バッチの警告（全体の失敗が続く・成功が途絶える・cronが止まる）。取得できなければnull。
      reviewBatchAlerts: input.reviewBatches ? input.reviewBatches.alerts : null,
      // SupabaseのDB容量が逼迫しているときの警告。取得できない・余裕があるときはnull。
      databaseAlert: input.databaseUsage?.alert ?? null,
      weakKnowledge: count(availability.knowledge, "weakKnowledge"),
      activeWants: count(availability.wants, "activeWants"),
      untriagedWants: count(availability.wants, "untriagedWants"),
      activeProjects: count(availability.projects, "activeProjects"),
      writingIdeas: count(availability.writing, "writingIdeas"),
      // Habitsは廃止した（#363）。応答の形を保つため常にnull。
      activeHabits: null as number | null,
      completedHabitsToday: null as number | null,
      remainingHabitsToday: null as number | null,
      activeFocus: availability.focus ? focus.length : null,
    },
    recentExpenses: expenses
      .sort((left, right) => (right.transactionDate || "").localeCompare(left.transactionDate || "") || (right.id ?? 0) - (left.id ?? 0))
      .slice(0, 5),
    knowledge,
    inbox: pendingInbox.slice(0, 3),
    focus,
    journalMoments: input.journalMoments ?? emptyJournalMoments(now),
    journalTrend: input.journalTrend ?? normalizeJournalTrend([], now),
    selection: {
      knowledge: "苦手を最大2件、復習期限、新規ナレッジの順で重複を除いて選定",
      inbox: "未整理のInboxを古い順で最大3件表示",
      focus: "手動で選んだActive Focusを並び順どおり最大5件表示",
      journal: "各基準日以前で最も近いdaily_journalを選定",
    },
  };
}
