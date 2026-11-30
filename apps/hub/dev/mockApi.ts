// 画面確認用のモックAPI（`npm run dev:mock`）。Supabaseや本番ログインなしで、ホームを手元のブラウザで動かす。
// /api/hub の応答はサーバーと同じ normalizeHub・pickHubPart で組み立てるので、形がサーバーとずれない。
// まとまりごとの遅延と失敗は、起動時の環境変数か POST /api/__mock で変えられる（README「モックで画面確認」）。
import type { IncomingMessage, ServerResponse } from "node:http";
import { HUB_PARTS, isHubPart, pickHubPart, type HubPart } from "../functions/_shared/hub.ts";
import {
  normalizeHub,
  type ExpenseRow,
  type InboxRow,
  type KnowledgeRow,
} from "../functions/_shared/hubModel.ts";
import { normalizeFocusRows, FOCUS_LIMIT, type FocusRow } from "../functions/_shared/focus.ts";
import { HOME_SECTIONS, type HomeSection } from "../functions/_shared/homeSettings.ts";

export interface MockControl {
  /** まとまりごとの応答までの待ち時間（ミリ秒）。 */
  delay: Partial<Record<HubPart, number>>;
  /** 502を返すまとまり。 */
  fail: HubPart[];
}

type Next = (error?: unknown) => void;

const DEFAULT_DELAY: Record<HubPart, number> = {
  local: 150,
  knowledge: 800,
  finance: 1500,
  journal: 300,
};

/** `local:150,finance:3000` の形を読む。 */
export function parseDelay(value: string | undefined): Partial<Record<HubPart, number>> {
  const delay: Partial<Record<HubPart, number>> = {};
  for (const entry of (value || "").split(",")) {
    const [part, ms] = entry.split(":");
    if (isHubPart(part?.trim()) && Number.isFinite(Number(ms)))
      delay[part.trim() as HubPart] = Math.max(0, Number(ms));
  }
  return delay;
}

/** `finance,knowledge` の形を読む。 */
export function parseFail(value: string | undefined): HubPart[] {
  return (value || "")
    .split(",")
    .map((part) => part.trim())
    .filter(isHubPart);
}

function isoDaysAgo(now: Date, days: number) {
  return new Date(now.getTime() - days * 86_400_000).toISOString();
}

function sampleData(now: Date) {
  const inbox: InboxRow[] = [
    { id: 101, content: "週末に読む本を決める", status: "pending", created_at: isoDaysAgo(now, 4) },
    {
      id: 102,
      content: "家計簿の未分類を見直す",
      status: "pending",
      created_at: isoDaysAgo(now, 2),
    },
    {
      id: 103,
      content: "SF6のコンボ練習メニューを作る",
      status: "pending",
      created_at: isoDaysAgo(now, 0),
    },
  ];
  const focus: FocusRow[] = [1, 2, 3].map((id) => ({
    id,
    source_route_id: id,
    source_want_id: id,
    content: `Focusの見本 ${id}`,
    note: id === 1 ? "メモつき" : null,
    status: "active",
    sort_order: id,
    created_at: isoDaysAgo(now, 10 - id),
    updated_at: isoDaysAgo(now, 1),
  }));
  const expenses: ExpenseRow[] = [
    {
      id: 1,
      transaction_date: isoDaysAgo(now, 0).slice(0, 10),
      amount: 1200,
      title: "ランチ",
      category: "01_食費",
      payer: null,
    },
    {
      id: 2,
      transaction_date: isoDaysAgo(now, 1).slice(0, 10),
      amount: 3480,
      title: "日用品",
      category: "97_未分類",
      payer: null,
    },
  ];
  const knowledge: KnowledgeRow[] = [
    {
      id: 11,
      title: "見本のナレッジ",
      category: "IT",
      mastery: 1,
      times_asked: 3,
      times_correct: 1,
      accuracy: 0.33,
      next_review_on: isoDaysAgo(now, 0).slice(0, 10),
    },
  ];
  return { inbox, focus, expenses, knowledge };
}

