import assert from "node:assert/strict";
import test from "node:test";
import { onRequest as splitRoute } from "../../hub/functions/knowledge/api/knowledge/[id]/split.ts";
import { onRequest as candidatesRoute } from "../../hub/functions/knowledge/api/knowledge/split-candidates.ts";
import { readSplitCards } from "../../hub/functions/knowledge/_shared/knowledgeSplit.ts";
import { parseDashboardRoute, dashboardRoutePath } from "../src/lib/dashboardRoute.ts";

const env = {
  SUPABASE_URL: "https://project.supabase.co",
  SUPABASE_SECRET_KEY: "server-secret",
  ANTHROPIC_API_KEY: "key",
};
const K1 = "11111111-1111-4111-8111-111111111111";
const card = (title: string) => ({
  title,
  explanation: "",
  target: `${title}で問うこと`,
  answer: `${title}の答え`,
});

function browserRequest(path: string, body: unknown, method = "POST"): Request {
  return new Request(`https://dashboard.example${path}`, {
    method,
    headers: {
      Origin: "https://dashboard.example",
      "Content-Type": "application/json",
      "X-Dashboard-Action": "review-queue",
    },
    body: method === "GET" ? undefined : JSON.stringify(body),
  });
}

async function withRpc(
  handler: (name: string, body: Record<string, unknown>) => Response | unknown,
  run: (calls: { name: string; body: Record<string, unknown> }[]) => Promise<void>,
) {
  const calls: { name: string; body: Record<string, unknown> }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    const rpc = url.pathname.match(/^\/rest\/v1\/rpc\/(.+)$/);
    if (!rpc) throw new Error(`unexpected ${url}`);
    calls.push({ name: rpc[1], body });
    const result = handler(rpc[1], body);
    return result instanceof Response ? result : Response.json(result);
  };
  try {
    await run(calls);
  } finally {
    globalThis.fetch = original;
  }
}

test("分けたカードは2〜10枚で、タイトル・問うこと・答えが必要", () => {
  assert.equal(readSplitCards([card("a")]).ok, false);
  assert.equal(readSplitCards(Array.from({ length: 11 }, (_, i) => card(`c${i}`))).ok, false);
  assert.equal(readSplitCards([card("a"), { ...card("b"), answer: " " }]).ok, false);
  assert.equal(readSplitCards([card("a"), { ...card("b"), target: "x".repeat(301) }]).ok, false);
  const ok = readSplitCards([{ ...card("a"), title: " a " }, card("b")]);
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.value[0].title, "a");
});

test("分ける操作は、版を付けて split_knowledge に渡し、編集済みなら409を返す", async () => {
  const params = { id: K1 };
  await withRpc(
    (name) => (name === "split_knowledge" ? ["c1", "c2"] : null),
    async (calls) => {
      const response = await splitRoute({
        request: browserRequest(`/knowledge/api/knowledge/${K1}/split`, {
          action: "split",
          expected_key: "0123456789abcdef0123456789abcdef",
          cards: [card("a"), card("b")],
        }),
        env,
        params,
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { id: K1, children: ["c1", "c2"] });
      assert.equal(calls[0].body.p_expected_key, "0123456789abcdef0123456789abcdef");
      assert.equal((calls[0].body.p_children as unknown[]).length, 2);
    },
  );
  await withRpc(
    () => Response.json({ code: "PT409", message: "knowledge was edited" }, { status: 409 }),
    async () => {
      const response = await splitRoute({
        request: browserRequest(`/knowledge/api/knowledge/${K1}/split`, {
          action: "split",
          expected_key: "0123456789abcdef0123456789abcdef",
          cards: [card("a"), card("b")],
        }),
        env,
        params,
      });
      assert.equal(response.status, 409);
    },
  );
  await withRpc(
    () => {
      throw new Error("must not reach DB");
    },
    async () => {
      for (const body of [
        { action: "split", expected_key: "not-a-key", cards: [card("a"), card("b")] },
        { action: "split", expected_key: null, cards: [card("a")] },
        { action: "merge" },
      ]) {
        const response = await splitRoute({
          request: browserRequest(`/knowledge/api/knowledge/${K1}/split`, body),
          env,
          params,
        });
        assert.equal(response.status, 400, JSON.stringify(body));
      }
      const forged = await splitRoute({
        request: new Request(`https://dashboard.example/knowledge/api/knowledge/${K1}/split`, {
          method: "POST",
          body: "{}",
        }),
        env,
        params,
      });
      assert.equal(forged.status, 403);
    },
  );
});

test("「そのまま」は候補から外し、分割のつながりは元と分けたカードに分けて返す", async () => {
  const params = { id: K1 };
  await withRpc(
    (name, body) => {
      if (name === "set_split_decision") return body.p_decision;
      if (name === "get_knowledge_split") {
        return [
          {
            relation: "parent",
            id: "p",
            title: "元",
            mastery: "学習中",
            archived: true,
            position: 1,
          },
          {
            relation: "child",
            id: "c",
            title: "子",
            mastery: "未学習",
            archived: false,
            position: 1,
          },
        ];
      }
      return null;
    },
    async (calls) => {
      const kept = await splitRoute({
        request: browserRequest(`/knowledge/api/knowledge/${K1}/split`, { action: "keep" }),
        env,
        params,
      });
      assert.equal(kept.status, 200);
      assert.equal(calls[0].body.p_decision, "keep");
      const links = await splitRoute({
        request: new Request(`https://dashboard.example/knowledge/api/knowledge/${K1}/split`),
        env,
        params,
      });
      assert.deepEqual(await links.json(), {
        parent: { id: "p", title: "元" },
        children: [{ id: "c", title: "子", mastery: "未学習", archived: false }],
      });
    },
  );
});

test("分ける候補の判定は、未判定のカードがなければAIを呼ばない", async () => {
  await withRpc(
    (name) => (name === "list_compound_check_items" ? [] : null),
    async (calls) => {
      const response = await candidatesRoute({
        request: browserRequest("/knowledge/api/knowledge/split-candidates", {}),
        env,
      });
      assert.deepEqual(await response.json(), { checked: 0, unchecked: 0 });
      assert.deepEqual(
        calls.map((call) => call.name),
        ["list_compound_check_items"],
      );
    },
  );
});

test("整理ページの「分ける候補」タブはURLで開ける", () => {
  assert.deepEqual(parseDashboardRoute("https://knowledge.example/?view=organize&tab=split"), {
    kind: "organize",
    tab: "split",
    questionId: null,
  });
  assert.equal(
    dashboardRoutePath("https://knowledge.example/", {
      kind: "organize",
      tab: "split",
      questionId: null,
    }),
    "/?view=organize&tab=split",
  );
});
