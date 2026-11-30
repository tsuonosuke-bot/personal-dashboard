export type HubPartName = "local" | "knowledge" | "finance" | "journal";

export interface HubPartState {
  status: "loading" | "ready" | "error";
  source?: { state?: string; fetchedAt?: string } | null;
  message?: string;
}

/** 届いたまとまりを合わせたホームの状態。 */
export interface HomeHub {
  navigation: Record<string, string> | null;
  summary: Record<string, unknown>;
  availability: Record<string, boolean>;
  lists: Record<string, unknown>;
  /** まとまりごとに、前に返った件数・取得可否のキー（読めなかったときに不明へ戻すため）。 */
  keys: Record<string, { summary: string[]; availability: string[] }>;
  parts: Record<string, HubPartState>;
}

export const HUB_PARTS: HubPartName[];
export const HUB_PART_LISTS: Record<string, string[]>;
export function partUrl(part: string, hidden: string[]): string;
export function emptyHub(): HomeHub;
export function withLoading(hub: HomeHub, parts: string[]): HomeHub;
export function withPart(hub: HomeHub, part: string, payload: Record<string, any>): HomeHub;
export function withPartError(hub: HomeHub, part: string, message: string): HomeHub;
export function partStatus(hub: HomeHub, part: string): HubPartState["status"];
export function hubSource(hub: HomeHub): {
  state: "live" | "partial" | "error" | "loading";
  fetchedAt: string | null;
};
