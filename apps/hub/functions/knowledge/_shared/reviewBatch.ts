import {
  cancelMessageBatch,
  createMessageBatch,
  QUIZ_MAX_TOKENS,
  QUIZ_MODEL,
  readMessageBatchResults,
  retrieveMessageBatch,
  type AnthropicEnv,
  type AnthropicToolCallResult,
} from "./anthropicClient.ts";
import {
  firstPassGradingRequest,
  gradeAnswers,
  instantGrade,
  isKnowledgeFact,
  type Grade,
  type GradingAnswer,
  type KnowledgeFact,
} from "./answerGrading.ts";
import {
  allowedFormats,
  buildGenerationRequest,
  generateQuestions,
  generationIssue,
  groupRecentNotes,
  groupReviewTargets,
  isPickedItem,
  NOTES_PER_ITEM,
  shuffle,
  type PickedItem,
  type RecentNote,
  type ReviewTargetInfo,
} from "./questionGeneration.ts";
import { AUTO_FORMAT, QUIZ_FORMATS, type QuizFormat } from "./quizValidation.ts";
import { callRpc, firstRow, isRecord } from "./reviewQueue.ts";
import { inFilter, requestSupabaseRows, type SupabaseEnv } from "./supabaseRest.ts";

export type BatchTrigger = "schedule" | "manual" | "after_grade";

export interface BatchSummary {
  kind: "generate" | "grade";
  /** busy: 同じ種類のバッチが実行中だったため何もしなかった。 */
  status: "succeeded" | "skipped" | "failed" | "busy";
  processed: number;
  succeeded: number;
  failed: number;
  note: string | null;
  /** 採点後に再学習分だけを生成したときの結果。 */
  followUp?: BatchSummary;
}

type BatchEnv = SupabaseEnv & AnthropicEnv;

/** 1回の採点バッチで取り出す回答数。 */
const GRADING_BATCH_SIZE = 30;

interface GenerationCandidate extends PickedItem {
  tags: string[];
  content_version: number;
}

function isGenerationCandidate(value: unknown): value is GenerationCandidate {
  if (!isPickedItem(value)) return false;
  const record = value as unknown as Record<string, unknown>;
  return Array.isArray(record.tags) && record.tags.every((tag) => typeof tag === "string")
    && typeof record.content_version === "number" && Number.isSafeInteger(record.content_version);
}

interface ClaimedAnswer {
  id: number;
  knowledge_id: string;
  format: QuizFormat;
  question: string;
  choices: string[] | null;
  correct_choice: string | null;
  prepared_explanation: string | null;
  answer_text: string;
}

function isClaimedAnswer(value: unknown): value is ClaimedAnswer {
  if (!isRecord(value)) return false;
  return typeof value.id === "number" && typeof value.knowledge_id === "string"
    && typeof value.format === "string" && (QUIZ_FORMATS as readonly string[]).includes(value.format)
    && typeof value.question === "string" && typeof value.answer_text === "string"
    && (value.choices === null || (Array.isArray(value.choices) && value.choices.every((c) => typeof c === "string")))
    && (value.correct_choice === null || typeof value.correct_choice === "string")
    && (value.prepared_explanation === null || typeof value.prepared_explanation === "string");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "不明なエラーが発生しました。";
}

async function beginRun(env: BatchEnv, kind: "generate" | "grade", trigger: BatchTrigger): Promise<number | null> {
  const data = await callRpc(env, "begin_review_batch", { p_kind: kind, p_trigger: trigger });
  return typeof data === "number" ? data : null;
}

async function finishRun(env: BatchEnv, runId: number, summary: BatchSummary): Promise<BatchSummary> {
  try {
    await callRpc(env, "finish_review_batch", {
      p_run_id: runId,
      p_status: summary.status === "busy" ? "skipped" : summary.status,
      p_processed: summary.processed,
      p_succeeded: summary.succeeded,
      p_failed: summary.failed,
      p_note: summary.note,
    });
  } catch (error) {
    // 実行記録の失敗で処理結果を失わせない。15分後に打ち切り扱いになる。
    console.error("Failed to finish review batch run", errorMessage(error));
  }
  return summary;
}

/*
 * 定期実行（schedule）はMessage Batches API（料金が半額）でAIへ依頼する。結果は非同期に返るため、
 * ある回で送信したバッチを、次以降の回（手動実行を含む）で回収する。結果待ちのバッチに入っている
 * カード・回答は新しい依頼に重ねない（採点は claim_review_answers が採点中のまま押さえ、生成は
 * pick_review_generation_candidates_ahead が候補から除く）。画面からの手動実行・採点直後の再学習分、
 * 定期実行でも再学習中のカードは、待たせないよう従来どおりその場で呼ぶ。
 */

/** バッチの結果を待つ上限。APIは24時間で期限切れにするので、それを過ぎたら諦めて記録を閉じる。 */
const AI_BATCH_MAX_AGE_MS = 25 * 60 * 60 * 1000;
const GENERATION_CUSTOM_ID = "generate";
/**
 * 定期実行で生成を依頼するカードの先読み（分）。問題が届くのは送信した次の回以降なので、
 * その場で作る手動実行（30分）より先まで見ておく。
 */
const SCHEDULED_LOOKAHEAD_MINUTES = 90;
const DEFAULT_LOOKAHEAD_MINUTES = 30;
const GRADING_CUSTOM_ID = "grade";

interface PendingAiBatch {
  id: number;
  provider_batch_id: string;
  knowledge_ids: string[];
  item_ids: number[];
  payload: unknown;
  created_at: string;
}

function isPendingAiBatch(value: unknown): value is PendingAiBatch {
  if (!isRecord(value)) return false;
  return typeof value.id === "number" && typeof value.provider_batch_id === "string"
    && Array.isArray(value.knowledge_ids) && value.knowledge_ids.every((id) => typeof id === "string")
    && Array.isArray(value.item_ids) && value.item_ids.every((id) => typeof id === "number")
    && typeof value.created_at === "string";
}

