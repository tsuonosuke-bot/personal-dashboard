/** Generated-question contracts, format selection, normalization and answer-leak validation. */
import { type QuizFormat, MAX_CHOICE_CHARS, type QuizFormatRequest, AUTO_FORMAT } from "./quizValidation.ts";

/**
 * 復習問題の生成。30分ごとの生成バッチ（api/review-batch/generate）が使うプロンプト・形式決定・検証。
 */

/** 四択の講評としてDBへ保存する上限。 */
export const MAX_PREPARED_EXPLANATION_CHARS = 2_000;

/** この長さまでの想定解だけを、問題文への漏れとして照合する。 */
const MAX_LEAK_CHECK_ANSWER_CHARS = 60;

export interface GenerationFailure {
  stage: string;
  reason: string;
  action: string;
  reference?: string;
  status: number;
}

export interface RecentNote {
  asked_on: string;
  verdict: string;
  note: string;
}

/** get_recent_quiz_notes の行を、項目ごとに直近 NOTES_PER_ITEM 件までのつまずきメモへまとめる。 */
export function groupRecentNotes(rows: unknown[]): Map<string, RecentNote[]> {
  const notesById = new Map<string, RecentNote[]>();
  for (const row of rows) {
    const { knowledge_id, note, verdict, asked_on } = (row ?? {}) as Record<string, unknown>;
    if (typeof knowledge_id !== "string" || typeof note !== "string" || !note.trim()) continue;
    const history = notesById.get(knowledge_id) ?? [];
    if (history.length >= NOTES_PER_ITEM) continue;
    history.push({
      asked_on: typeof asked_on === "string" ? asked_on : "",
      verdict: typeof verdict === "string" ? verdict : "",
      note: note.trim(),
    });
    notesById.set(knowledge_id, history);
  }
  return notesById;
}

/** 1件あたり直近何回分のつまずきメモを出題の参考に渡すか。 */
export const NOTES_PER_ITEM = 2;

/** 問う対象の答えの種類。short は一言で答えられるもの、explain は理由・使い分けなど説明が要るもの。 */
export type AnswerKind = "short" | "explain";

/** ナレッジごとに固定した、問う対象とその答え（review_targets）。 */
export interface ReviewTarget {
  target: string;
  answer: string;
  answerKind: AnswerKind;
  source: "ai" | "user";
}

/** 生成に渡す、ナレッジごとの出題設定。pinned が null なら、AIが問う対象を決めて返す。 */
export interface ReviewTargetInfo {
  pinned: ReviewTarget | null;
  /** 学習者本人が残した出題の指示。 */
  instruction: string | null;
}

/** 問う対象・答え・指示の上限（文字数）。DBのCHECK制約と同じ値にする。 */
export const TARGET_LIMITS = { target: 300, answer: 500, instruction: 1000 } as const;

function isAnswerKind(value: unknown): value is AnswerKind {
  return value === "short" || value === "explain";
}

/** get_review_targets の行を、ナレッジごとの出題設定にまとめる。形の合わない行は使わない。 */
export function groupReviewTargets(rows: unknown[]): Map<string, ReviewTargetInfo> {
  const byId = new Map<string, ReviewTargetInfo>();
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const { knowledge_id, target, answer, answer_kind, target_source, instruction } = row as Record<string, unknown>;
    if (typeof knowledge_id !== "string") continue;
    const source = target_source === "ai" || target_source === "user" ? target_source : null;
    const pinned: ReviewTarget | null = typeof target === "string" && target.trim()
      && typeof answer === "string" && answer.trim() && isAnswerKind(answer_kind) && source
      ? { target: target.trim(), answer: answer.trim(), answerKind: answer_kind, source }
      : null;
    const note = typeof instruction === "string" && instruction.trim() ? instruction.trim() : null;
    if (pinned || note) byId.set(knowledge_id, { pinned, instruction: note });
  }
  return byId;
}

/** AIが pinned のない項目に提案した、問う対象。compound は独立した事実が複数あるかの判定。 */
export interface ProposedTarget {
  target: string | null;
  answer: string | null;
  answerKind: AnswerKind | null;
  compound: boolean | null;
}

/** ツール出力の target・target_answer・answer_kind・compound を検証する。形が合わない値は捨てる。 */
export function readProposedTarget(entry: Record<string, unknown>): ProposedTarget | null {
  const target = typeof entry.target === "string" ? entry.target.trim() : "";
  const answer = typeof entry.target_answer === "string" ? entry.target_answer.trim() : "";
  const kind = isAnswerKind(entry.answer_kind) ? entry.answer_kind : null;
  const complete = target && answer && kind
    && target.length <= TARGET_LIMITS.target && answer.length <= TARGET_LIMITS.answer;
  const compound = typeof entry.compound === "boolean" ? entry.compound : null;
  if (!complete && compound === null) return null;
  return {
    target: complete ? target : null,
    answer: complete ? answer : null,
    answerKind: complete ? kind : null,
    compound,
  };
}