function sendJson(res: ServerResponse, body: unknown, status = 200) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  let text = "";
  for await (const chunk of req) text += chunk;
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function createMockApi(initial: Partial<MockControl> = {}) {
  let control: MockControl = {
    delay: { ...DEFAULT_DELAY, ...initial.delay },
    fail: initial.fail ?? [],
  };
  const data = sampleData(new Date());
  let hidden: HomeSection[] = [];
  let nextInboxId = 1000;

  function hub(now: Date) {
    const pending = data.inbox.filter((row) => row.status === "pending");
    return normalizeHub({
      now,
      counts: {
        pendingInbox: pending.length,
        activeWants: 6,
        untriagedWants: 2,
        activeProjects: 2,
        writingIdeas: 4,
        currentMonthSpend: 52_000,
        previousMonthSpend: 90_000,
        previousMonthToDateSpend: 48_000,
        unclassifiedExpenses: 1,
        dueKnowledge: 4,
        weakKnowledge: 1,
      },
      inboxRows: pending,
      expenseRows: data.expenses,
      knowledgeRows: data.knowledge,
      focusRows: data.focus,
      reviewStatus: {
        ready_due: 4,
        waiting_grading: 1,
        grading_errors: 0,
        unconfirmed_results: 0,
        generation_held: 0,
      },
    });
  }

  async function handleHub(url: URL, res: ServerResponse) {
    const part = url.searchParams.get("part");
    if (part === null) {
      await sleep(Math.max(0, ...Object.values(control.delay)));
      return sendJson(res, hub(new Date()));
    }
    if (!isHubPart(part))
      return sendJson(res, { error: "不明なまとまりです。", code: "HUB_PART_INVALID" }, 400);
    await sleep(control.delay[part] ?? 0);
    if (control.fail.includes(part))
      return sendJson(
        res,
        { error: "（モック）取得元へ接続できませんでした。", code: "HUB_SERVICE_UNAVAILABLE" },
        502,
      );
    return sendJson(res, pickHubPart(hub(new Date()), part));
  }

  function focusPayload() {
    const items = normalizeFocusRows(data.focus);
    return {
      items,
      activeCount: items.filter((item) => item.status === "active").length,
      limit: FOCUS_LIMIT,
    };
  }

  return async function mockApi(req: IncomingMessage, res: ServerResponse, next: Next) {
    const url = new URL(req.url || "/", "http://mock.local");
    if (!url.pathname.startsWith("/api/")) return next();
    const method = req.method || "GET";
    try {
      if (url.pathname === "/api/__mock") {
        if (method === "POST") {
          const body = (await readBody(req)) as Partial<MockControl>;
          control = {
            delay: {
              ...control.delay,
              ...(body.delay && typeof body.delay === "object" ? body.delay : {}),
            },
            fail: Array.isArray(body.fail) ? body.fail.filter(isHubPart) : control.fail,
          };
        }
        return sendJson(res, { ...control, parts: Object.keys(HUB_PARTS) });
      }
      if (url.pathname === "/api/hub") return await handleHub(url, res);
      if (url.pathname === "/api/home-settings") {
        if (method === "PUT" || method === "POST" || method === "PATCH") {
          const body = (await readBody(req)) as { hidden?: unknown };
          hidden = Array.isArray(body.hidden)
            ? HOME_SECTIONS.filter((key) => (body.hidden as unknown[]).includes(key))
            : hidden;
        }
        return sendJson(res, { hidden });
      }
      if (url.pathname === "/api/today") {
        // 今日やること。中身は空にしておく（ToDo・Projectの見本が要る確認では、ここに足す）。
        return sendJson(res, {
          todos: { data: { items: [] } },
          projects: { data: { summary: {}, projects: [] } },
        });
      }
      if (url.pathname === "/api/home-reunion") {
        return sendJson(res, {
          today: new Date().toISOString().slice(0, 10),
          item: {
            kind: "knowledge",
            id: "11",
            title: "見本のナレッジ",
            body: "モックの再会カード",
            href: "/knowledge/",
            reason: "昨日の日記に近い（モック）",
            similarity: 0.8,
          },
        });
      }
      if (url.pathname === "/api/focus") {
        if (method === "PATCH") {
          const body = (await readBody(req)) as { ids?: unknown };
          if (Array.isArray(body.ids)) {
            body.ids.forEach((id, index) => {
              const row = data.focus.find((candidate) => candidate.id === id);
              if (row) row.sort_order = index + 1;
            });
          }
        }
        return sendJson(res, focusPayload());
      }
      if (url.pathname === "/api/inbox" && method === "POST") {
        const body = (await readBody(req)) as { content?: unknown };
        const row = {
          id: nextInboxId++,
          content: String(body.content ?? ""),
          status: "pending",
          created_at: new Date().toISOString(),
        };
        data.inbox.push(row);
        return sendJson(res, {
          id: row.id,
          content: row.content,
          status: row.status,
          createdAt: row.created_at,
        });
      }
      if (url.pathname === "/api/inbox" && method === "PATCH") {
        const body = (await readBody(req)) as { id?: unknown; status?: unknown };
        const row = data.inbox.find((candidate) => candidate.id === body.id);
        if (row && typeof body.status === "string") row.status = body.status;
        return sendJson(res, row ?? {});
      }
      // まだ用意していないAPI。必要になった画面の確認で、ここに足す。
      return sendJson(res, { error: `モック未対応: ${method} ${url.pathname}` }, 501);
    } catch (error) {
      return next(error);
    }
  };
}
