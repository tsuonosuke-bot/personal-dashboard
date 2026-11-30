import {
  isRecord,
  readReviewJson,
  validateReviewQueueRequest,
} from "../../../_shared/reviewQueue.ts";
import {
  readTargetEdit,
  readTargetView,
  saveTargetEdit,
  TargetSaveError,
} from "../../../_shared/reviewTargetValidation.ts";
import { jsonResponse, methodNotAllowed, type SupabaseEnv } from "../../../_shared/supabaseRest.ts";

interface FunctionContext {
  request: Request;
  env: SupabaseEnv;
  params: { id?: string | string[] };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * ナレッジ詳細の「出題設定」。GETは今の問う対象と指示、PUTはその保存。
 * 保存しても出題待ちの問題は作り直さない（次に作る問題から反映される）。
 */
export const onRequest = async (context: FunctionContext): Promise<Response> => {
  const method = context.request.method;
  if (method !== "GET" && method !== "PUT") return methodNotAllowed("GET, PUT");
  const raw = context.params.id;
  const id = Array.isArray(raw) ? raw[0] : raw;
  if (!id || !UUID_PATTERN.test(id))
    return jsonResponse({ error: "IDの形式が正しくありません。" }, 400);
  const knowledgeId = id.toLowerCase();

  if (method === "GET") {
    try {
      return jsonResponse({ target: await readTargetView(context.env, knowledgeId) });
    } catch (error) {
      console.error(
        "Failed to read review target",
        error instanceof Error ? error.message : "unknown error",
      );
      return jsonResponse({ error: "出題設定を取得できませんでした。" }, 502);
    }
  }

  const guard = validateReviewQueueRequest(context.request);
  if (guard) return guard;
  const json = await readReviewJson(context.request);
  if (!json.ok) return json.response;
  const body = isRecord(json.value) ? json.value : null;
  if (!body) return jsonResponse({ error: "リクエストの形式が正しくありません。" }, 400);
  const edit = readTargetEdit(body);
  if (!edit.ok) return jsonResponse({ error: edit.error }, 400);
  try {
    return jsonResponse({ target: await saveTargetEdit(context.env, knowledgeId, edit.value) });
  } catch (error) {
    console.error(
      "Failed to save review target",
      error instanceof Error ? error.message : "unknown error",
    );
    return error instanceof TargetSaveError
      ? jsonResponse({ error: error.message }, error.status)
      : jsonResponse({ error: "出題設定を保存できませんでした。" }, 502);
  }
};