/**
 * 形式ごとの問題文の上限（文字数）。超えた問題は不採用にして、1回だけ作り直させる。
 * 直近30日の実績で、作り直しに回るのが全体の5%前後になる値にしている。
 * プロンプトにはこれより短い目安を別に示す。
 */
export const QUESTION_CHAR_LIMITS: Record<QuizFormat, number> = {
  "一問一答": 140,
  "四択": 120,
  "記述説明": 160,
  "産出": 160,
};

/** AIへ渡した入力の名前。英語の例文に普通に出る title・target・explanation 単体は含めない。 */
const INPUT_FIELD_NAME = /past_notes|pinned_target|user_instruction|target_answer|answer_kind|weak_point|required_format|allowed_formats|expected_answer|times_asked|previous_attempt|explanation\s*(?:で|が|に|の|を|は|から)/u;

/** 「直近では〜を問うたので」のように、出題側の事情を学習者へ説明している書き方。 */
const GENERATOR_REMARK = /(?:直近|前回|前々回|これまで)(?:では|で|に|の|は|まで)[^。？?]{0,20}(?:問うた|問われた|出題|外した|間違え)/u;

/** 2以上の個数。「4つの要素のうち…は何か」のように1つを選ばせる書き方は、下の各パターンの側で外す。 */
const SEVERAL = "[2-9２-９二三四五六七八九]";

/**
 * 一問一答で、2つ以上の語句を答えさせる書き方。
 * 「2つ答えて」「両方答えて」「2つの要素は何か」「残り二つは何か」「どの3つに」と、
 * 「〜は何か。また、〜は何か」「〜も含めて答えて」のように問いを継ぎ足す書き方を拾う。
 */
const MULTIPLE_ANSWER_PATTERNS = [
  /両方(?:を|とも)?[^。？?]{0,10}答え/u,
  new RegExp(`${SEVERAL}(?:つ|点|種類)(?:を|とも)?(?:すべて)?(?:答え|挙げ|書[いき])`, "u"),
  new RegExp(`${SEVERAL}(?:つ|点|種類)の[^。？?、]{1,15}(?:を答え|を挙げ|は何|の名称を答え)`, "u"),
  new RegExp(`残り(?:の)?${SEVERAL}(?:つ|点)`, "u"),
  new RegExp(`どの${SEVERAL}(?:つ|点|種類)`, "u"),
  /[。？?]\s*また、/u,
  /(?:も|を)含めて答え/u,
];

/** 一問一答が2つ以上の語句を答えさせていないか。それ以外の形式は対象にしない。 */
export function asksMultipleAnswers(question: string, format: QuizFormat): boolean {
  return format === "一問一答" && MULTIPLE_ANSWER_PATTERNS.some((pattern) => pattern.test(question));
}

/** 長すぎる問題文、2つ以上を答えさせる一問一答、出題側の事情が漏れた問題文を見つける。問題がなければnull。 */
export function readabilityIssue(question: string, format: QuizFormat): string | null {
  const limit = QUESTION_CHAR_LIMITS[format];
  if (question.length > limit) {
    return `問題文が${question.length}字あり、${format}の上限${limit}字を超えています。前置きと後付けの条件を削って短くしてください。`;
  }
  if (asksMultipleAnswers(question, format)) {
    return "一問一答で2つ以上の語句を答えさせています。答えさせる語句は1つだけにしてください。";
  }
  if (INPUT_FIELD_NAME.test(question) || GENERATOR_REMARK.test(question)) {
    return "問題文が入力データの名前や前回の出題内容に触れています。学習者はそれらを見られないので書かないでください。";
  }
  return null;
}

/** 四択の選択肢数。DBにもUIにも持たせず、ここだけを基準にする。 */
export const CHOICE_COUNT = 4;

const JAPANESE_WORD_COUNTS = new Map([
  ["一", 1], ["二", 2], ["三", 3], ["四", 4], ["五", 5],
  ["六", 6], ["七", 7], ["八", 8], ["九", 9], ["十", 10],
]);

interface ChoiceSet {
  choices: string[];
  correctChoice: string;
}

type ChoiceSetResult =
  | { ok: true; value: ChoiceSet }
  | { ok: false; reason: string };

export interface GeneratedQuestion {
  question: string;
  format: QuizFormat;
  choices: string[] | null;
  correctChoice: string | null;
  /** 四択のときだけ入る、回答直後に見せる講評。AIが返さなければnull。 */
  explanation: string | null;
  /** この問題文に対する想定解。漏れの検査と、回答直後の表示に使う。AIが返さなければnull。 */
  expectedAnswer: string | null;
  /** AIが提案した問う対象と、複数の事実を含むかの判定。返さなければnull。 */
  proposedTarget: ProposedTarget | null;
}

