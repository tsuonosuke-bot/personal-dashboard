import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("project-coach スキルは承認前に書かず、既存のProjectテーブルだけを使う（#364）", async () => {
  const skill = (await readFile(new URL("../skills/project-coach/SKILL.md", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  assert.match(skill, /^---\nname: project-coach\ndescription: /);
  assert.match(skill, /承認を得るまでは、projects・project_milestones・project_actions への INSERT \/ UPDATE を一切しない/);
  assert.match(skill, /無人実行（スケジュール）では、提案の表を出したところで止める/);
  assert.match(skill, /質問は1回に1つ/);
  // 使わなくなったProject系テーブルや新テーブルには書かない
  assert.doesNotMatch(skill, /(insert into|update) public\.(project_reviews|project_action_todos|project_habits|project_goal_requests|project_schedule_operations|project_items)\b/i);
  assert.doesNotMatch(skill, /create table/i);
  // 積み上げ型の指標と確認の記録は、承認後に既存テーブルへ入れる（#365・#366）
  assert.match(skill, /insert into public\.project_metrics \(project_id, metric, category, label, sort_order\)/);
  assert.match(skill, /insert into public\.project_checkins \(project_id, checked_on, summary, proposals, decisions\)/);
  // 更新は読んだ値との一致を条件にする
  assert.match(skill, /where id = <id> and outcome = \$t\$<読んだ値>\$t\$ returning id/);
});
