import { fetchSupabase } from "@personal-dashboards/auth";
import { DashboardError, type DashboardEnv } from "./dashboard.ts";

// 積み上げ型Projectの指標と、Projectに近い情報（#366）。どちらも読み取りだけで、出題・採点・家計簿は変えない。
// 指標は project_metric_weekly、関連は semantic_neighbors（#360）が返す。紐づけ（保存）は会話で提案→承認する。

export interface MetricWeek { weekStart: string; value: number | null; samples: number | null }
export interface ProjectMetric { id: number; metric: string; label: string; weeks: MetricWeek[] }
export interface RelatedItem { kind: string; id: string; title: string; similarity: number; href: string | null }

const RELATED_KINDS = ["inbox", "journal", "insight", "knowledge", "writing"];

export function tokyoDate(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function base(env: DashboardEnv): { url: URL; key: string } {
  const rawUrl = env.SUPABASE_URL?.trim();
  const key = env.SUPABASE_SECRET_KEY?.trim();
  if (!rawUrl || !key) throw new DashboardError("SUPABASE_NOT_CONFIGURED", "Supabase is not configured.", 503);
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new DashboardError("SUPABASE_CONFIG_INVALID", "SUPABASE_URL is invalid.", 503);
  }
  if (url.protocol !== "https:") throw new DashboardError("SUPABASE_CONFIG_INVALID", "SUPABASE_URL must use HTTPS.", 503);
  return { url, key };
}

async function rpc(env: DashboardEnv, name: string, body: Record<string, unknown>): Promise<unknown[]> {
  const { url, key } = base(env);
  let response: Response;
  try {
    response = await fetchSupabase(new URL(`/rest/v1/rpc/${name}`, url), {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", apikey: key },
      body: JSON.stringify(body),
    });
  } catch {
    throw new DashboardError("SUPABASE_UNAVAILABLE", `Could not reach ${name}.`);
  }
  if (!response.ok) throw new DashboardError("SUPABASE_REQUEST_FAILED", `${name} failed.`);
  const rows: unknown = await response.json();
  if (!Array.isArray(rows)) throw new DashboardError("SUPABASE_RESPONSE_INVALID", `${name} returned invalid data.`);
  return rows;
}

const isDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
const numberOrNull = (value: unknown): number | null | undefined =>
  value === null ? null : typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : undefined;

export function groupMetricRows(rows: unknown[]): ProjectMetric[] {
  const metrics = new Map<number, ProjectMetric>();
  for (const row of rows) {
    const value = row as Record<string, unknown>;
    const amount = numberOrNull(value?.value);
    const samples = numberOrNull(value?.samples);
    if (!value || !Number.isSafeInteger(value.metric_id) || typeof value.metric !== "string" || typeof value.label !== "string"
      || !isDate(value.week_start) || amount === undefined || samples === undefined) {
      throw new DashboardError("SUPABASE_RESPONSE_INVALID", "project_metric_weekly returned invalid data.");
    }
    const id = value.metric_id as number;
    const entry = metrics.get(id) ?? { id, metric: value.metric, label: value.label, weeks: [] };
    entry.weeks.push({ weekStart: value.week_start, value: amount, samples });
    metrics.set(id, entry);
  }
  return [...metrics.values()];
}

export function toRelatedItem(row: unknown): RelatedItem {
  const value = row as Record<string, unknown>;
  if (!value || typeof value.source_type !== "string" || typeof value.source_id !== "string" || typeof value.title !== "string" || typeof value.similarity !== "number") {
    throw new DashboardError("SUPABASE_RESPONSE_INVALID", "semantic_neighbors returned invalid data.");
  }
  const knowledgeId = typeof value.knowledge_id === "string" ? value.knowledge_id : null;
  const href = value.source_type === "knowledge" || value.source_type === "insight"
    ? (knowledgeId ? `/knowledge/?knowledge=${encodeURIComponent(knowledgeId)}` : null)
    : value.source_type === "writing" ? `/writing/?id=${encodeURIComponent(value.source_id)}`
      : value.source_type === "inbox" ? "/compass/?view=inbox" : null;
  return { kind: value.source_type, id: value.source_id, title: value.title, similarity: value.similarity, href };
}

export async function loadProjectInsights(env: DashboardEnv, projectId: number, today: string) {
  const [metricRows, relatedRows] = await Promise.all([
    rpc(env, "project_metric_weekly", { p_project_id: projectId, p_today: today, p_weeks: 8 }),
    rpc(env, "semantic_neighbors", { p_source_type: "project", p_source_id: String(projectId), p_kinds: RELATED_KINDS, p_limit: 3 }),
  ]);
  return { metrics: groupMetricRows(metricRows), related: relatedRows.map(toRelatedItem) };
}
