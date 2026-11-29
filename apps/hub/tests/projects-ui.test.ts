import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { completionPlan, recentMoves, renderProjectDetail, renderProjectRow, weekActions } from "../public/projects/coach-view.js";
import { normalizeProjects } from "../functions/_shared/projects.ts";
import { readProjectUpdateInput } from "../functions/_shared/projectValidation.ts";

const action = (id: number, status: string, extra: Record<string, unknown> = {}) => ({
  id, content: `一手${id}`, status, dueOn: null, sortOrder: id, completedAt: null, updatedAt: "2026-11-29T00:00:00Z", milestoneId: null, startOn: null, ...extra,
});
const project = {
  id: 7, title: "マイホーム", outcome: "2027-03-31までに戸建ての売買契約を結ぶ", kind: "achieve" as const, why: "娘が生まれたから",
  targetOn: "2027-03-31", stale: false, updatedAt: "2026-11-29T00:00:00Z", theme: null,
  actions: [action(3, "queued", { dueOn: "2026-12-13" }), action(2, "next", { dueOn: "2026-12-06" }), action(1, "done", { completedAt: "2026-11-28T10:00:00Z" })],
  milestones: [
    { id: 20, title: "事前審査で借りられる額を知る", status: "open" as const, dueOn: "2026-12-15", sortOrder: 1, completedAt: null, updatedAt: "2026-11-29T00:00:00Z" },
    { id: 21, title: "3〜5件を内見する", status: "open" as const, dueOn: null, sortOrder: 2, completedAt: null, updatedAt: "2026-11-29T00:00:00Z" },
  ],
};

test("#365: 今週の一手は着手中を先頭に期日順。終えた一手と段取りは最近の動きに出る", () => {
  assert.deepEqual(weekActions(project).map((entry) => entry.id), [2, 3]);
  assert.deepEqual(recentMoves(project).map((move) => move.label), ["一手1"]);
});

test("#365: 一手を終えたら、次の候補へ送る。候補が無いときだけ1行で聞き、4択は出さない", () => {
  assert.deepEqual(completionPlan(project, project.actions[1]), { kind: "advance", nextActionId: 3 });
  assert.deepEqual(completionPlan(project, project.actions[0]), { kind: "complete" });
  assert.deepEqual(completionPlan({ ...project, actions: [action(2, "next")] }, action(2, "next")), { kind: "ask" });
});

test("#365: 1Project1画面は完了条件・なぜ・段取り・今週の一手・最近の動き・確認の履歴を出し、文字をエスケープする", () => {
  const html = renderProjectDetail({ ...project, why: "<b>娘</b>" }, [{ id: 1, checkedOn: "2026-11-29", summary: "計画を立てた", decisions: "見に行く3件を選ぶ" }], "2026-12-10");
  for (const heading of ["完了条件", "段取り", "今週の一手", "最近の動き", "確認の履歴"]) assert.match(html, new RegExp(`>${heading}<`));
  assert.doesNotMatch(html, /<b>娘<\/b>/);
  assert.match(html, /data-complete-action="2"/);
  assert.match(html, /data-toggle-step="20"/);
  assert.match(html, /class="late">12\/6</);
  assert.match(html, /決めたこと: 見に行く3件を選ぶ/);
  assert.match(renderProjectDetail({ ...project, kind: "accumulate" }, null, "2026-11-29"), />目指す状態<[\s\S]*確認の履歴を読み込めませんでした/);
  const row = renderProjectRow(project, "2026-11-29");
  assert.match(row, /href="\/projects\/\?id=7"/);
  assert.match(row, /一手2/);
  assert.match(row, /次の段取り: 事前審査で借りられる額を知る/);
});

test("#365: 型・なぜやるかを読み、送られたときだけ書き換える。古い行は達成型として読む", async () => {
  const base = { id: 7, title: "マイホーム", outcome: "契約", theme: null, status: "active", target_on: null, review_on: null, waiting_for: null, completed_at: null, created_at: "2026-09-25T00:00:00Z", updated_at: "2026-11-29T00:00:00Z" };
  const { projects } = normalizeProjects([base, { ...base, id: 8, kind: "accumulate", why: "理由" }], [], [], []);
  const legacy = projects.find((entry) => entry.id === 7)!;
  const withKind = projects.find((entry) => entry.id === 8)!;
  assert.equal(legacy.kind, "achieve");
  assert.equal(legacy.why, null);
  assert.equal(withKind.kind, "accumulate");
  assert.equal(withKind.why, "理由");
  const request = (body: unknown) => new Request("https://hub.example/api/projects", { method: "PATCH", body: JSON.stringify(body) });
  const plain = { id: 7, title: "x", outcome: "y", theme: null, targetOn: null, originalUpdatedAt: "2026-11-29T00:00:00Z" };
  const without = await readProjectUpdateInput(request(plain));
  assert.ok(without.ok && !("why" in without.value) && !("kind" in without.value));
  const withWhy = await readProjectUpdateInput(request({ ...plain, why: "娘", kind: "accumulate" }));
  assert.ok(withWhy.ok && withWhy.value.why === "娘" && withWhy.value.kind === "accumulate");
  assert.equal((await readProjectUpdateInput(request({ ...plain, kind: "habit" }))).ok, false);
});

test("#365: 画面から使わなくなった機能の入口を外し、データとmigrationは残す", async () => {
  const [html, script, sql] = await Promise.all([
    readFile(new URL("../public/projects/index.html", import.meta.url), "utf8"),
    readFile(new URL("../public/projects.js", import.meta.url), "utf8"),
    readFile(new URL("../supabase/migrations/20261129125718_project_coach_fields.sql", import.meta.url), "utf8"),
  ]);
  assert.doesNotMatch(html, /resolveModal|resolution-options|週次レビュー|project-todo-link/);
  assert.doesNotMatch(script, /project-habits|project-action-todos|project-goals|project-schedule|project-items/);
  assert.match(script, /openNewProjectOnLoad/);
  assert.match(sql, /add column if not exists kind text not null default 'achieve'/);
  assert.match(sql, /create table if not exists public\.project_checkins/);
  assert.doesNotMatch(sql, /drop table/i);
});
