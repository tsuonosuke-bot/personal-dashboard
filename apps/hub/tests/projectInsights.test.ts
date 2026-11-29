import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { onRequest as insightsRoute } from "../functions/api/project-insights.ts";
import { groupMetricRows, toRelatedItem } from "../functions/_shared/projectInsights.ts";
import { renderMetrics, renderProjectDetail, renderRelated } from "../public/projects/coach-view.js";

const env = { SUPABASE_URL: "https://project.supabase.co", SUPABASE_SECRET_KEY: "server-secret" };
const metricRows = [
  { metric_id: 1, metric: "quiz_accuracy", label: "英語の正答率", week_start: "2026-11-16", value: "100.0", samples: 1 },
  { metric_id: 1, metric: "quiz_accuracy", label: "英語の正答率", week_start: "2026-11-23", value: 85.7, samples: 7 },
  { metric_id: 2, metric: "speaking_sessions", label: "英会話練習", week_start: "2026-11-16", value: 0, samples: null },
  { metric_id: 2, metric: "speaking_sessions", label: "英会話練習", week_start: "2026-11-23", value: 2, samples: null },
];
const neighbor = { source_type: "journal", source_id: "2026-11-20", title: "2026-11-20の日記", body: "英語の会議", meta: null, knowledge_id: null, entry_date: "2026-11-20", similarity: 0.61 };

test("#366: 指標と関連を1回ずつ読み取りのRPCで取り、週ごとにまとめて返す", async (t) => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: JSON.parse(String(init?.body)) });
    return Response.json(url.endsWith("/project_metric_weekly") ? metricRows : [neighbor]);
  });
  const response = await insightsRoute({ request: new Request("https://hub.example/api/project-insights?projectId=8"), env });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(calls.map((call) => call.url.split("/rpc/")[1]).sort(), ["project_metric_weekly", "semantic_neighbors"]);
  const neighborsCall = calls.find((call) => call.url.endsWith("/semantic_neighbors"))!;
  assert.deepEqual(neighborsCall.body, { p_source_type: "project", p_source_id: "8", p_kinds: ["inbox", "journal", "insight", "knowledge", "writing"], p_limit: 3 });
  assert.equal(payload.metrics.length, 2);
  assert.deepEqual(payload.metrics[0].weeks.map((week: { value: number }) => week.value), [100, 85.7]);
  assert.deepEqual(payload.related, [{ kind: "journal", id: "2026-11-20", title: "2026-11-20の日記", similarity: 0.61, href: null }]);
  const bad = await insightsRoute({ request: new Request("https://hub.example/api/project-insights?projectId=0"), env });
  assert.equal(bad.status, 400);
});

test("#366: 不正な行は受け取らず、関連は元の場所へのリンクを付ける", () => {
  assert.throws(() => groupMetricRows([{ ...metricRows[0], week_start: "11/23" }]));
  assert.throws(() => toRelatedItem({ ...neighbor, similarity: "0.6" }));
  assert.equal(toRelatedItem({ ...neighbor, source_type: "insight", knowledge_id: "11111111-1111-4111-8111-111111111111" }).href, "/knowledge/?knowledge=11111111-1111-4111-8111-111111111111");
  assert.equal(toRelatedItem({ ...neighbor, source_type: "writing", source_id: "29" }).href, "/writing/?id=29");
});

test("#366: 積み上げ型は指標を、どのProjectも関連（自動）を出す。達成型の表示は変わらない", () => {
  const metrics = groupMetricRows(metricRows);
  const html = renderMetrics(metrics);
  assert.match(html, /英語の正答率<\/span>\s*<b>86%<\/b>/);
  assert.match(html, /<small title="2026-11-16の週">100%<\/small>/);
  assert.match(html, /英会話練習<\/span>\s*<b>2<\/b>/);
  assert.match(renderRelated([toRelatedItem(neighbor)]), /日記 · 近さ0\.61/);
  const project = { id: 8, title: "英語", outcome: "会議を一人で進める", kind: "accumulate" as const, why: null, targetOn: null, updatedAt: "2026-11-29T00:00:00Z", actions: [], milestones: [] };
  const detail = renderProjectDetail(project, [], "2026-11-29", { metrics, related: [] });
  assert.match(detail, />指標（週ごと）</);
  assert.match(detail, />関連（自動）<[\s\S]*近いものはまだ見つかっていません/);
  const achieve = renderProjectDetail({ ...project, kind: "achieve" }, [], "2026-11-29", { metrics: [], related: [] });
  assert.doesNotMatch(achieve, /指標（週ごと）/);
  assert.match(renderProjectDetail(project, [], "2026-11-29", null), /指標を読み込めませんでした/);
});

test("#366: 指標の定義と集計は読み取りだけで、service_roleだけに開く", async () => {
  const sql = await readFile(new URL("../supabase/migrations/20261129130602_project_metrics.sql", import.meta.url), "utf8");
  assert.match(sql, /metric in \('quiz_accuracy', 'quiz_answers', 'speaking_sessions', 'knowledge_added', 'spend'\)/);
  assert.match(sql, /e\.voided_at is null/);
  assert.match(sql, /function public\.project_metric_weekly[\s\S]*language sql\s+stable/);
  assert.doesNotMatch(sql.slice(sql.indexOf("create or replace function")), /\b(insert into|update public\.|delete from)\b/i);
  assert.ok(sql.includes("revoke all on function public.project_metric_weekly(bigint, date, integer) from public, anon, authenticated;"));
  assert.ok(sql.includes("grant execute on function public.project_metric_weekly(bigint, date, integer) to service_role;"));
});