/** AIの選択肢と正解を受け取れる形に正規化し、不採用時は利用者向けの理由も返す。 */
export function normalizeChoiceSet(value: unknown, correctChoice: unknown): ChoiceSetResult {
  if (!Array.isArray(value)) {
    return { ok: false, reason: "四択のchoicesが返されませんでした。" };
  }
  const trimmed: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      return { ok: false, reason: "選択肢に文字列以外の値が含まれています。" };
    }
    const text = entry.trim();
    if (!text) return { ok: false, reason: "空の選択肢が含まれています。" };
    if (text.length > MAX_CHOICE_CHARS) {
      return { ok: false, reason: `選択肢が上限の${MAX_CHOICE_CHARS}文字を超えています。` };
    }
    if (trimmed.includes(text)) {
      return { ok: false, reason: "同じ選択肢が重複しています。" };
    }
    trimmed.push(text);
  }
  if (trimmed.length !== CHOICE_COUNT) {
    return {
      ok: false,
      reason: `選択肢が${trimmed.length}件です（${CHOICE_COUNT}件必要です）。`,
    };
  }
  if (typeof correctChoice !== "string" || !correctChoice.trim()) {
    return { ok: false, reason: "正解選択肢のcorrect_choiceが返されませんでした。" };
  }
  const normalizedCorrectChoice = correctChoice.trim();
  if (!trimmed.includes(normalizedCorrectChoice)) {
    return { ok: false, reason: "correct_choiceが4件の選択肢のどれとも一致しません。" };
  }
  return {
    ok: true,
    value: { choices: trimmed, correctChoice: normalizedCorrectChoice },
  };
}

/** 「3語」「三語」「3 words」のような、問題文で明示された英語の語数を取り出す。 */
export function requestedWordCount(question: string): number | null {
  const normalized = question.replace(/[０-９]/g, (digit) =>
    String.fromCharCode(digit.charCodeAt(0) - 0xfee0));
  const match = normalized.match(/(?:(\d{1,2})|([一二三四五六七八九十]))\s*語|\b(\d{1,2})\s*words?\b/iu);
  if (!match) return null;
  if (match[1] || match[3]) return Number(match[1] ?? match[3]);
  return JAPANESE_WORD_COUNTS.get(match[2]) ?? null;
}

/** タイトルが英語の語句そのものなら、空白区切りの語数を返す。説明文などは判定対象にしない。 */
export function englishTitleWordCount(title: string): number | null {
  const trimmed = title.trim().replace(/[.!?]+$/u, "");
  if (!trimmed || !/^[A-Za-z][A-Za-z'\u2019-]*(?:\s+[A-Za-z][A-Za-z'\u2019-]*)*$/u.test(trimmed)) {
    return null;
  }
  return trimmed.split(/\s+/u).length;
}

/** 語学問題に語数指定を入れた場合、正解タイトルの実語数と一致していることを機械的に確認する。 */
export function hasConsistentWordCount(item: PickedItem, question: string): boolean {
  if (!PRODUCTION_CATEGORIES.has(item.category)) return true;
  const requested = requestedWordCount(question);
  const actual = englishTitleWordCount(item.title);
  return requested === null || actual === null || requested === actual;
}

/**
 * 句読点や全半角の違いを無視して、正解タイトルが問題文へそのまま露出していないか確認する。
 * 日本語を含むタイトルは助詞が直後に続くため、空白を除いた完全な部分一致で確認する。
 */
