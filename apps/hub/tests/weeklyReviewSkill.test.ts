import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("weekly-review スキルは承認前に書かず、無人実行では提案の表で止まる（#362）", async () => {
  const skill = (await readFile(new URL("../skills/weekly-review/SKILL.md", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  assert.match(skill, /^---\nname: weekly-review\ndescription: /);
  assert.match(skill, /承認を得るまでは、どのテーブルにも INSERT \/ UPDATE しない/);
  assert.match(skill, /無人の定期実行では、提案の表を出したところで止める/);
  assert.match(skill, /semantic_neighbors\(/);
  assert.match(skill, /project-coach/);
  // 読み取りのSQLだけを載せる
  assert.doesNotMatch(skill, /\b(insert into|update public\.|delete from)\b/i);
});
