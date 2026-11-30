import { type AnthropicEnv } from "../../_shared/anthropicClient.ts";
import { regenerateKnowledgeQuestion, type RegenerationResult } from "../../_shared/reviewBatch.ts";
import {
  callRpc,
  isRecord,
  readItemId,
  readReviewJson,
  validateReviewQueueRequest,
} from "../../_shared/reviewQueue.ts";
import {
  readTargetEdit,
  saveTargetEdit,
  TargetSaveError,
} from "../../_shared/reviewTargetValidation.ts";
import {
  jsonResponse,
  methodNotAllowed,
  requestSupabaseRows,
  type SupabaseEnv,
} from "../../_shared/supabaseRest.ts";

interface FunctionContext {
  request: Request;
  env: SupabaseEnv & AnthropicEnv;
}

/**
 * その問題をどうしたか。discarded は出題中に取り下げた、withdrawn は採点前の回答を記録せずに取り消した、
 * kept は回答を残した（記録する）、already_graded は採点が始まっていて取り消せなかった。
 */
type Removal = "discarded" | "withdrawn" | "kept" | "already_graded";

/**
 * 意図と違う問いを直す。問う対象と出題の指示を保存し、出題中の問題は取り下げ、
 * 採点前の回答は withdraw のときだけ記録せずに取り消してから、そのカードの問題をその場で作り直す。
 * 採点が始まった回答は取り消せないので、設定だけを保存して次の出題から反映する。
 */
export const onRequest = async (context: FunctionContext): Promise<Response> => {
  if (context.request.method !== "POST") return methodNotAllowed("POST");
  const guard = validateReviewQueueRequest(context.request);
  if (guard) return guard;
  const json = await readReviewJson(context.request);
  if (!json.ok) return json.response;
  const body = isRecord(json.value) ? json.value : null;
  if (!body) return jsonResponse({ error: "リクエストの形式が正しくありません。" }, 400);
  const id = readItemId(body.id);
  if (id === null) return jsonResponse({ error: "idを指定してください。" }, 400);
  if (body.withdraw !== undefined && typeof body.withdraw !== "boolean") {
    return jsonResponse({ error: "withdrawは真偽値で指定してください。" }, 400);
  }
  const edit = readTargetEdit(body);
  if (!edit.ok) return jsonResponse({ error: edit.error }, 400);

  const found = await requestSupabaseRows(context.env, {
    table: "review_queue",
    params: new URLSearchParams({ select: "id,knowledge_id,status", id: `eq.${id}`, limit: "1" }),
  });
  if (!found.ok) return jsonResponse({ error: "問題を確認できませんでした。" }, 502);
  const row = found.rows[0];
  if (!isRecord(row) || typeof row.knowledge_id !== "string" || typeof row.status !== "string") {
    return jsonResponse({ error: "問題が見つかりません。" }, 404);
  }
  const knowledgeId = row.knowledge_id;

  // 先に設定を保存する。保存できなければ問題も回答もそのまま残す。
  let target;
  try {
    target = await saveTargetEdit(context.env, knowledgeId, edit.value);
  } catch (error) {
    console.error(
      "Failed to save review target",
      error instanceof Error ? error.message : "unknown error",
    );
    return error instanceof TargetSaveError
      ? jsonResponse({ error: error.message }, error.status)
      : jsonResponse({ error: "出題設定を保存できませんでした。" }, 502);
  }

  let removal: Removal;
  try {
    removal = await removeQuestion(context.env, id, row.status, body.withdraw === true);
  } catch (error) {
    console.error(
      "Failed to remove review question",
      error instanceof Error ? error.message : "unknown error",
    );
    return jsonResponse(
      { error: "出題設定は保存しましたが、問題を取り下げられませんでした。", target },
      502,
    );
  }

  let regenerated: RegenerationResult | null = null;
  if (removal === "discarded" || removal === "withdrawn") {
    try {
      regenerated = await regenerateKnowledgeQuestion(context.env, knowledgeId);
    } catch (error) {
      console.error(
        "Failed to regenerate review question",
        error instanceof Error ? error.message : "unknown error",
      );
      regenerated = { status: "failed", note: "問題を作り直せませんでした。" };
    }
  }

  return jsonResponse({
    id,
    knowledge_id: knowledgeId,
    removal,
    target,
    question: regenerated?.status === "added" ? regenerated.question : null,
    // 作り直せなかった理由。次の生成バッチで改めて作られる。
    note:
      regenerated && regenerated.status !== "added"
        ? `${regenerated.note}次の問題生成で、直した設定を使って作り直します。`
        : null,
  });
};

/** 状態に応じて問題を取り下げる。取り下げ・取り消しの途中で状態が変わっていれば、変わった後の状態で判断する。 */
async function removeQuestion(
  env: SupabaseEnv,
  id: number,
  status: string,
  withdraw: boolean,
): Promise<Removal> {
  if (status === "ready") {
    if ((await callRpc(env, "discard_review_question", { p_item_id: id })) === "discarded")
      return "discarded";
    // 読んだ後に状態が変わった。回答された、または古くなって破棄されたので、今の状態で決め直す。
    const current = await readStatus(env, id);
    if (current === "discarded") return "discarded";
    return current === "ready" ? "kept" : removeQuestion(env, id, current ?? "", withdraw);
  }
  if (status === "answered") {
    if (!withdraw) return "kept";
    const result = await callRpc(env, "withdraw_review_answer", { p_item_id: id });
    if (result === "withdrawn") return "withdrawn";
    return result === "grading" || result === "graded" ? "already_graded" : "kept";
  }
  if (status === "grading" || status === "graded") return "already_graded";
  // 採点エラー・取り下げ済みは、設定の保存だけを行う。
  return "kept";
}

async function readStatus(env: SupabaseEnv, id: number): Promise<string | null> {
  const found = await requestSupabaseRows(env, {
    table: "review_queue",
    params: new URLSearchParams({ select: "status", id: `eq.${id}`, limit: "1" }),
  });
  if (!found.ok) throw new Error("問題の状態を確認できませんでした。");
  const row = found.rows[0];
  return isRecord(row) && typeof row.status === "string" ? row.status : null;
}