async function listPendingAiBatches(env: BatchEnv, kind: "generate" | "grade"): Promise<PendingAiBatch[]> {
  const rows = await callRpc(env, "list_pending_review_ai_batches", { p_kind: kind });
  if (!Array.isArray(rows)) throw new Error("結果待ちのAIバッチの応答形式が正しくありません。");
  const batches = rows.filter(isPendingAiBatch);
  if (batches.length !== rows.length) throw new Error("結果待ちのAIバッチに必須項目の不足があります。");
  return batches;
}

async function finishAiBatch(env: BatchEnv, id: number, status: "collected" | "failed", note: string | null): Promise<void> {
  try {
    await callRpc(env, "finish_review_ai_batch", { p_id: id, p_status: status, p_note: note });
  } catch (error) {
    // 閉じられなかったバッチは次の回でもう一度回収する。キューへの追加と採点の記録は重複しない。
    console.error("Failed to finish review AI batch", id, errorMessage(error));
  }
}

/** 送信したバッチを記録する。記録できなければ、回収されないバッチを取り消してから失敗を返す。 */
async function registerAiBatch(
  env: BatchEnv,
  providerBatchId: string,
  args: { kind: "generate" | "grade"; knowledgeIds: string[]; itemIds: number[]; payload: unknown },
): Promise<string | null> {
  try {
    await callRpc(env, "register_review_ai_batch", {
      p_kind: args.kind,
      p_provider_batch_id: providerBatchId,
      p_knowledge_ids: args.knowledgeIds,
      p_item_ids: args.itemIds,
      p_payload: args.payload,
    });
    return null;
  } catch (error) {
    await cancelMessageBatch(env, providerBatchId);
    return `送信したAIバッチを記録できませんでした（${errorMessage(error)}）。`;
  }
}

/**
 * バッチの結果を1件取り出す。まだ処理中ならnull。確認や取得の失敗は次の回にもう一度試し
 * （気づけるよう実行記録のメモに残す）、期限（25時間）を過ぎたものだけを失敗として返す。
 */
async function fetchAiBatchResult(
  env: BatchEnv,
  batch: PendingAiBatch,
  customId: string,
  label: string,
  tally: RunTally,
): Promise<AnthropicToolCallResult | null> {
  const expired = Date.now() - Date.parse(batch.created_at) > AI_BATCH_MAX_AGE_MS;
  const state = await retrieveMessageBatch(env, batch.provider_batch_id);
  if (!state.ok || !state.ended) {
    if (expired) {
      return state.ok ? { ok: false, status: 502, error: "AIのバッチが24時間以内に終わりませんでした。" } : state;
    }
    if (!state.ok) tally.notes.push(`結果待ちのAIバッチを確認できませんでした（${state.error}）。`);
    return null;
  }
  const read = await readMessageBatchResults(env, batch.provider_batch_id, { label, model: QUIZ_MODEL, maxTokens: QUIZ_MAX_TOKENS });
  if (!read.ok) {
    if (expired) return read;
    tally.notes.push(`AIバッチの結果を読み取れませんでした（${read.error}）。`);
    return null;
  }
  return read.results.get(customId)
    ?? { ok: false, status: 502, error: "AIのバッチ結果にこの依頼が含まれていませんでした。" };
}

/** 1回の実行の集計。回収・送信・その場の処理を合算して finishRun に渡す。 */
interface RunTally {
  processed: number;
  succeeded: number;
  failed: number;
  /** AIの呼び出しかDBの失敗。バッチ全体を failed にする。 */
  broken: boolean;
  /** 何かを回収・送信・記録した。何もしなければ見送り（skipped）にする。 */
  worked: boolean;
  notes: string[];
}

function newTally(): RunTally {
  return { processed: 0, succeeded: 0, failed: 0, broken: false, worked: false, notes: [] };
}

function tallyNote(tally: RunTally): string | null {
  return tally.notes.length > 0 ? tally.notes.join("") : null;
}

interface GenerationBatchPayload {
  candidates: GenerationCandidate[];
  notes: [string, RecentNote[]][];
  /** 送信時の問う対象と指示。問う対象を導入する前に送ったバッチには無い。 */
  targets?: [string, ReviewTargetInfo][];
}

function readGenerationPayload(value: unknown): GenerationBatchPayload | null {
  if (!isRecord(value) || !Array.isArray(value.candidates) || !Array.isArray(value.notes)) return null;
  if (!value.candidates.every(isGenerationCandidate)) return null;
  const notesValid = value.notes.every((entry) => Array.isArray(entry) && entry.length === 2
    && typeof entry[0] === "string" && Array.isArray(entry[1]));
  if (!notesValid) return null;
  const targets = value.targets === undefined ? [] : value.targets;
  if (!Array.isArray(targets)) return null;
  // 記録した形をそのまま信じず、DBの行と同じ検証を通して読み直す。
  const targetRows = targets.flatMap((entry) => {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string" || !isRecord(entry[1])) return [];
    const info = entry[1];
    const pinned = isRecord(info.pinned) ? info.pinned : null;
    return [{
      knowledge_id: entry[0],
      target: pinned?.target,
      answer: pinned?.answer,
      answer_kind: pinned?.answerKind,
      target_source: pinned?.source,
      instruction: info.instruction,
    }];
  });
  return {
    candidates: value.candidates,
    notes: value.notes as [string, RecentNote[]][],
    targets: [...groupReviewTargets(targetRows)],
  };
}

/**
 * 生成に必要な表を候補から作る。送信した回と回収した回で同じものになるよう、候補の記録だけから決める。
 * 形式は、固定した問う対象の答えの種類に合わせる（対象がまだなければAIに選ばせる）。
 */
function generationInputs(
  candidates: GenerationCandidate[],
  notesById: Map<string, RecentNote[]>,
  targetsById: Map<string, ReviewTargetInfo> = new Map(),
) {
  return {
    allowedById: new Map(candidates.map((item) => [
      item.id,
      allowedFormats(item, AUTO_FORMAT, targetsById.get(item.id)?.pinned?.answerKind ?? null),
    ])),
    tagsById: new Map(candidates.map((item) => [item.id, item.tags])),
    notesById,
    targetsById,
  };
}

