import { fetchSupabase } from "@personal-dashboards/auth";
import { DashboardError, type DashboardEnv } from "./dashboard.ts";

// ホームの「今日の再会」（#361）。選び方はDB関数 home_reunion が持ち、ここは形の確認と表示用の整形だけ。
// 読み取りだけで、出題・採点・復習予定には触れない。

export interface ReunionItem {
  kind: "knowledge" | "insight" | "journal";
  id: string;
  title: string;
  body: string;
  /** 元の場所（ナレッジのカード）。日記はNotionが正本なので null。 */
  href: string | null;
  /** 選んだ理由の1行（「昨日の日記『…』に近い」）。 */
  reason: string;
  similarity: number;
}

const KINDS = new Set(["knowledge", "insight", "journal"]);
const MAX_BODY_CHARS = 240;

export function tokyoDate(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function toReunionItem(row: unknown): ReunionItem | null {
  if (!row || typeof row !== "object") return null;
  const value = row as Record<string, unknown>;
  if (typeof value.source_type !== "string" || !KINDS.has(value.source_type)) return null;
  if (typeof value.source_id !== "string" || typeof value.title !== "string" || typeof value.similarity !== "number") return null;
  const kind = value.source_type as ReunionItem["kind"];
  const knowledgeId = typeof value.knowledge_id === "string" ? value.knowledge_id : null;
  const anchorLabel = typeof value.anchor_label === "string" ? value.anchor_label.replace(/\s+/g, " ").trim() : "";
  const anchor = value.anchor_type === "journal" ? "昨日の日記" : "最近のInbox";
  const body = typeof value.body === "string" ? value.body : "";
  return {
    kind,
    id: value.source_id,
    title: value.title,
    body: body.length > MAX_BODY_CHARS ? `${body.slice(0, MAX_BODY_CHARS)}…` : body,
    href: kind !== "journal" && knowledgeId ? `/knowledge/?knowledge=${encodeURIComponent(knowledgeId)}` : null,
    reason: anchorLabel ? `${anchor}「${anchorLabel}」に近い` : `${anchor}に近い`,
    similarity: value.similarity,
  };
}

export async function loadReunion(env: DashboardEnv, now = new Date()): Promise<{ today: string; item: ReunionItem | null }> {
  const rawUrl = env.SUPABASE_URL?.trim();
  const key = env.SUPABASE_SECRET_KEY?.trim();
  if (!rawUrl || !key) throw new DashboardError("SUPABASE_NOT_CONFIGURED", "Supabase is not configured.", 503);
  let base: URL;
  try {
    base = new URL(rawUrl);
  } catch {
    throw new DashboardError("SUPABASE_CONFIG_INVALID", "SUPABASE_URL is invalid.", 503);
  }
  if (base.protocol !== "https:") throw new DashboardError("SUPABASE_CONFIG_INVALID", "SUPABASE_URL must use HTTPS.", 503);
  const today = tokyoDate(now);
  let response: Response;
  try {
    response = await fetchSupabase(new URL("/rest/v1/rpc/home_reunion", base), {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", apikey: key },
      body: JSON.stringify({ p_today: today }),
    });
  } catch {
    throw new DashboardError("SUPABASE_UNAVAILABLE", "Could not reach home_reunion.");
  }
  if (!response.ok) throw new DashboardError("SUPABASE_REQUEST_FAILED", "home_reunion failed.");
  const rows: unknown = await response.json();
  if (!Array.isArray(rows)) throw new DashboardError("SUPABASE_RESPONSE_INVALID", "home_reunion returned invalid data.");
  if (rows.length === 0) return { today, item: null };
  const item = toReunionItem(rows[0]);
  if (!item) throw new DashboardError("SUPABASE_RESPONSE_INVALID", "home_reunion returned invalid data.");
  return { today, item };
}