function normalizedLeakText(value: string): string {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .replace(/[\u2018\u2019]/gu, "'")
    .replace(/[^\p{L}\p{N}']+/gu, " ")
    .trim();
}

export function questionRevealsTitle(title: string, question: string): boolean {
  const normalizedTitle = normalizedLeakText(title);
  if (!normalizedTitle) return false;

  if (/[^\x00-\x7f]/u.test(normalizedTitle)) {
    const compactTitle = normalizedTitle.replace(/\s+/gu, "");
    const compactQuestion = normalizedLeakText(question).replace(/\s+/gu, "");
    return compactTitle.length >= 2 && compactQuestion.includes(compactTitle);
  }

  // 1文字だけのタイトルは、冠詞やプレースホルダーとの偶然一致が多すぎるため対象外にする。
  if (normalizedTitle.length < 2) return false;
  return ` ${normalizedLeakText(question)} `.includes(` ${normalizedTitle} `);
}

/** 「使わせる」問い方が成立する、語学系のカテゴリ。 */
const PRODUCTION_CATEGORIES = new Set(["英語", "単語"]);

export interface PickedItem {
  id: string;
  title: string;
  explanation: string | null;
  category: string;
  mastery: string;
  times_asked: number;
  pool: string;
  stability_hours: number;
  relearning_stage: "recognition" | "recall" | null;
}

export function isPickedItem(value: unknown): value is PickedItem {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.id === "string" && typeof record.title === "string"
    && (record.explanation === null || typeof record.explanation === "string")
    && typeof record.category === "string" && typeof record.mastery === "string"
    && typeof record.times_asked === "number" && typeof record.pool === "string"
    && typeof record.stability_hours === "number"
    && (record.relearning_stage === null || record.relearning_stage === "recognition"
      || record.relearning_stage === "recall");
}

/**
 * おまかせ指定のとき、DB状態から許可できる形式だけを返す。
 * 形式は思い出し方の難しさだけを上げ、答えさせる中身（問う対象）は変えない。
 * 四択（初めて・定着前・再学習の再認）→ 一問一答（再学習の想起・学習中）→ 問う対象の答えの種類に合う形式。
 * answerKind は固定した問う対象の答えの種類。まだ対象がなければnullで、複数の候補からAIに選ばせる。
 */
export function allowedFormats(
  item: PickedItem,
  requested: QuizFormatRequest,
  answerKind: AnswerKind | null = null,
): QuizFormat[] {
  if (requested !== AUTO_FORMAT) return [requested];
  if (item.relearning_stage === "recognition") return ["四択"];
  if (item.relearning_stage === "recall") return ["一問一答"];
  if (item.mastery === "未学習" || (item.mastery === "学習中" && item.stability_hours < 24)) {
    return ["四択"];
  }
  // 説明が要る対象を一問一答で問うと、答えを一言に削らせることになる。
  if (item.mastery === "学習中") return answerKind === "explain" ? ["記述説明"] : ["一問一答"];
  // 語学は覚えた表現そのものを使わせる。答えるのは同じ表現なので、問う対象は変わらない。
  if (PRODUCTION_CATEGORIES.has(item.category)) return ["産出"];
  if (answerKind === "short") return ["一問一答"];
  if (answerKind === "explain") return ["記述説明"];
  return ["一問一答", "記述説明"];
}

/** 正解の位置が偏らないよう選択肢を並べ替える。AIの出力順をそのまま見せない。 */
export function shuffle(values: string[]): string[] {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/** 作り直すときに添える、前回の問題文と不採用の理由。 */
export interface PreviousAttempt {
  question: string | null;
  problem: string;
}

export interface QuestionToolInput {
  id: string;
  question: string;
  format?: unknown;
  choices?: unknown;
  correct_choice?: unknown;
  explanation?: unknown;
  expected_answer?: unknown;
  target?: unknown;
  target_answer?: unknown;
  answer_kind?: unknown;
  compound?: unknown;
}

/**
 * 生成した問題を採用できるか確かめる。採用できなければ理由を返す。
 * targetAnswer は固定した問う対象の答え。短ければ、問題文に出ていないかも確かめる。
 */
export function generationIssue(
  item: PickedItem,
  generated: GeneratedQuestion | undefined,
  parserIssue: string | undefined,
  targetAnswer: string | null = null,
): string | null {
  if (!generated) return parserIssue ?? "AIの応答にこの項目の問題が含まれていませんでした。";
  if (questionRevealsTitle(item.title, generated.question)) {
    return "問題文に正解であるtitleの語句がそのまま含まれています。答えを伏せてください。";
  }
  // タイトルが文章のときは上の照合では見つからないため、想定解の語句でも漏れを確かめる。
  // 記述説明・産出の模範解答は長い文になり、問題文と一致することはまずないので短い解答だけを照合する。
  if (generated.expectedAnswer && generated.expectedAnswer.length <= MAX_LEAK_CHECK_ANSWER_CHARS
    && questionRevealsTitle(generated.expectedAnswer, generated.question)) {
    return "問題文に想定解の語句がそのまま含まれています。答えを伏せてください。";
  }
  if (targetAnswer && targetAnswer.length <= MAX_LEAK_CHECK_ANSWER_CHARS
    && questionRevealsTitle(targetAnswer, generated.question)) {
    return "問題文に、この項目で問う対象の答えがそのまま含まれています。答えを伏せてください。";
  }
  if (!hasConsistentWordCount(item, generated.question)) {
    const requested = requestedWordCount(generated.question);
    const actual = englishTitleWordCount(item.title);
    return requested !== null && actual !== null
      ? `問題文では${requested}語と指定していますが、正解は${actual}語です。`
      : "問題文の語数指定が正解と一致しません。";
  }
  const readability = readabilityIssue(generated.question, generated.format);
  if (readability) return readability;
  if (generated.format === "四択" && !generated.choices) {
    return parserIssue ?? "四択の選択肢を確認できませんでした。";
  }
  return null;
}
