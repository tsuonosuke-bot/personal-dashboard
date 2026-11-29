import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { onRequest as reunionRoute } from "../functions/api/home-reunion.ts";
import { toReunionItem, tokyoDate } from "../functions/_shared/homeReunion.ts";
import { reunionInboxText, reunionVisible, renderReunionBody } from "../public/home-reunion.js";

const env = { SUPABASE_URL: "https://project.supabase.co", SUPABASE_SECRET_KEY: "server-secret" };
const row = {
  source_type: "insight", source_id: "12", title: "ゲーミフィケーション", body: "進み具合が見えると続く",
  knowledge_id: "11111111-1111-4111-8111-111111111111", entry_date: null, similarity: 0.62,
  anchor_type: "journal", anchor_id: "2026-11-28", anchor_label: "仕事の進め方に\n迷った",
};

test("#361: 今日の再会は日本時間の今日で home_reunion を1回呼び、理由の1行と元のカードへのリンクを返す", async (t) => {
  const calls: Array<{ url: string; body: string; headers: Record<string, string> }> = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), body: String(init?.body), headers: init?.headers as Record<string, string> });
    return Response.json([row]);
  });
  const response = await reunionRoute({ request: new Request("https://hub.example/api/home-reunion"), env });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/rest\/v1\/rpc\/home_reunion$/);
  assert.deepEqual(JSON.parse(calls[0].body), { p_today: tokyoDate(new Date()) });
  assert.equal(calls[0].headers.apikey, "server-secret");
  assert.ok(!JSON.stringify(payload).includes("server-secret"));
  assert.deepEqual(payload.item, {
    kind: "insight", id: "12", title: "ゲーミフィケーション", body: "進み具合が見えると続く",
    href: "/knowledge/?knowledge=11111111-1111-4111-8111-111111111111", reason: "昨日の日記「仕事の進め方に 迷った」に近い", similarity: 0.62,
  });
});

test("#361: 対象がない日は item を null にし、画面は欄ごと出さない。閉じた日も出さない", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json([]));
  const payload = await (await reunionRoute({ request: new Request("https://hub.example/api/home-reunion"), env })).json();
  assert.equal(payload.item, null);
  assert.equal(reunionVisible(payload, null), false);
  const item = toReunionItem(row)!;
  assert.equal(reunionVisible({ today: "2026-11-29", item }, null), true);
  assert.equal(reunionVisible({ today: "2026-11-29", item }, "2026-11-29"), false);
  assert.equal(reunionVisible({ today: "2026-11-30", item }, "2026-11-29"), true);
});

test("#361: 日記には元のリンクを付けず、不正な行は受け取らない。表示は文字をエスケープする", () => {
  const journal = toReunionItem({ ...row, source_type: "journal", source_id: "2026-09-15", knowledge_id: null, anchor_type: "inbox", anchor_label: "" })!;
  assert.equal(journal.href, null);
  assert.equal(journal.reason, "最近のInboxに近い");
  assert.equal(toReunionItem({ ...row, source_type: "writing" }), null);
  assert.equal(toReunionItem({ ...row, similarity: "0.6" }), null);
  const html = renderReunionBody({ ...journal, title: "<b>x</b>" });
  assert.doesNotMatch(html, /<b>x<\/b>/);
  assert.match(html, /data-reunion-inbox/);
  assert.doesNotMatch(html, /href=/);
  assert.match(reunionInboxText(journal), /^再会: .+\n最近のInboxに近い（日記）$/);
});

test("#361: home_reunion は読み取りだけで、service_roleだけに開く。ホーム設定で隠せる", async () => {
  const [sql, html, settings] = await Promise.all([
    readFile(new URL("../supabase/migrations/20261129125031_home_reunion.sql", import.meta.url), "utf8"),
    readFile(new URL("../public/index.html", import.meta.url), "utf8"),
    readFile(new URL("../functions/_shared/homeSettings.ts", import.meta.url), "utf8"),
  ]);
  assert.match(sql, /semantic_neighbors\(v_anchor_type, v_anchor_id, array\['knowledge', 'insight', 'journal'\], 7\)/);
  assert.match(sql, /p_today - 30/);
  assert.doesNotMatch(sql, /\b(insert into|update public\.|delete from)\b/i);
  assert.ok(sql.includes("revoke all on function public.home_reunion(date) from public, anon, authenticated;"));
  assert.ok(sql.includes("grant execute on function public.home_reunion(date) to service_role;"));
  assert.match(html, /id="reunionPanel" data-home-section="reunion" data-home-label="今日の再会"[^>]*hidden>/);
  assert.match(settings, /"closing", "reunion", "focus"/);
});
