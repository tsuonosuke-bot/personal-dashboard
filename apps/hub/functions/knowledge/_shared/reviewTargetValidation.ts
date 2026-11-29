/** 問う対象と出題の指示を直すリクエストの検証と、DB行の読み直し。問いを直す画面とナレッジ詳細で共有する。 */
import { TARGET_LIMITS, type AnswerKind } from "./questionGenerationModel.ts";
import { callRpc, isRecord } from "./reviewQueue.ts";
import { type SupabaseEnv } from "./supabaseRest.ts";

/** keep は今の対象のまま、set は書いた内容を自分の対象にする、clear は外して次の生成でAIに選び直させる。 */
export type TargetAction = "keep" | "set" | "clear";

export interface TargetEdit {
  action: TargetAction;
  target: string | null;
  answer: string | null;
  instruction: string | null;
}

/** 画面へ返す、そのナレッジの今の出題設定。 */
export interface ReviewTargetView {
  target: string | null;
  answer: string | null;
  answer_kind: AnswerKind | null;
  target_source: "ai" | "user" | null;
  instruction: string | null;
}

export const EMPTY_TARGET_VIEW: ReviewTargetView = {
  target: null,
  answer: null,
  answer_kind: null,
  target_source: null,
  instruction: null,
};

function optionalText(
  value: unknown,
  label: string,
  limit: number,
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== "string")
    return { ok: false, error: `${label}は文字列で指定してください。` };
  const trimmed = value.trim();
  if (trimmed.length > limit)
    return { ok: false, error: `${label}は${limit}文字以内で入力してください。` };
  return { ok: true, value: trimmed || null };
}

/** 本文の target_action・target・answer・instruction を検証する。 */
export function readTargetEdit(
  body: Record<string, unknown>,
): { ok: true; value: TargetEdit } | { ok: false; error: string } {
  const action = body.target_action ?? "keep";
  if (action !== "keep" && action !== "set" && action !== "clear") {
    return { ok: false, error: "target_actionは keep・set・clear のいずれかで指定してください。" };
  }
  const target = optionalText(body.target, "問うこと", TARGET_LIMITS.target);
  if (!target.ok) return target;
  const answer = optionalText(body.answer, "答え", TARGET_LIMITS.answer);
  if (!answer.ok) return answer;
  const instruction = optionalText(body.instruction, "出題への指示", TARGET_LIMITS.instruction);
  if (!instruction.ok) return instruction;
  if (action === "set" && (!target.value || !answer.value)) {
    return { ok: false, error: "問うことと答えの両方を入力してください。" };
  }
  return {
    ok: true,
    value: {
      action,
      target: action === "set" ? target.value : null,
      answer: action === "set" ? answer.value : null,
      instruction: instruction.value,
    },
  };
}

/** set_review_target・get_review_targets の行を画面向けの形にする。形が合わなければ空の設定。 */
export function toTargetView(row: unknown): ReviewTargetView {
  if (!isRecord(row)) return EMPTY_TARGET_VIEW;
  const text = (value: unknown) =>
    typeof value === "string" && value.trim() ? value.trim() : null;
  const target = text(row.target);
  const answer = text(row.answer);
  const kind =
    row.answer_kind === "short" || row.answer_kind === "explain" ? row.answer_kind : null;
  const source =
    row.target_source === "ai" || row.target_source === "user" ? row.target_source : null;
  const pinned = target !== null && answer !== null && kind !== null && source !== null;
  return {
    target: pinned ? target : null,
    answer: pinned ? answer : null,
    answer_kind: pinned ? kind : null,
    target_source: pinned ? source : null,
    instruction: text(row.instruction),
  };
}

/** そのナレッジの今の出題設定。本文の編集で古くなったAIの対象は含まれない。 */
export async function readTargetView(
  env: SupabaseEnv,
  knowledgeId: string,
): Promise<ReviewTargetView> {
  const rows = await callRpc(env, "get_review_targets", { p_knowledge_ids: [knowledgeId] });
  if (!Array.isArray(rows)) throw new Error("出題設定の応答形式が正しくありません。");
  return toTargetView(rows[0]);
}

/** 出題設定を保存し、保存後の設定を返す。アーカイブ済みや存在しないナレッジは例外になる。 */
export async function saveTargetEdit(
  env: SupabaseEnv,
  knowledgeId: string,
  edit: TargetEdit,
): Promise<ReviewTargetView> {
  const row = await callRpc(env, "set_review_target", {
    p_knowledge_id: knowledgeId,
    p_target_action: edit.action,
    p_target: edit.target,
    p_answer: edit.answer,
    p_answer_kind: null,
    p_instruction: edit.instruction,
  });
  // 本文の編集で古くなったAIの対象を「そのまま」にした場合は、読み直すと null になる。
  return edit.action === "keep" ? readTargetView(env, knowledgeId) : toTargetView(row);
}