/**
 * 候補の問う対象と指示を読む。読めなければ（マイグレーション前など）対象なしで生成を続け、
 * 理由を実行記録に残す。対象がなければAIが本文の核心を選ぶので、出題そのものは止めない。
 */
async function readReviewTargets(
  env: BatchEnv,
  ids: string[],
  notes: string[],
): Promise<Map<string, ReviewTargetInfo>> {
  const read = await tryReadReviewTargets(env, ids);
  if (read.ok) return read.value;
  notes.push(`問う対象を読めなかったため、対象を固定せずに生成しました（${read.error}）。`);
  return new Map();
}

async function tryReadReviewTargets(
  env: BatchEnv,
  ids: string[],
): Promise<{ ok: true; value: Map<string, ReviewTargetInfo> } | { ok: false; error: string }> {
  try {
    const rows = await callRpc(env, "get_review_targets", { p_knowledge_ids: ids });
    if (!Array.isArray(rows)) throw new Error("問う対象の応答形式が正しくありません。");
    return { ok: true, value: groupReviewTargets(rows) };
  } catch (error) {
    console.error("Failed to read review targets", errorMessage(error));
    return { ok: false, error: errorMessage(error) };
  }
}

/** 送信時と今とで、問う対象と指示が同じか。 */
function sameTargetInfo(a: ReviewTargetInfo | undefined, b: ReviewTargetInfo | undefined): boolean {
  const key = (info: ReviewTargetInfo | undefined) => JSON.stringify(info
    ? [info.pinned?.target ?? null, info.pinned?.answer ?? null, info.pinned?.answerKind ?? null, info.instruction]
    : [null, null, null, null]);
  return key(a) === key(b);
}

/**
 * 出題の生成バッチ。キューが上限なら、どんな条件でもAIを呼ばない。
 * 条件を満たさなかった問題はその場で1回だけ作り直し、それでも満たさないカードは
 * hold_review_generation_failures で時間を置くまで生成の対象から外す。
 */
export async function runGenerationBatch(
  env: BatchEnv,
  trigger: BatchTrigger,
  relearningOnly = false,
  reservedRunId?: number,
): Promise<BatchSummary> {
  const base = { kind: "generate" as const, processed: 0, succeeded: 0, failed: 0 };
  const runId = reservedRunId ?? await beginRun(env, "generate", trigger);
  if (runId === null) return { ...base, status: "busy", note: "生成バッチが実行中のため見送りました。" };

  const tally = newTally();
  const finish = async (note?: string): Promise<BatchSummary> => {
    if (note) tally.notes.push(note);
    const result = await finishRun(env, runId, {
      ...base,
      status: tally.broken ? "failed" : tally.worked ? "succeeded" : "skipped",
      processed: tally.processed,
      succeeded: tally.succeeded,
      failed: tally.failed,
      note: tallyNote(tally),
    });
    await callRpc(env, "finish_review_generation_jobs", { p_run_id: runId, p_succeeded: !tally.broken });
    return result;
  };

  try {
    await callRpc(env, "attach_review_generation_jobs", { p_run_id: runId });
    const useBatchApi = trigger === "schedule";
    // 終わったバッチはどの実行でも回収する（トークンは支払い済みで、状態の確認だけで済む）。
    // 結果待ちのまま残ったカードは、回収されればキューに入るので、その分だけ新しく依頼する数を減らす。
    let inFlight = 0;
    for (const batch of await listPendingAiBatches(env, "generate")) {
      if (!await collectGenerationBatch(env, batch, tally, useBatchApi)) inFlight += batch.knowledge_ids.length;
    }

    const status = firstRow(await callRpc(env, "get_review_queue_status", {}));
    const readyTotal = Number(status?.ready_total);
    const queueLimit = Number(status?.queue_limit);
    if (!status || !Number.isFinite(readyTotal) || !Number.isFinite(queueLimit)) {
      throw new Error("キューの件数を確認できませんでした。");
    }
    // 再学習分だけの生成（after_grade）は結果待ちに入らないカードなので、結果待ちの件数で止めない。
    const room = queueLimit - readyTotal - (relearningOnly ? 0 : inFlight);
    if (status.queue_full === true || room <= 0) {
      return finish(inFlight > 0 && status.queue_full !== true && readyTotal < queueLimit
        ? `出題待ちの問題と結果待ちの生成（${inFlight}件）で上限（${queueLimit}件）に達するため、生成しませんでした。`
        : `出題待ちの問題が上限（${queueLimit}件）に達しているため、生成しませんでした。`);
    }

    const picked = await callRpc(env, "pick_review_generation_candidates_ahead", {
      p_limit: room,
      p_relearning_only: relearningOnly,
      p_lookahead_minutes: useBatchApi ? SCHEDULED_LOOKAHEAD_MINUTES : DEFAULT_LOOKAHEAD_MINUTES,
    });
    if (!Array.isArray(picked)) throw new Error("生成対象の応答形式が正しくありません。");
    const candidates = picked.filter(isGenerationCandidate);
    if (candidates.length !== picked.length) throw new Error("生成対象に必須項目の不足があります。");
    if (candidates.length === 0) {
      const held = Number(status.generation_held);
      return finish(Number.isSafeInteger(held) && held > 0
        ? `新しく生成する問題はありませんでした（問題を作れず保留中のカードが${held}件あります）。`
        : "新しく生成する問題はありませんでした。");
    }

    const ids = candidates.map((item) => item.id);
    const notes = await callRpc(env, "get_recent_quiz_notes", { p_knowledge_ids: ids, p_per_item: NOTES_PER_ITEM });
    if (!Array.isArray(notes)) throw new Error("過去の復習記録の応答形式が正しくありません。");
    const targets = await readReviewTargets(env, ids, tally.notes);
    const inputs = generationInputs(candidates, groupRecentNotes(notes), targets);

    // 再学習中のカードは次の段階まで短い（最短10分）ので、定期実行でもバッチに回さずその場で作る。
    const batched = useBatchApi ? candidates.filter((item) => item.pool !== "R") : [];
    const immediate = useBatchApi ? candidates.filter((item) => item.pool === "R") : candidates;
    if (batched.length > 0) await submitGenerationBatch(env, batched, inputs, tally);
    if (immediate.length > 0) {
      const generated = await generateQuestions(
        env, immediate, inputs.allowedById, inputs.tagsById, inputs.notesById, undefined, undefined, inputs.targetsById,
      );
      if (generated.ok) {
        await storeGeneratedQuestions(env, immediate, inputs, generated, tally);
      } else {
        tally.broken = true;
        tally.processed += immediate.length;
        tally.failed += immediate.length;
        tally.notes.push(`${generated.failure.stage}: ${generated.failure.reason}`);
      }
    }
    return finish();
  } catch (error) {
    return finishRun(env, runId, {
      ...base,
      status: "failed",
      processed: tally.processed,
      succeeded: tally.succeeded,
      failed: tally.failed,
      note: [...tally.notes, errorMessage(error)].join(""),
    });
  }
}

