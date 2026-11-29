import { type AnthropicEnv } from "../../_shared/anthropicClient.ts";
import { checkCompound, type CompoundCheckItem } from "../../_shared/knowledgeSplit.ts";
import { callRpc, isRecord, validateReviewQueueRequest } from "../../_shared/reviewQueue.ts";
import { jsonResponse, methodNotAllowed, type SupabaseEnv } from "../../_shared/supabaseRest.ts";

interface FunctionContext {
  request: Request;
  env: SupabaseEnv & AnthropicEnv;
}

/** 1回の判定でAIに渡すカード数。 */
const CHECK_BATCH = 20;

function isCheckItem(value: unknown): value is CompoundCheckItem & { remaining: number } {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    (value.explanation === null || typeof value.explanation === "string") &&
    typeof value.category === "string" &&
    typeof value.content_version === "number" &&
    typeof value.remaining === "number"
  );
}

async function remainingCount(env: SupabaseEnv): Promise<number> {
  const rows = await callRpc(env, "list_compound_check_items", { p_limit: 1 });
  return Array.isArray(rows) && isCheckItem(rows[0]) ? rows[0].remaining : 0;
}

/**
 * 分ける候補。GETは、AIが「独立した事実を複数含む」と判定し、まだ決めていないカードと、未判定の件数。
 * POSTは未判定のカードを最大20件AIで判定する（画面のボタンから繰り返し呼ぶ）。
 */
export const onRequest = async (context: FunctionContext): Promise<Response> => {
  const method = context.request.method;
  if (method === "GET") {
    try {
      const rows = await callRpc(context.env, "list_split_candidates", {});
      if (!Array.isArray(rows)) throw new Error("分ける候補の応答形式が正しくありません。");
      const items = rows.flatMap((row) =>
        isRecord(row) && typeof row.id === "string" && typeof row.title === "string"
          ? [
              {
                id: row.id,
                title: row.title,
                explanation: typeof row.explanation === "string" ? row.explanation : null,
                category: typeof row.category === "string" ? row.category : "",
                mastery: typeof row.mastery === "string" ? row.mastery : "",
                times_asked: typeof row.times_asked === "number" ? row.times_asked : 0,
                content_version: typeof row.content_version === "number" ? row.content_version : 0,
              },
            ]
          : [],
      );
      return jsonResponse({ items, unchecked: await remainingCount(context.env) });
    } catch (error) {
      console.error(
        "Failed to list split candidates",
        error instanceof Error ? error.message : "unknown error",
      );
      return jsonResponse({ error: "分ける候補を取得できませんでした。" }, 502);
    }
  }
  if (method !== "POST") return methodNotAllowed("GET, POST");
  const guard = validateReviewQueueRequest(context.request);
  if (guard) return guard;

  try {
    const rows = await callRpc(context.env, "list_compound_check_items", { p_limit: CHECK_BATCH });
    if (!Array.isArray(rows)) throw new Error("判定するカードの応答形式が正しくありません。");
    const items = rows.filter(isCheckItem);
    if (items.length === 0) return jsonResponse({ checked: 0, unchecked: 0 });
    const checked = await checkCompound(context.env, items);
    if (!checked.ok) return jsonResponse({ error: `判定できませんでした。${checked.error}` }, 502);
    const judged = items.filter((item) => checked.byId.has(item.id));
    if (judged.length > 0) {
      await callRpc(context.env, "save_review_targets", {
        p_items: judged.map((item) => ({
          knowledge_id: item.id,
          content_version: item.content_version,
          compound: checked.byId.get(item.id),
        })),
      });
    }
    return jsonResponse({ checked: judged.length, unchecked: await remainingCount(context.env) });
  } catch (error) {
    console.error(
      "Failed to check compound cards",
      error instanceof Error ? error.message : "unknown error",
    );
    return jsonResponse({ error: "判定できませんでした。" }, 502);
  }
};
