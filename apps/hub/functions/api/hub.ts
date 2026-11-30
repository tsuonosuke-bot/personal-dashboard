import { isHubPart, loadHub, loadHubPart, publicHubError, type HubEnv } from "../_shared/hub.ts";
import { normalizeHidden } from "../_shared/homeSettings.ts";

interface FunctionContext {
  request: Request;
  env: HubEnv;
}

const headers = { "Cache-Control": "private, no-store", "Content-Type": "application/json; charset=utf-8" };

export const onRequest = async (context: FunctionContext): Promise<Response> => {
  if (context.request.method !== "GET") {
    return new Response("Method Not Allowed\n", { status: 405, headers: { Allow: "GET" } });
  }
  try {
    const params = new URL(context.request.url).searchParams;
    // 画面が非表示にしている欄（?hidden=journal,expenses）。知らない名前は無視する。
    const hidden = normalizeHidden((params.get("hidden") || "").split(","));
    // ?part= を付けると、取得元のまとまり1つ分だけを読んで返す（#334）。付けなければ全部。
    const part = params.get("part");
    if (part !== null && !isHubPart(part)) {
      return Response.json({ error: { code: "HUB_PART_INVALID", message: "読み込む範囲の指定が正しくありません。" } }, { status: 400, headers });
    }
    const body = part === null ? await loadHub(context.env, new Date(), { hidden }) : await loadHubPart(context.env, part, new Date(), { hidden });
    return Response.json(body, { headers });
  } catch (error) {
    const failure = publicHubError(error);
    console.error(`hub request failed: ${failure.code}`);
    return Response.json(
      { error: { code: failure.code, message: failure.message } },
      { status: failure.status, headers },
    );
  }
};
