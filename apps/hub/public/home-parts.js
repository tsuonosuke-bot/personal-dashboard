// ホームの欄を取得元のまとまりごとに読む（#334）。DOMに触れない部分（テストから直接読む）。
// まとまりの中身はサーバーの HUB_PARTS / HUB_PART_LISTS（functions/_shared/hub.ts）が正本。テストで一致を確かめる。

/**
 * 読み始める順。速いSupabaseのまとまりを先に頼む。
 * @type {typeof import("./home-parts.d.ts").HUB_PARTS}
 */
export const HUB_PARTS = ["local", "knowledge", "finance", "journal"];

/**
 * まとまりごとに返る一覧。
 * @type {typeof import("./home-parts.d.ts").HUB_PART_LISTS}
 */
export const HUB_PART_LISTS = {
  local: ["inbox", "focus"],
  finance: ["recentExpenses"],
  knowledge: ["knowledge"],
  journal: ["journalMoments", "journalTrend"],
};

/**
 * まとまり1つ分のURL。非表示の欄も伝え、その欄だけが使う取得元は読ませない。
 * @type {typeof import("./home-parts.d.ts").partUrl}
 */
export function partUrl(part, hidden) {
  const query = hidden.length ? `&hidden=${hidden.map(encodeURIComponent).join(",")}` : "";
  return `/api/hub?part=${encodeURIComponent(part)}${query}`;
}

/**
 * まだ何も届いていない状態。parts[part].status は loading・ready・error のどれか（未着手なら無し）。
 * @type {typeof import("./home-parts.d.ts").emptyHub}
 */
export function emptyHub() {
  return { navigation: null, summary: {}, availability: {}, lists: {}, keys: {}, parts: {} };
}

/**
 * これから読むまとまりを読み込み中にする。表示中のデータがあるまとまりは、届くまで今の内容を残す。
 * @type {typeof import("./home-parts.d.ts").withLoading}
 */
export function withLoading(hub, parts) {
  const next = { ...hub.parts };
  for (const part of parts) if (next[part]?.status !== "ready") next[part] = { status: "loading" };
  return { ...hub, parts: next };
}

/**
 * 届いたまとまりを足す。件数・取得可否・一覧は、そのまとまりが返したものだけを置き換える。
 * @type {typeof import("./home-parts.d.ts").withPart}
 */
export function withPart(hub, part, payload) {
  const summary = payload.summary || {};
  const availability = payload.availability || {};
  const lists = Object.fromEntries((HUB_PART_LISTS[part] || []).map((key) => [key, payload[key]]));
  return {
    navigation: payload.navigation || hub.navigation,
    summary: { ...hub.summary, ...summary },
    availability: { ...hub.availability, ...availability },
    lists: { ...hub.lists, ...lists },
    keys: {
      ...hub.keys,
      [part]: { summary: Object.keys(summary), availability: Object.keys(availability) },
    },
    parts: { ...hub.parts, [part]: { status: "ready", source: payload.source || null } },
  };
}

/**
 * 読めなかったまとまり。前に読めていた件数は古いまま見せず、不明（null）・取得不可にする。
 * @type {typeof import("./home-parts.d.ts").withPartError}
 */
export function withPartError(hub, part, message) {
  const known = hub.keys[part] || { summary: [], availability: [] };
  return {
    ...hub,
    summary: { ...hub.summary, ...Object.fromEntries(known.summary.map((key) => [key, null])) },
    availability: {
      ...hub.availability,
      ...Object.fromEntries(known.availability.map((key) => [key, false])),
    },
    parts: { ...hub.parts, [part]: { status: "error", message } },
  };
}

/** @type {typeof import("./home-parts.d.ts").partStatus} */
export function partStatus(hub, part) {
  return hub.parts[part]?.status || "loading";
}

/**
 * 右上の表示。届いたまとまりが1つもなく失敗があれば接続エラー、一部でも失敗・取得不可があれば一部取得不可。
 * fetchedAt は届いたまとまりのうち最も新しい時刻。
 */
/** @type {typeof import("./home-parts.d.ts").hubSource} */
export function hubSource(hub) {
  const parts = Object.values(hub.parts);
  const ready = parts.filter((part) => part.status === "ready");
  const failed = parts.some((part) => part.status === "error");
  const fetchedAt =
    ready
      .map((part) => part.source?.fetchedAt)
      .filter((value) => typeof value === "string")
      .sort()
      .at(-1) || null;
  if (!ready.length) return { state: failed ? "error" : "loading", fetchedAt };
  const partial = failed || ready.some((part) => part.source?.state === "partial");
  return { state: partial ? "partial" : "live", fetchedAt };
}