/** 作り直した1問。出題（serve）と同じ形で、正解は含めない。 */
export interface RegeneratedQuestion {
  id: number;
  knowledge_id: string;
  format: QuizFormat;
  question: string;
  choices: string[] | null;
  category: string;
}

export type RegenerationResult =
  | { status: "added"; question: RegeneratedQuestion | null }
  | { status: "skipped" | "failed"; note: string };

/**
 * 問いを直した直後に、そのカードの問題だけをその場で作り直す。期限・新規の枠・保留は見ない
 * （出題はserveが期限どおりに行う）。条件を満たさなければ通常の生成と同じく1回作り直し、
 * それでもだめなら保留にする。進行中の問題があるか結果待ちのバッチに入っていれば作らない。
 */
export async function regenerateKnowledgeQuestion(env: BatchEnv, knowledgeId: string): Promise<RegenerationResult> {
  const picked = await callRpc(env, "pick_review_generation_item", { p_knowledge_id: knowledgeId });
  if (!Array.isArray(picked)) throw new Error("作り直す対象の応答形式が正しくありません。");
  const candidates = picked.filter(isGenerationCandidate);
  if (candidates.length === 0) {
    return { status: "skipped", note: "このカードの問題は別の生成で作られているところです。" };
  }
  const status = firstRow(await callRpc(env, "get_review_queue_status", {}));
  if (status?.queue_full === true) {
    return { status: "skipped", note: "出題待ちの問題が上限に達しているため、今は作り直しませんでした。" };
  }
  const notes = await callRpc(env, "get_recent_quiz_notes", { p_knowledge_ids: [knowledgeId], p_per_item: NOTES_PER_ITEM });
  if (!Array.isArray(notes)) throw new Error("過去の復習記録の応答形式が正しくありません。");
  const tally = newTally();
  const targets = await readReviewTargets(env, [knowledgeId], tally.notes);
  const inputs = generationInputs(candidates, groupRecentNotes(notes), targets);
  const generated = await generateQuestions(
    env, candidates, inputs.allowedById, inputs.tagsById, inputs.notesById, undefined, undefined, inputs.targetsById,
  );
  if (!generated.ok) return { status: "failed", note: `${generated.failure.stage}: ${generated.failure.reason}` };
  await storeGeneratedQuestions(env, candidates, inputs, generated, tally);
  if (tally.succeeded === 0) {
    return { status: "failed", note: tally.notes.join("") || "問題を作り直せませんでした。" };
  }
  return { status: "added", question: await readReadyQuestion(env, knowledgeId) };
}

/** そのカードの出題待ちの問題を、serveと同じ形で読む。読めなければnull（次の復習で出る）。 */
async function readReadyQuestion(env: BatchEnv, knowledgeId: string): Promise<RegeneratedQuestion | null> {
  const result = await requestSupabaseRows(env, {
    table: "review_queue",
    params: new URLSearchParams({
      select: "id,knowledge_id,format,question,choices,knowledge(category)",
      knowledge_id: `eq.${knowledgeId}`,
      status: "eq.ready",
      limit: "1",
    }),
  });
  if (!result.ok) return null;
  const row = result.rows[0];
  if (!isRecord(row) || typeof row.id !== "number" || typeof row.knowledge_id !== "string"
    || typeof row.question !== "string" || typeof row.format !== "string"
    || !(QUIZ_FORMATS as readonly string[]).includes(row.format)) return null;
  const knowledge = isRecord(row.knowledge) ? row.knowledge : null;
  return {
    id: row.id,
    knowledge_id: row.knowledge_id,
    format: row.format as QuizFormat,
    question: row.question,
    choices: Array.isArray(row.choices) ? row.choices.filter((choice): choice is string => typeof choice === "string") : null,
    category: typeof knowledge?.category === "string" ? knowledge.category : "",
  };
}

/** 生成をバッチで依頼し、回収に要る候補と過去のメモを記録する。 */
async function submitGenerationBatch(
  env: BatchEnv,
  candidates: GenerationCandidate[],
  inputs: ReturnType<typeof generationInputs>,
  tally: RunTally,
): Promise<void> {
  const created = await createMessageBatch(env, [{
    customId: GENERATION_CUSTOM_ID,
    options: buildGenerationRequest(
      candidates, inputs.allowedById, inputs.tagsById, inputs.notesById, undefined, inputs.targetsById,
    ),
  }]);
  if (!created.ok) {
    tally.broken = true;
    tally.notes.push(`AIへの接続: ${created.error}`);
    return;
  }
  const failure = await registerAiBatch(env, created.id, {
    kind: "generate",
    knowledgeIds: candidates.map((item) => item.id),
    itemIds: [],
    payload: {
      candidates,
      notes: [...inputs.notesById],
      targets: [...inputs.targetsById],
    } satisfies GenerationBatchPayload,
  });
  if (failure) {
    tally.broken = true;
    tally.notes.push(failure);
    return;
  }
  tally.worked = true;
  tally.notes.push(`${candidates.length}件の問題の生成をバッチで依頼しました（次回以降の実行で取り込みます）。`);
}

