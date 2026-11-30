import assert from "node:assert/strict";
import test from "node:test";
import { hubReadFixture } from "./readModelFixtures.ts";
import {
  HUB_PART_LISTS,
  HUB_PART_SUMMARY,
  HUB_PARTS,
  isHubPart,
  loadHub,
  loadHubPart,
  type HubPart,
} from "../functions/_shared/hub.ts";
import { onRequest as hubRoute } from "../functions/api/hub.ts";

// #334: ホームの欄をまとまりごとに別々に読み、遅い取得元がほかの欄を待たせないようにする。

const now = new Date("2026-09-14T03:00:00.000Z");
const env = {
  SUPABASE_URL: "https://compass.supabase.co",
  SUPABASE_SECRET_KEY: "server-secret",
  HUB_SERVICE_TOKEN: "hub-service-token-that-is-at-least-32-characters",
  NAV_KNOWLEDGE_URL: "https://knowledge-50b.pages.dev/",
  NAV_FINANCIAL_URL: "https://finance-9qq.pages.dev/",
};
const PARTS = Object.keys(HUB_PARTS) as HubPart[];
const rich = {
  inbox: {
    pendingInbox: 5,
    items: [{ id: 1, content: "a", status: "pending", created_at: "2026-09-01T00:00:00Z" }],
  },
  wants: { activeWants: 7, untriagedWants: 2 },
  focus: {
    items: [
      {
        id: 1,
        source_route_id: 101,
        source_want_id: 201,
        content: "f",
        note: null,
        status: "active",
        sort_order: 1,
        created_at: "2026-09-01T00:00:00Z",
        updated_at: "2026-09-01T00:00:00Z",
      },
    ],
  },
  projects: { activeProjects: 3 },
  writing: { writingIdeas: 4 },
  expenses: {
    currentMonthSpend: 5000,
    previousMonthSpend: 9000,
    previousMonthToDateSpend: 4000,
    unclassifiedCount: 3,
    recentExpenses: [
      { id: 10, transaction_date: "2026-09-13", amount: 1200, title: "Lunch", category: "Food" },
    ],
  },
  knowledge: {
    dueCount: 11,
    weakCount: 6,
    date: "2026-09-14",
    todayAnswered: 8,
    items: [],
    reviewStatus: {
      ready_due: 5,
      waiting_grading: 1,
      grading_errors: 2,
      unconfirmed_results: 3,
      generation_held: 4,
    },
  },
};

/** fetch を差し替え、呼ばれた取得元を記録する。fail に合う URL は 500 を返す。 */
async function withFetch<T>(work: (calls: string[]) => Promise<T>, fail?: RegExp): Promise<T> {
  const original = globalThis.fetch;
  const originalError = console.error;
  const calls: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push(
      `${url.hostname.split(".")[0]}${url.pathname}${body.p_source ? `:${body.p_source}` : ""}`,
    );
    if (fail?.test(String(input))) return new Response("x", { status: 500 });
    return hubReadFixture(input, init, rich);
  };
  console.error = () => {};
  try {
    return await work(calls);
  } finally {
    globalThis.fetch = original;
    console.error = originalError;
  }
}

test("#334: the parts split every summary key and list of the full response, without overlap", async () => {
  const full = await withFetch(() => loadHub(env, now));
  const summaryKeys = PARTS.flatMap((part) => HUB_PART_SUMMARY[part] as readonly string[]);
  assert.equal(new Set(summaryKeys).size, summaryKeys.length);
  assert.deepEqual([...summaryKeys].sort(), Object.keys(full.summary).sort());
  const listKeys = PARTS.flatMap((part) => HUB_PART_LISTS[part] as readonly string[]);
  assert.deepEqual([...listKeys].sort(), [
    "focus",
    "inbox",
    "journalMoments",
    "journalTrend",
    "knowledge",
    "recentExpenses",
  ]);
  // availability の取得元はどれか1つのまとまりに入る。
  const sources = PARTS.flatMap((part) => HUB_PARTS[part] as readonly string[]);
  for (const name of Object.keys(full.availability)) assert.ok(sources.includes(name), name);
});

