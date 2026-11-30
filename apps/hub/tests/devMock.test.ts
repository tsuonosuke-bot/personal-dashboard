import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { createMockApi, parseDelay, parseFail } from "../dev/mockApi.ts";
import { HUB_PART_LISTS, HUB_PART_SUMMARY } from "../functions/_shared/hub.ts";

let server: Server;
let base = "";

before(async () => {
  const mock = createMockApi({ delay: { local: 0, finance: 0, knowledge: 0, journal: 0 } });
  server = createServer((req, res) =>
    mock(req, res, () => {
      res.statusCode = 404;
      res.end();
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => new Promise<void>((resolve) => server.close(() => resolve())));

test("mock env values parse only known parts", () => {
  assert.deepEqual(parseDelay("local:150, finance:3000,bad:1,knowledge:x"), {
    local: 150,
    finance: 3000,
  });
  assert.deepEqual(parseFail("finance, nope ,journal"), ["finance", "journal"]);
  assert.deepEqual(parseFail(undefined), []);
});

test("mock /api/hub?part= returns the same keys as the server part", async () => {
  for (const part of Object.keys(HUB_PART_LISTS) as Array<keyof typeof HUB_PART_LISTS>) {
    const response = await fetch(`${base}/api/hub?part=${part}`);
    assert.equal(response.status, 200, part);
    const payload = (await response.json()) as Record<string, unknown> & {
      summary: Record<string, unknown>;
    };
    assert.equal(payload.part, part);
    for (const key of HUB_PART_LISTS[part]) assert.ok(key in payload, `${part}.${key}`);
    assert.deepEqual(Object.keys(payload.summary).sort(), [...HUB_PART_SUMMARY[part]].sort(), part);
  }
});

test("mock failures can be switched on and off at runtime", async () => {
  await fetch(`${base}/api/__mock`, {
    method: "POST",
    body: JSON.stringify({ fail: ["finance"] }),
  });
  assert.equal((await fetch(`${base}/api/hub?part=finance`)).status, 502);
  assert.equal((await fetch(`${base}/api/hub?part=local`)).status, 200);
  await fetch(`${base}/api/__mock`, { method: "POST", body: JSON.stringify({ fail: [] }) });
  assert.equal((await fetch(`${base}/api/hub?part=finance`)).status, 200);
  assert.equal((await fetch(`${base}/api/hub?part=bad`)).status, 400);
});

test("mock inbox additions show up in the local part", async () => {
  const before = (await (await fetch(`${base}/api/hub?part=local`)).json()) as {
    summary: { pendingInbox: number };
  };
  const created = await fetch(`${base}/api/inbox`, {
    method: "POST",
    body: JSON.stringify({ content: "テスト" }),
  });
  assert.equal(created.status, 200);
  const afterAdd = (await (await fetch(`${base}/api/hub?part=local`)).json()) as {
    summary: { pendingInbox: number };
  };
  assert.equal(afterAdd.summary.pendingInbox, before.summary.pendingInbox + 1);
  assert.equal((await fetch(`${base}/api/unknown`)).status, 501);
});