/**
 * 終わった生成バッチを回収してキューへ入れる。まだ処理中ならfalse（候補は結果待ちのまま）。
 * 回収したバッチの失敗で実行全体を failed にするのは定期実行だけ。手動・after_grade の実行は
 * 自分の生成の結果で判断する（前の定期実行の失敗は、メモに残すだけにする）。
 */
async function collectGenerationBatch(
  env: BatchEnv,
  batch: PendingAiBatch,
  tally: RunTally,
  scheduled: boolean,
): Promise<boolean> {
  const result = await fetchAiBatchResult(env, batch, GENERATION_CUSTOM_ID, "submit_questions", tally);
  if (!result) return false;
  const payload = readGenerationPayload(batch.payload);
  if (!payload) {
    if (scheduled) tally.broken = true;
    tally.notes.push("記録した生成バッチの対象を読み取れませんでした。");
    await finishAiBatch(env, batch.id, "failed", "記録した対象を読み取れませんでした。");
    return true;
  }
  const { candidates } = payload;
  const inputs = generationInputs(candidates, new Map(payload.notes), new Map(payload.targets ?? []));
  const generated = await generateQuestions(
    env, candidates, inputs.allowedById, inputs.tagsById, inputs.notesById, undefined, result, inputs.targetsById,
  );
  if (!generated.ok) {
    // 回収した回の続きで、同じカードを新しいバッチとして依頼し直す。
    const reason = `${generated.failure.stage}: ${generated.failure.reason}`;
    if (scheduled) tally.broken = true;
    tally.processed += candidates.length;
    tally.failed += candidates.length;
    tally.notes.push(reason);
    await finishAiBatch(env, batch.id, "failed", reason);
    return true;
  }
  // 送信から回収までにカードが編集・アーカイブされていれば、enqueue_review_questions が版の照合で入れない。
  // 送信後に問う対象や指示を直したカードは、古い設定で作った問題を入れず、次の生成で作り直す。
  let accepted = candidates;
  const current = await tryReadReviewTargets(env, candidates.map((item) => item.id));
  if (current.ok) {
    accepted = candidates.filter((item) => sameTargetInfo(inputs.targetsById.get(item.id), current.value.get(item.id)));
    const changed = candidates.length - accepted.length;
    if (changed > 0) tally.notes.push(`${changed}件は送信後に出題設定が変わったため、取り込まずに作り直します。`);
  }
  if (accepted.length > 0) await storeGeneratedQuestions(env, accepted, inputs, generated, tally);
  await finishAiBatch(env, batch.id, "collected", null);
  return true;
}

/**
 * 生成結果をキューへ入れる。条件を満たさなかった項目はその場で1回だけ作り直し、
 * それでも満たさないカードは時間を置くまで生成の対象から外す。
 */
async function storeGeneratedQuestions(
  env: BatchEnv,
  candidates: GenerationCandidate[],
  inputs: ReturnType<typeof generationInputs>,
  generated: Extract<Awaited<ReturnType<typeof generateQuestions>>, { ok: true }>,
  tally: RunTally,
): Promise<void> {
  const { allowedById, tagsById, notesById, targetsById } = inputs;
  const first = collectQuestions(candidates, generated, targetsById);
  const items = first.items;
  const proposals = first.targets;
  let rejected = first.rejected;
  let regenerated = 0;
  let retryFailure: string | null = null;
  // 条件を満たさなかった項目だけ、前回の問題文と理由を添えてその場で1回だけ作り直す。
  if (rejected.size > 0) {
    const retryItems = candidates.filter((item) => rejected.has(item.id));
    const previousById = new Map([...rejected].map(([id, value]) => [id, { question: value.question, problem: value.reason }]));
    const retried = await generateQuestions(
      env, retryItems, allowedById, tagsById, notesById, previousById, undefined, targetsById,
    );
    if (retried.ok) {
      const second = collectQuestions(retryItems, retried, targetsById);
      items.push(...second.items);
      proposals.push(...second.targets);
      regenerated = second.items.length;
      rejected = second.rejected;
    } else {
      retryFailure = `${retried.failure.stage}: ${retried.failure.reason}`;
    }
  }

  const added = items.length > 0
    ? Number(await callRpc(env, "enqueue_review_questions", { p_items: items }))
    : 0;
  // 採用した問題が問うた対象を、次回から問う対象として固定する。保存に失敗しても問題は使える。
  let targetFailure: string | null = null;
  if (proposals.length > 0) {
    try {
      await callRpc(env, "save_review_targets", { p_items: proposals });
    } catch (error) {
      targetFailure = errorMessage(error);
      console.error("Failed to save review targets", targetFailure);
    }
  }
  // 作り直しても条件を満たさなかったカードは、時間を置くまで生成の対象から外す。
  let holdFailure: string | null = null;
  if (rejected.size > 0) {
    try {
      await callRpc(env, "hold_review_generation_failures", {
        p_items: candidates.flatMap((item) => {
          const failure = rejected.get(item.id);
          return failure
            ? [{ knowledge_id: item.id, content_version: item.content_version, reason: failure.reason, question: failure.question }]
            : [];
        }),
      });
    } catch (error) {
      holdFailure = errorMessage(error);
      console.error("Failed to hold review generation failures", holdFailure);
    }
  }

  const failed = rejected.size;
  const firstIssue = rejected.values().next().value?.reason;
  const messages = [
    regenerated > 0 ? `${regenerated}件は作り直して採用しました。` : null,
    retryFailure ? `作り直しのAI呼び出しに失敗しました（${retryFailure}）。` : null,
    targetFailure ? `問う対象を保存できませんでした（${targetFailure}）。次の生成で改めて決めます。` : null,
    failed > 0
      ? holdFailure
        ? `${failed}件は作り直しても条件を満たさず、保留の記録にも失敗したため、次のバッチでまた作り直します（例: ${firstIssue}）。`
        : `${failed}件は作り直しても条件を満たさなかったため、時間を置いて再挑戦します（例: ${firstIssue}）。`
      : null,
  ].filter((note): note is string => note !== null);
  // AIは応答したので、一部（全部でも）のカードが条件を満たさなかっただけならバッチは成功扱いにする。
  tally.worked = true;
  tally.processed += candidates.length;
  tally.succeeded += Number.isFinite(added) ? added : 0;
  tally.failed += failed;
  tally.notes.push(...messages);
}