test("#334: each part reads only its own sources", async () => {
  const expected: Record<HubPart, string[]> = {
    local: [
      "compass/rest/v1/rpc/get_database_usage",
      "compass/rest/v1/rpc/get_hub_local_summary:focus",
      "compass/rest/v1/rpc/get_hub_local_summary:inbox",
      "compass/rest/v1/rpc/get_hub_local_summary:projects",
      "compass/rest/v1/rpc/get_hub_local_summary:wants",
      "compass/rest/v1/rpc/get_hub_local_summary:writing",
    ],
    finance: ["finance-9qq/api/hub-summary"],
    knowledge: ["knowledge-50b/api/hub-summary", "knowledge-50b/api/status"],
    journal: ["compass/rest/v1/daily_journal"],
  };
  for (const part of PARTS) {
    const calls = await withFetch(async (log) => {
      await loadHubPart(env, part, now);
      return log;
    });
    assert.deepEqual([...new Set(calls)].sort(), expected[part], part);
  }
});

test("#334: merging the four parts gives the same summary, availability and lists as the full response", async () => {
  const full = await withFetch(() => loadHub(env, now));
  const parts = await withFetch(() =>
    Promise.all(PARTS.map((part) => loadHubPart(env, part, now))),
  );
  const merged = parts.reduce<Record<string, Record<string, unknown>>>(
    (state, payload) => ({
      summary: { ...state.summary, ...payload.summary },
      availability: { ...state.availability, ...payload.availability },
      lists: {
        ...state.lists,
        ...Object.fromEntries(
          HUB_PART_LISTS[payload.part].map((key) => [
            key,
            (payload as Record<string, unknown>)[key],
          ]),
        ),
      },
    }),
    { summary: {}, availability: {}, lists: {} },
  );
  assert.deepEqual(merged.summary, full.summary);
  assert.deepEqual(merged.availability, full.availability);
  for (const key of Object.keys(merged.lists))
    assert.deepEqual(merged.lists[key], (full as Record<string, unknown>)[key], key);
  for (const payload of parts) {
    assert.equal(payload.source.state, "live");
    assert.deepEqual(payload.navigation, full.navigation);
  }
});

test("#334: a failing Finance fails only its own part; the local part still answers", async () => {
  const fail = /finance-9qq/;
  const local = await withFetch(() => loadHubPart(env, "local", now), fail);
  assert.equal(local.summary.pendingInbox, 5);
  assert.equal(local.source.state, "live");
  await assert.rejects(
    withFetch(() => loadHubPart(env, "finance", now), fail),
    { code: "HUB_SERVICE_REQUEST_FAILED" },
  );
  // Knowledgeの状態（警告用）だけが失敗しても、ナレッジのまとまりは一部取得不可で返る。
  const knowledge = await withFetch(() => loadHubPart(env, "knowledge", now), /api\/status/);
  assert.equal(knowledge.summary.reviewReadyDue, 5);
  assert.equal(knowledge.summary.reviewBatchAlerts, null);
});

test("#334: a part whose sections are all hidden reads nothing and returns empty instead of failing", async () => {
  const calls: string[] = [];
  const payload = await withFetch(async (log) => {
    const result = await loadHubPart(env, "journal", now, { hidden: ["journal", "closing"] });
    calls.push(...log);
    return result;
  });
  assert.deepEqual(calls, []);
  assert.deepEqual(payload.source.skipped, ["journal", "journalTrend"]);
  assert.deepEqual(payload.source.unavailable, []);
  assert.equal(payload.source.state, "live");
});

test("#334: the route accepts ?part=, rejects unknown parts, and still serves the full response without it", async () => {
  assert.equal(isHubPart("local"), true);
  assert.equal(isHubPart("toString"), false);
  await withFetch(async () => {
    const part = await hubRoute({
      request: new Request("https://hub.example/api/hub?part=finance"),
      env,
    });
    assert.equal(part.status, 200);
    const body = await part.json();
    assert.equal(body.part, "finance");
    assert.deepEqual(Object.keys(body.summary).sort(), [...HUB_PART_SUMMARY.finance].sort());
    assert.equal("inbox" in body, false);

    const invalid = await hubRoute({
      request: new Request("https://hub.example/api/hub?part=everything"),
      env,
    });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error.code, "HUB_PART_INVALID");

    const full = await hubRoute({ request: new Request("https://hub.example/api/hub"), env });
    assert.equal(full.status, 200);
    assert.equal("part" in (await full.json()), false);
  });
});

// ---------- 画面側（public/home-parts.js） ----------

