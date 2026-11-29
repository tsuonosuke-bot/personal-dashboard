import { fetchSupabase } from "@personal-dashboards/auth";
import { DashboardError, type DashboardEnv } from "./dashboard.ts";

// Projectの毎週の確認の記録（#365）。書くのはスキル（承認後のSQL）だけで、画面は読むだけ。

export interface ProjectCheckin {
  id: number;
  checkedOn: string;
  summary: string;
  decisions: string | null;
  proposals: unknown[];
}

const LIMIT = 10;

export function readCheckinProjectId(url: URL): number | null {
  const raw = url.searchParams.get("projectId") || "";
  const id = /^[1-9]\d{0,15}$/.test(raw) ? Number(raw) : NaN;
  return Number.isSafeInteger(id) ? id : null;
}

export function toCheckin(row: unknown): ProjectCheckin | null {
  if (!row || typeof row !== "object") return null;
  const value = row as Record<string, unknown>;
  if (!Number.isSafeInteger(value.id) || typeof value.checked_on !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value.checked_on)) return null;
  if (typeof value.summary !== "string" || (value.decisions !== null && typeof value.decisions !== "string") || !Array.isArray(value.proposals)) return null;
  return { id: value.id as number, checkedOn: value.checked_on, summary: value.summary, decisions: value.decisions as string | null, proposals: value.proposals };
}

export async function listProjectCheckins(env: DashboardEnv, projectId: number): Promise<ProjectCheckin[]> {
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
  const endpoint = new URL("/rest/v1/project_checkins", base);
  endpoint.searchParams.set("select", "id,checked_on,summary,decisions,proposals");
  endpoint.searchParams.set("project_id", `eq.${projectId}`);
  endpoint.searchParams.set("order", "checked_on.desc,id.desc");
  endpoint.searchParams.set("limit", String(LIMIT));
  let response: Response;
  try {
    response = await fetchSupabase(endpoint, { headers: { Accept: "application/json", apikey: key } });
  } catch {
    throw new DashboardError("SUPABASE_UNAVAILABLE", "Could not reach project_checkins.");
  }
  if (!response.ok) throw new DashboardError("SUPABASE_REQUEST_FAILED", "project_checkins read failed.");
  const rows: unknown = await response.json();
  if (!Array.isArray(rows)) throw new DashboardError("SUPABASE_RESPONSE_INVALID", "project_checkins returned invalid data.");
  const items = rows.map(toCheckin);
  if (items.some((item) => item === null)) throw new DashboardError("SUPABASE_RESPONSE_INVALID", "project_checkins returned invalid data.");
  return items as ProjectCheckin[];
}