interface QueueItem {
  knowledge_id: string;
  content_version: number;
  format: QuizFormat;
  question: string;
  choices: string[] | null;
  correct_choice: string | null;
  prepared_explanation: string | null;
  expected_answer: string | null;
}

/** save_review_targets へ渡す1件。target は固定する対象がまだない項目だけに付ける。 */
interface TargetProposal {
  knowledge_id: string;
  content_version: number;
  target: string | null;
  answer: string | null;
  answer_kind: string | null;
  compound: boolean | null;
  /** その対象を問うた問題文。キューに実際に入った問題と一致するときだけ対象を固定する。 */
  question: string;
}

/**
 * 生成結果を、キューに入れる問題と、条件を満たさなかった項目（理由とAIの問題文）に分ける。
 * 採用した問題についてAIが返した問う対象（固定済みの項目は複数の事実を含むかの判定だけ）も集める。
 */
function collectQuestions(
  candidates: GenerationCandidate[],
  generated: Extract<Awaited<ReturnType<typeof generateQuestions>>, { ok: true }>,
  targetsById: Map<string, ReviewTargetInfo>,
): {
  items: QueueItem[];
  rejected: Map<string, { reason: string; question: string | null }>;
  targets: TargetProposal[];
} {
  const items: QueueItem[] = [];
  const targets: TargetProposal[] = [];
  const rejected = new Map<string, { reason: string; question: string | null }>();
  for (const item of candidates) {
    const question = generated.byId.get(item.id);
    const pinned = targetsById.get(item.id)?.pinned ?? null;
    const proposed = question?.proposedTarget ?? null;
    const targetAnswer = pinned?.answer ?? proposed?.answer ?? null;
    const issue = generationIssue(item, question, generated.issueById.get(item.id), targetAnswer);
    if (issue || !question) {
      rejected.set(item.id, {
        reason: issue ?? "問題を確認できませんでした。",
        question: question?.question ?? generated.questionTextById.get(item.id) ?? null,
      });
      continue;
    }
    items.push({
      knowledge_id: item.id,
      content_version: item.content_version,
      format: question.format,
      question: question.question,
      // 正解の位置が偏らないよう、保存する時点で並べ替える。
      choices: question.choices ? shuffle(question.choices) : null,
      correct_choice: question.correctChoice,
      prepared_explanation: question.explanation,
      expected_answer: question.expectedAnswer,
    });
    if (proposed && (proposed.compound !== null || (!pinned && proposed.target))) {
      targets.push({
        knowledge_id: item.id,
        content_version: item.content_version,
        target: pinned ? null : proposed.target,
        answer: pinned ? null : proposed.answer,
        answer_kind: pinned ? null : proposed.answerKind,
        compound: proposed.compound,
        question: question.question,
      });
    }
  }
  return { items, rejected, targets };
}

/**
 * 採点バッチ。四択と無回答はAIを呼ばずに確定し、それ以外をまとめてAIで採点する。
 * 定期実行ではAIの採点をバッチで依頼し、次以降の回で回収して記録する（依頼中の回答は採点中のまま残る）。
 * 失敗した回答は次のバッチへ戻し、規定回数を超えたら採点エラーにする。
 * 再学習に入った回答があれば、その分の問題だけを続けて生成する。
 */
export async function runGradingBatch(
  env: BatchEnv, trigger: BatchTrigger, defer?: (work: Promise<unknown>) => void,
): Promise<BatchSummary> {
  const base = { kind: "grade" as const, processed: 0, succeeded: 0, failed: 0 };
  const runId = await beginRun(env, "grade", trigger);
  if (runId === null) return { ...base, status: "busy", note: "採点バッチが実行中のため見送りました。" };

  let summary: BatchSummary;
  const tally = newTally();
  let relearningRecorded = false;
  let submitted = 0;
  let firstError: string | null = null;
  const add = (outcome: GradingOutcome, processed: number) => {
    if (processed > 0) tally.worked = true;
    tally.processed += processed;
    tally.succeeded += outcome.succeeded;
    tally.failed += outcome.errors.size;
    firstError ??= outcome.errors.values().next().value ?? null;
    if (outcome.relearning) relearningRecorded = true;
    submitted += outcome.submitted;
  };
  try {
    const useBatchApi = trigger === "schedule";
    // 終わったバッチはどの実行でも回収する（手動実行で押しても結果が記録されるように）。
    for (const batch of await listPendingAiBatches(env, "grade")) {
      const collected = await collectGradingBatch(env, batch, tally);
      if (collected) add(collected, collected.processed);
    }

    const claimed = await callRpc(env, "claim_review_answers", { p_limit: GRADING_BATCH_SIZE });
    if (!Array.isArray(claimed)) throw new Error("採点待ちの応答形式が正しくありません。");
    const answers = claimed.filter(isClaimedAnswer);
    if (answers.length !== claimed.length) throw new Error("採点待ちの回答に必須項目の不足があります。");
    if (answers.length > 0) add(await gradeClaimedAnswers(env, answers, useBatchApi), answers.length);
    if (!tally.worked) {
      tally.notes.unshift("採点待ちの回答はありませんでした。");
      summary = await finishRun(env, runId, { ...base, status: "skipped", note: tallyNote(tally) });
      return continueGeneration(env, summary, defer);
    }

    if (tally.failed > 0) {
      tally.notes.push(`${tally.failed}件は採点できなかったため、次のバッチで再試行します（例: ${firstError}）。`);
    }
    if (submitted > 0) tally.notes.push(`${submitted}件の採点をバッチで依頼しました（次回以降の実行で記録します）。`);
    summary = await finishRun(env, runId, {
      ...base,
      // 記録も依頼もできず失敗だけが残ったときに失敗とする。
      status: tally.failed > 0 && tally.succeeded === 0 && submitted === 0 ? "failed" : "succeeded",
      processed: tally.processed,
      succeeded: tally.succeeded,
      failed: tally.failed,
      note: tallyNote(tally),
    });
  } catch (error) {
    // 途中で失敗しても、それまでに記録した再学習分の生成は続ける。
    summary = await finishRun(env, runId, {
      ...base,
      status: "failed",
      processed: tally.processed,
      succeeded: tally.succeeded,
      failed: tally.failed,
      note: [...tally.notes, errorMessage(error)].join(""),
    });
  }

  // Jobs were committed with grades. Checking pending jobs also retries a previous
  // interrupted continuation without saving grades or asking AI to grade again.
  return continueGeneration(env, summary, defer, relearningRecorded);
}

