import { type AnthropicEnv } from "../../../_shared/anthropicClient.ts";
import { readSplitCards, suggestSplit } from "../../../_shared/knowledgeSplit.ts";
import {
  callRpc,
  isRecord,
  readReviewJson,
  validateReviewQueueRequest,
} from "../../../_shared/reviewQueue.ts";
import {
  jsonResponse,
  methodNotAllowed,
  requestSupabaseFunction,
  requestSupabaseRows,
  type SupabaseEnv,
} from "../../../_shared/supabaseRest.ts";

interface FunctionContext {
  request: Request;
  env: SupabaseEnv & AnthropicEnv;
  params: { id?: string | string[] };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function readLinks(rows: unknown) {
  const list = Array.isArray(rows) ? rows : [];
  const links = list.flatMap((row) =>
    isRecord(row) &&
    typeof row.id === "string" &&
    typeof row.title === "string" &&
    (row.relation === "parent" || row.relation === "child")
      ? [
          {
            relation: row.relation,
            id: row.id,
            title: row.title,
            mastery: typeof row.mastery === "string" ? row.mastery : "",
            archived: row.archived === true,
          },
        ]
      : [],
  );
  const parent = links.find((link) => link.relation === "parent") ?? null;
  return {
    parent: parent ? { id: parent.id, title: parent.title } : null,
    children: links
      .filter((link) => link.relation === "child")
      .map(({ id, title, mastery, archived }) => ({ id, title, mastery, archived })),
  };
}

/**
 * カードの分割。GETは元のナレッジと、分けたカードの一覧。POSTの action は
 * suggest（AIの分け方の案。保存しない）・split（確認した案で分ける）・keep（分けずにこのまま）・undecide（決定を戻す）。
 */
export const onRequest = async (context: FunctionContext): Promise<Response> => {
  const method = context.request.method;
  if (method !== "GET" && method !== "POST") return methodNotAllowed("GET, POST");
  const raw = context.params.id;
  const id = Array.isArray(raw) ? raw[0] : raw;
  if (!id || !UUID_PATTERN.test(id))
    return jsonResponse({ error: "IDの形式が正しくありません。" }, 400);
  const knowledgeId = id.toLowerCase();

  if (method === "GET") {
    try {
      return jsonResponse(
        readLinks(
          await callRpc(context.env, "get_knowledge_split", { p_knowledge_id: knowledgeId }),
        ),
      );
    } catch (error) {
      console.error(
        "Failed to read knowledge split",
        error instanceof Error ? error.message : "unknown error",
      );
      return jsonResponse({ error: "分割の情報を取得できませんでした。" }, 502);
    }
  }

  const guard = validateReviewQueueRequest(context.request);
  if (guard) return guard;
  const json = await readReviewJson(context.request);
  if (!json.ok) return json.response;
  const body = isRecord(json.value) ? json.value : null;
  if (!body) return jsonResponse({ error: "リクエストの形式が正しくありません。" }, 400);

  if (body.action === "keep" || body.action === "undecide") {
    try {
      await callRpc(context.env, "set_split_decision", {
        p_knowledge_id: knowledgeId,
        p_decision: body.action === "keep" ? "keep" : null,
      });
      return jsonResponse({ id: knowledgeId, decision: body.action === "keep" ? "keep" : null });
    } catch {
      return jsonResponse({ error: "保存できませんでした。" }, 502);
    }
  }

  if (body.action === "suggest") {
    const found = await requestSupabaseRows(context.env, {
      table: "knowledge",
      params: new URLSearchParams({
        select: "title,explanation,category,knowledge_content_key",
        id: `eq.${knowledgeId}`,
        archived: "eq.false",
        limit: "1",
      }),
    });
    if (!found.ok) return jsonResponse({ error: "ナレッジを確認できませんでした。" }, 502);
    const row = found.rows[0];
    if (!isRecord(row) || typeof row.title !== "string")
      return jsonResponse({ error: "ナレッジが見つかりません。" }, 404);
    const suggested = await suggestSplit(context.env, {
      title: row.title,
      explanation: typeof row.explanation === "string" ? row.explanation : null,
      category: typeof row.category === "string" ? row.category : "",
    });
    if (!suggested.ok) return jsonResponse({ error: suggested.error }, 502);
    return jsonResponse({
      cards: suggested.cards,
      content_key: typeof row.knowledge_content_key === "string" ? row.knowledge_content_key : null,
    });
  }

  if (body.action === "split") {
    const expectedKey = body.expected_key ?? null;
    // 開いた時点の本文のキー。null なら本文の変更を確かめない（AIの案を作れずに自分で書いた場合）。
    if (
      expectedKey !== null &&
      (typeof expectedKey !== "string" || !/^[0-9a-f]{32}$/.test(expectedKey))
    ) {
      return jsonResponse({ error: "expected_keyの形式が正しくありません。" }, 400);
    }
    const cards = readSplitCards(body.cards);
    if (!cards.ok) return jsonResponse({ error: cards.error }, 400);
    const result = await requestSupabaseFunction(context.env, "split_knowledge", {
      p_parent: knowledgeId,
      p_expected_key: expectedKey,
      p_children: cards.value,
    });
    if (!result.ok) {
      const status = result.upstreamStatus;
      // 版の不一致はDBが409（PT409）で返す。分ける前に編集されていたので、開き直してもらう。
      if (status === 409)
        return jsonResponse(
          { error: "分ける前にこのナレッジが編集されました。開き直してください。" },
          409,
        );
      return jsonResponse({ error: "分けられませんでした。" }, status === 404 ? 404 : 502);
    }
    const ids = Array.isArray(result.data)
      ? result.data.filter((value): value is string => typeof value === "string")
      : [];
    return jsonResponse({ id: knowledgeId, children: ids });
  }

  return jsonResponse(
    { error: "actionは suggest・split・keep・undecide のいずれかで指定してください。" },
    400,
  );
};