test("#334: the page asks for the same parts and lists as the server defines", async () => {
  const client = await import("../public/home-parts.js");
  assert.deepEqual([...client.HUB_PARTS].sort(), [...PARTS].sort());
  for (const part of PARTS)
    assert.deepEqual(client.HUB_PART_LISTS[part], [...HUB_PART_LISTS[part]], part);
  // 速いSupabaseのまとまりを先に頼む。
  assert.equal(client.HUB_PARTS[0], "local");
});

test("#334: parts merge as they arrive, keep shown data while reloading, and a failed part clears only its own numbers", async () => {
  const { emptyHub, withLoading, withPart, withPartError, partStatus, hubSource } =
    await import("../public/home-parts.js");
  let hub = withLoading(emptyHub(), ["local", "finance"]);
  assert.equal(partStatus(hub, "local"), "loading");
  assert.equal(hubSource(hub).state, "loading");

  hub = withPart(hub, "finance", {
    part: "finance",
    source: { state: "live", fetchedAt: "2026-09-14T03:00:01.000Z" },
    availability: { expenses: true },
    navigation: { financial: "/finance/" },
    summary: { currentMonthSpend: 5000 },
    recentExpenses: [{ id: 1 }],
  });
  assert.equal(partStatus(hub, "finance"), "ready");
  assert.equal(partStatus(hub, "local"), "loading");
  assert.deepEqual(hub.lists.recentExpenses, [{ id: 1 }]);
  assert.equal(hubSource(hub).state, "live");

  hub = withPart(hub, "local", {
    part: "local",
    source: { state: "partial", fetchedAt: "2026-09-14T03:00:00.000Z" },
    availability: { inbox: true, focus: false },
    summary: { pendingInbox: 2 },
    inbox: [],
    focus: [],
  });
  assert.deepEqual(hub.summary, { currentMonthSpend: 5000, pendingInbox: 2 });
  assert.deepEqual(hubSource(hub), { state: "partial", fetchedAt: "2026-09-14T03:00:01.000Z" });

  // 読み直し中も、届いているまとまりは今の内容を残す。
  hub = withLoading(hub, ["local", "finance"]);
  assert.equal(partStatus(hub, "finance"), "ready");

  // 読めなかったまとまりの件数は古いまま見せず不明にする。ほかのまとまりは残す。
  hub = withPartError(hub, "finance", "家計簿へ接続できませんでした。");
  assert.equal(partStatus(hub, "finance"), "error");
  assert.equal(hub.summary.currentMonthSpend, null);
  assert.equal(hub.availability.expenses, false);
  assert.equal(hub.summary.pendingInbox, 2);
  assert.equal(hubSource(hub).state, "partial");
  // 再試行は失敗したまとまりを読み込み中に戻す。
  assert.equal(partStatus(withLoading(hub, ["finance"]), "finance"), "loading");

  // 何も届かずに失敗したら接続エラー。
  assert.equal(
    hubSource(withPartError(withLoading(emptyHub(), ["local"]), "local", "x")).state,
    "error",
  );
});

test("#334: the home renders each part's panels as they arrive and offers a retry per part", async () => {
  const { readFile } = await import("node:fs/promises");
  const script = await readFile(new URL("../public/hub.js", import.meta.url), "utf8");
  // まとまりごとに並べて読み、全体を1つの応答で待たない。
  assert.match(script, /Promise\.all\(parts\.map\(\(part\) => loadPart\(part\)\)\)/);
  assert.match(script, /fetch\(partUrl\(part, homeSettings\.hidden\(\)\)/);
  assert.doesNotMatch(script, /fetch\(hubUrl\(/);
  // 届いた時点で中身を見せて描く。
  const load = script.slice(
    script.indexOf("async function loadPart"),
    script.indexOf("async function loadHub"),
  );
  assert.match(load, /hub = withPart\(hub, part, payload\);[\s\S]*showHubContent\(\);/);
  assert.match(load, /hub = withPartError\(hub, part,/);
  // 欄ごとの読み込み中・失敗の表示と再試行。
  assert.match(script, /data-hub-retry="\$\{escapeHtml\(part\)\}"/);
  assert.match(
    script,
    /closest\("\[data-hub-retry\]"\)[\s\S]{0,80}retryPart\(button\.dataset\.hubRetry\)/,
  );
  // どのまとまりも読めなかったときだけ全体のエラーにする。
  assert.match(script, /if \(!hubHasData && results\.every\(\(result\) => result === false\)\)/);
  // Inboxの見送りではSupabaseのまとまりだけを読み直す。
  assert.match(script, /loadHub\(\{ silent: true, parts: \["local"\] \}\)/);
});