async function continueGeneration(
  env: BatchEnv, summary: BatchSummary, defer?: (work: Promise<unknown>) => void, recorded?: boolean,
): Promise<BatchSummary> {
  let runId: unknown;
  try { runId = await callRpc(env, "claim_relearning_generation", {}); }
  catch (error) {
    console.error("Relearning continuation is pending", errorMessage(error));
    summary.note = `${summary.note ?? ""}再学習問題の生成は次の実行で再試行します。`;
    return summary;
  }
  if (typeof runId !== "number") {
    if (recorded) summary.followUp = { kind: "generate", status: "busy", processed: 0, succeeded: 0, failed: 0,
      note: "生成バッチが実行中のため、記録した再学習分は次の生成で処理します。" };
    return summary;
  }
  const work = runGenerationBatch(env, "after_grade", true, runId).catch((error) => {
    console.error("Relearning generation after grading failed", errorMessage(error));
    // A failed/abandoned run and pending jobs remain visible/retriable on cron.
    return { kind: "generate" as const, status: "failed" as const, processed: 0, succeeded: 0, failed: 0, note: errorMessage(error) };
  });
  if (defer) defer(work);
  else summary.followUp = await work;
  return summary;
}

interface GradingOutcome {
  succeeded: number;
  errors: Map<number, string>;
  relearning: boolean;
  /** バッチで依頼して、この回では記録しなかった件数。 */
  submitted: number;
}

function toGradingAnswer({ item, fact }: { item: ClaimedAnswer; fact: KnowledgeFact }): GradingAnswer {
  return {
    key: String(item.id),
    fact,
    format: item.format,
    question: item.question,
    choices: item.choices,
    choiceIsCorrect: item.format === "四択" ? item.answer_text === item.correct_choice : null,
    answer: item.answer_text,
  };
}

/** 取り出した回答を採点する。AIが要る回答は、useBatchApi ならバッチで依頼して採点中のまま残す。 */
async function gradeClaimedAnswers(env: BatchEnv, answers: ClaimedAnswer[], useBatchApi: boolean): Promise<GradingOutcome> {
  const knowledge = await requestSupabaseRows(env, {
    table: "knowledge",
    params: new URLSearchParams({
      id: inFilter([...new Set(answers.map((answer) => answer.knowledge_id))]),
      select: "id,title,explanation,category,tags,archived",
    }),
  });
  if (!knowledge.ok) throw new Error("採点対象のナレッジを取得できませんでした。");
  const factById = new Map(knowledge.rows.filter(isKnowledgeFact).map((fact) => [fact.id, fact]));

  const gradeByItem = new Map<number, Grade>();
  const errorByItem = new Map<number, string>();
  const aiAnswers: { item: ClaimedAnswer; fact: KnowledgeFact }[] = [];
  for (const item of answers) {
    const fact = factById.get(item.knowledge_id);
    if (!fact || fact.archived) {
      // 記録関数がアーカイブを確認して破棄する。AIは呼ばない。
      gradeByItem.set(item.id, { quality: 0, verdict: "不正解", correctAnswer: "", explanation: "", note: "" });
      continue;
    }
    const instant = instantGrade({
      fact,
      format: item.format,
      answer: item.answer_text,
      correctChoice: item.correct_choice,
      preparedExplanation: item.prepared_explanation,
    });
    if (instant) gradeByItem.set(item.id, instant);
    else aiAnswers.push({ item, fact });
  }

  let submitted = 0;
  if (aiAnswers.length > 0 && useBatchApi) {
    const failure = await submitGradingBatch(env, aiAnswers);
    if (failure) for (const { item } of aiAnswers) errorByItem.set(item.id, failure);
    else submitted = aiAnswers.length;
  } else if (aiAnswers.length > 0) {
    const graded = await gradeAnswers(env, aiAnswers.map(toGradingAnswer));
    for (const { item } of aiAnswers) {
      const grade = graded.grades.get(String(item.id));
      if (grade) gradeByItem.set(item.id, grade);
      else errorByItem.set(item.id, graded.errors.get(String(item.id)) ?? "採点結果を得られませんでした。");
    }
  }

  const recorded = await recordGrades(env, answers.map((item) => item.id), gradeByItem, errorByItem);
  return { ...recorded, errors: errorByItem, submitted };
}

/** 採点結果を記録し、採点できなかった回答を次のバッチへ戻す。 */
async function recordGrades(
  env: BatchEnv,
  itemIds: number[],
  gradeByItem: Map<number, Grade>,
  errorByItem: Map<number, string>,
): Promise<{ succeeded: number; relearning: boolean }> {
  let succeeded = 0;
  let relearning = false;
  const grades = itemIds.flatMap((itemId) => {
    const grade = gradeByItem.get(itemId);
    return grade ? [{ item_id: itemId, quality: grade.quality, verdict: grade.verdict, note: grade.note,
      correct_answer: grade.correctAnswer, explanation: grade.explanation }] : [];
  });
  if (!grades.length && !errorByItem.size) return { succeeded, relearning };
  try {
    const rows = await callRpc(env, "record_review_grades_batch", {
      p_grades: grades,
      p_errors: [...errorByItem].map(([item_id, error]) => ({ item_id, error })),
    });
    if (!Array.isArray(rows) || rows.some((row) => !isRecord(row) || typeof row.item_id !== "number"
      || typeof row.recorded !== "boolean" || typeof row.relearning !== "boolean" || typeof row.status !== "string"
      || (row.error !== null && typeof row.error !== "string"))) throw new Error("採点の保存結果を確認できませんでした。");
    const covered = new Set(rows.map((row) => row.item_id));
    if (grades.some((grade) => !covered.has(grade.item_id))) throw new Error("採点の保存結果に不足があります。");
    for (const row of rows) {
      if (row.error) errorByItem.set(row.item_id, row.error);
      if (row.status === "graded" && row.recorded === true) {
        succeeded++;
        relearning ||= row.relearning;
      }
    }
  } catch (error) {
    for (const grade of grades) errorByItem.set(grade.item_id, errorMessage(error));
    try {
      // Unknown HTTP outcome: releasing an already graded row is a no-op. Never
      // re-run AI here, and return only still-unrecorded answers to the next run.
      await callRpc(env, "record_review_grades_batch", { p_grades: [],
        p_errors: [...errorByItem].map(([item_id, error]) => ({ item_id, error })) });
    } catch (releaseError) {
      console.error("Failed to release review answers", errorMessage(releaseError));
    }
  }
  return { succeeded, relearning };
}

interface GradingBatchPayload {
  answers: { item: ClaimedAnswer; fact: KnowledgeFact }[];
}

function readGradingPayload(value: unknown): GradingBatchPayload | null {
  if (!isRecord(value) || !Array.isArray(value.answers)) return null;
  const valid = value.answers.every((entry) => isRecord(entry) && isClaimedAnswer(entry.item) && isKnowledgeFact(entry.fact));
  return valid ? { answers: value.answers as GradingBatchPayload["answers"] } : null;
}

/** AIの採点をバッチで依頼する。失敗したら理由を返し、呼び出し側が回答を次のバッチへ戻す。 */
async function submitGradingBatch(
  env: BatchEnv,
  aiAnswers: { item: ClaimedAnswer; fact: KnowledgeFact }[],
): Promise<string | null> {
  const request = firstPassGradingRequest(aiAnswers.map(toGradingAnswer));
  if (!request) return "AIへ送る採点がありませんでした。";
  const created = await createMessageBatch(env, [{ customId: GRADING_CUSTOM_ID, options: request }]);
  if (!created.ok) return created.action ? `${created.error}${created.action}` : created.error;
  return registerAiBatch(env, created.id, {
    kind: "grade",
    knowledgeIds: [],
    itemIds: aiAnswers.map(({ item }) => item.id),
    payload: { answers: aiAnswers } satisfies GradingBatchPayload,
  });
}

/**
 * 終わった採点バッチを回収して記録する。まだ処理中ならnull。バッチの応答が欠けた・崩れた回答は、
 * 通常の採点と同じくその場でまとめて、最後は1問ずつ依頼し直す（通常料金）。
 * その前に、まだ採点中の回答だけに絞る（期限切れの後に別の実行が採点し直した回答などに、二重に払わない）。
 */
async function collectGradingBatch(
  env: BatchEnv,
  batch: PendingAiBatch,
  tally: RunTally,
): Promise<(GradingOutcome & { processed: number }) | null> {
  const result = await fetchAiBatchResult(env, batch, GRADING_CUSTOM_ID, "submit_grades", tally);
  if (!result) return null;
  const payload = readGradingPayload(batch.payload);
  if (!payload) {
    const reason = "記録した採点バッチの回答を読み取れませんでした。";
    const errors = new Map(batch.item_ids.map((id) => [id, reason]));
    await recordGrades(env, [], new Map(), errors);
    await finishAiBatch(env, batch.id, "failed", reason);
    return { succeeded: 0, errors, relearning: false, submitted: 0, processed: batch.item_ids.length };
  }
  const current = await requestSupabaseRows(env, {
    table: "review_queue",
    params: new URLSearchParams({
      id: inFilter(payload.answers.map(({ item }) => String(item.id))),
      select: "id,status",
    }),
  });
  if (!current.ok) throw new Error("採点バッチの回答の状態を確認できませんでした。");
  const grading = new Set(current.rows.flatMap((row) => (isRecord(row) && row.status === "grading" && typeof row.id === "number"
    ? [row.id]
    : [])));
  const answers = payload.answers.filter(({ item }) => grading.has(item.id));
  if (answers.length === 0) {
    await finishAiBatch(env, batch.id, result.ok ? "collected" : "failed", "採点中の回答が残っていませんでした。");
    return { succeeded: 0, errors: new Map(), relearning: false, submitted: 0, processed: 0 };
  }

  const graded = await gradeAnswers(env, answers.map(toGradingAnswer), result);
  const gradeByItem = new Map<number, Grade>();
  const errorByItem = new Map<number, string>();
  for (const { item } of answers) {
    const grade = graded.grades.get(String(item.id));
    if (grade) gradeByItem.set(item.id, grade);
    else errorByItem.set(item.id, graded.errors.get(String(item.id)) ?? "採点結果を得られませんでした。");
  }
  const recorded = await recordGrades(env, answers.map(({ item }) => item.id), gradeByItem, errorByItem);
  await finishAiBatch(env, batch.id, result.ok ? "collected" : "failed", result.ok ? null : result.error);
  return { ...recorded, errors: errorByItem, submitted: 0, processed: answers.length };
}
