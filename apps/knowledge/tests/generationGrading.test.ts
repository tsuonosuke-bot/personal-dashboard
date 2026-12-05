import assert from "node:assert/strict";
import test from "node:test";
import { gradeAnswers, MAX_RETRY_WAIT_MS, verdictForQuality, type GradingAnswer } from "../../hub/functions/knowledge/_shared/answerGrading.ts";
import {
  allowedFormats,
  generateQuestions,
  generationIssue,
  buildGenerationRequest,
  QUESTION_CHAR_LIMITS,
  readabilityIssue,
  asksMultipleAnswers,
  type PickedItem,
} from "../../hub/functions/knowledge/_shared/questionGeneration.ts";

const env = { ANTHROPIC_API_KEY: "test-key" };

/** 構造化出力の応答。思考ブロックの後に、スキーマどおりのJSONがtextブロックで返る。 */
function aiJson(value: unknown, stopReason = "end_turn") {
  return Response.json({ stop_reason: stopReason, content: [{ type: "thinking", thinking: "" }, { type: "text", text: JSON.stringify(value) }] });
}

/** Anthropic APIへの呼び出しを順番に記録し、用意した応答を返す。 */
async function withAi(responses: ((body: Record<string, unknown>) => Response)[], run: (bodies: Record<string, unknown>[]) => Promise<void>) {
  const bodies: Record<string, unknown>[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    const next = responses[bodies.length - 1];
    if (!next) throw new Error("unexpected AI call");
    return next(body);
  };
  try {
    await run(bodies);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function item(id: string, title: string, overrides: Partial<PickedItem> = {}): PickedItem {
  return {
    id, title, explanation: `${title}の説明`, category: "ビジネス", mastery: "学習中", times_asked: 2,
    pool: "A", stability_hours: 48, relearning_stage: null, ...overrides,
  };
}

const sentItems = (body: Record<string, unknown>) =>
  JSON.parse(String((body.messages as { content: string }[])[0].content)) as { id: string }[];

test("出題形式は知識の状態で決め、許可されていない形式の問題は採用しない", async () => {
  const relearning = item("a", "選択と集中", { relearning_stage: "recognition" });
  const settled = item("b", "サイロ化", { mastery: "定着" });
  assert.deepEqual(allowedFormats(relearning, "おまかせ"), ["四択"]);
  // 問う対象がまだなければ、答えの種類に合う形式をAIに選ばせる。産出は語学だけ
  assert.deepEqual(allowedFormats(settled, "おまかせ"), ["一問一答", "記述説明"]);
  // 問う対象を固定したら、形式は答えの種類で1つに決まる（中身の違う課題に上げない）
  assert.deepEqual(allowedFormats(settled, "おまかせ", "short"), ["一問一答"]);
  assert.deepEqual(allowedFormats(settled, "おまかせ", "explain"), ["記述説明"]);
  assert.deepEqual(allowedFormats(item("c", "理由", { mastery: "学習中" }), "おまかせ", "explain"), ["記述説明"]);
  assert.deepEqual(allowedFormats(item("d", "in tandem", { mastery: "定着", category: "英語" }), "おまかせ", "short"), ["産出"]);
  // 定着前と再学習は、答えの種類にかかわらず四択・一問一答
  assert.deepEqual(allowedFormats(relearning, "おまかせ", "explain"), ["四択"]);
  assert.deepEqual(allowedFormats(item("e", "x", { mastery: "未学習" }), "おまかせ", "explain"), ["四択"]);

  await withAi([() => aiJson({ questions: [
    { id: "a", question: "強みに資源を集める方針は？", format: "一問一答", expected_answer: "選択と集中" },
  ] })], async () => {
    const result = await generateQuestions(env, [relearning], new Map([["a", ["四択" as const]]]), new Map(), new Map());
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.byId.size, 0);
    assert.match(result.issueById.get("a") ?? "", /四択/);
  });
});

test("四択は重複のない4件の選択肢と、その中にある正解がそろって初めて採用する", async () => {
  const card = item("a", "選択と集中", { mastery: "未学習" });
  await withAi([() => aiJson({ questions: [
    { id: "a", question: "Q", format: "四択", choices: ["x", "y", "z"], correct_choice: "x", expected_answer: "x" },
  ] })], async () => {
    const result = await generateQuestions(env, [card], new Map([["a", ["四択" as const]]]), new Map(), new Map());
    assert.ok(result.ok);
    if (result.ok) assert.match(result.issueById.get("a") ?? "", /選択肢が3件/);
  });
  await withAi([() => aiJson({ questions: [
    { id: "a", question: "Q", format: "四択", choices: ["w", "x", "y", "z"], correct_choice: "v", expected_answer: "v" },
  ] })], async () => {
    const result = await generateQuestions(env, [card], new Map([["a", ["四択" as const]]]), new Map(), new Map());
    assert.ok(result.ok);
    if (result.ok) assert.match(result.issueById.get("a") ?? "", /correct_choice/);
  });
});

test("答えのタイトルが漏れた問題と、正解と矛盾する語数指定の問題は採用しない", () => {
  const leaked = generationIssue(item("a", "サイロ化"), {
    question: "サイロ化とは何か？", format: "一問一答", choices: null, correctChoice: null, explanation: null, expectedAnswer: null,
  }, undefined);
  assert.match(leaked ?? "", /title/);
  const english = item("b", "before you knew it", { category: "英語" });
  const wrongCount = generationIssue(english, {
    question: "「いつの間にか」を3語の英語で答えてください。", format: "一問一答", choices: null, correctChoice: null,
    explanation: null, expectedAnswer: null,
  }, undefined);
  assert.match(wrongCount ?? "", /3語.*4語/);
});

test("questions がJSON文字列で返っても受け入れ、配列が無ければ1回だけ作り直す", async () => {
  const card = item("a", "選択と集中");
  const allowed = new Map([["a", ["一問一答" as const]]]);
  await withAi([() => aiJson({ questions: JSON.stringify([{ id: "a", question: "Q", format: "一問一答", expected_answer: "A" }]) })], async () => {
    const result = await generateQuestions(env, [card], allowed, new Map(), new Map());
    assert.ok(result.ok);
    if (result.ok) assert.equal(result.byId.get("a")?.expectedAnswer, "A");
  });
  await withAi([() => aiJson({ items: [] }), () => aiJson({ nothing: true })], async (bodies) => {
    const result = await generateQuestions(env, [card], allowed, new Map(), new Map());
    assert.equal(bodies.length, 2);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.failure.reason, /2回試行.*nothing/);
  });
});

test("上限トークン数での打ち切りは、配列が無いのではなく打ち切りとして報告する", async () => {
  await withAi([() => Response.json({ stop_reason: "max_tokens", content: [{ type: "text", text: "{\"questions\": [" }] })], async () => {
    const result = await generateQuestions(env, [item("a", "x")], new Map([["a", ["一問一答" as const]]]), new Map(), new Map());
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure.stage, "AI応答の確認");
      assert.match(result.failure.reason, /上限トークン数（16000）/);
    }
  });
});

function answer(key: string, overrides: Partial<GradingAnswer> = {}): GradingAnswer {
  return {
    key,
    fact: { id: key, title: "サイロ化", explanation: "組織が分断される", category: "ビジネス", tags: [], archived: false },
    format: "一問一答",
    question: "部署ごとに分断された状態を何という？",
    choices: null,
    choiceIsCorrect: null,
    answer: "サイロ化",
    ...overrides,
  };
}

test("無回答と「わからない」はAIを呼ばずにq0で採点する", async () => {
  await withAi([], async (bodies) => {
    const result = await gradeAnswers(env, [answer("1", { answer: "" }), answer("2", { answer: "わからない" })]);
    assert.equal(bodies.length, 0);
    assert.equal(result.grades.get("1")?.quality, 0);
    assert.equal(result.grades.get("2")?.verdict, "不正解");
  });
});

test("回答に無い引用を返した採点は捨て、未採点分だけを再採点する", async () => {
  const grade = (id: string, quote: string, quality = 4) => ({
    id, answer_quotes: [quote], verdict: verdictForQuality(quality), quality, correct_answer: "サイロ化", explanation: "講評", note: "メモ",
  });
  await withAi([
    () => aiJson({ grades: [grade("1", "サイロ化"), grade("2", "書いていない語句")] }),
    (body) => {
      assert.deepEqual(sentItems(body).map((entry) => entry.id), ["2"]);
      return aiJson({ grades: [grade("2", "たこつぼ", 3)] });
    },
  ], async (bodies) => {
    const result = await gradeAnswers(env, [answer("1"), answer("2", { answer: "たこつぼ化" })]);
    assert.equal(bodies.length, 2);
    assert.equal(result.grades.get("1")?.quality, 4);
    assert.equal(result.grades.get("2")?.quality, 3);
    assert.equal(result.errors.size, 0);
  });
});

test("一括の再採点でも残った項目は1問ずつ再採点し、それでも駄目な項目だけを失敗にする", async () => {
  const bad = { id: "2", answer_quotes: ["無い語句"], verdict: "正解", quality: 4, correct_answer: "c", explanation: "e", note: "n" };
  await withAi([
    () => aiJson({ grades: [{ id: "1", answer_quotes: ["サイロ化"], verdict: "正解", quality: 5, correct_answer: "c", explanation: "e", note: "n" }, bad] }),
    () => aiJson({ grades: [bad] }),
    () => aiJson({ grades: [bad] }),
  ], async (bodies) => {
    const result = await gradeAnswers(env, [answer("1"), answer("2", { answer: "別の答え" })]);
    assert.equal(bodies.length, 3);
    assert.equal(result.grades.get("1")?.quality, 5);
    assert.equal(result.grades.has("2"), false);
    assert.match(result.errors.get("2") ?? "", /有効な採点結果/);
  });
});

test("四択は出題時の正解との照合をAIの評価より優先する", async () => {
  const choiceAnswer = (key: string, correct: boolean): GradingAnswer => answer(key, {
    format: "四択", choices: ["a", "b", "c", "d"], choiceIsCorrect: correct, answer: correct ? "b" : "c",
  });
  await withAi([() => aiJson({ grades: [
    { id: "1", answer_quotes: ["b"], verdict: "部分正解", quality: 2, correct_answer: "b", explanation: "e", note: "n" },
    { id: "2", answer_quotes: ["c"], verdict: "正解", quality: 4, correct_answer: "b", explanation: "e", note: "n" },
  ] })], async () => {
    const result = await gradeAnswers(env, [choiceAnswer("1", true), choiceAnswer("2", false)]);
    assert.equal(result.grades.get("1")?.quality, 4);
    assert.equal(result.grades.get("2")?.quality, 1);
    assert.equal(result.grades.get("2")?.verdict, "不正解");
  });
});

test("設問の誤った語数指定に従った1語差の回答は、知識不足として記録しない", async () => {
  const english = answer("1", {
    fact: { id: "1", title: "before you knew it", explanation: null, category: "英語", tags: [], archived: false },
    question: "「いつの間にか」を3語の英語で答えてください。",
    answer: "before you knew",
  });
  await withAi([() => aiJson({ grades: [
    { id: "1", answer_quotes: ["before you knew"], verdict: "部分正解", quality: 2, correct_answer: "before you knew it", explanation: "e", note: "n" },
  ] })], async () => {
    const result = await gradeAnswers(env, [english]);
    assert.equal(result.grades.get("1")?.quality, 4);
    assert.match(result.grades.get("1")?.explanation ?? "", /設問側の指定に誤り/);
  });
});

const manyAnswers = (count: number) =>
  Array.from({ length: count }, (_, index) => answer(String(index + 1)));
const noSleep = async () => {};

test("認証などの永続的な失敗では、項目数にかかわらず呼び出しを1回で止める", async () => {
  for (const status of [400, 401, 403, 404, 413]) {
    await withAi([() => new Response("{}", { status })], async (bodies) => {
      const result = await gradeAnswers(env, manyAnswers(30), undefined, noSleep);
      assert.equal(bodies.length, 1, `HTTP ${status}`);
      assert.equal(result.grades.size, 0);
      assert.equal(result.errors.size, 30);
    });
  }
});

test("APIキー未設定ではAIを呼ばずに全項目を失敗にする", async () => {
  await withAi([], async (bodies) => {
    const result = await gradeAnswers({}, manyAnswers(5), undefined, noSleep);
    assert.equal(bodies.length, 0);
    assert.equal(result.errors.size, 5);
  });
});

test("一時障害は上限付きの待機のあと全体を1回だけ再依頼し、続けて失敗したら止める", async () => {
  const waits: number[] = [];
  await withAi([
    () => new Response("{}", { status: 429, headers: { "retry-after": "120" } }),
    () => new Response("{}", { status: 503 }),
  ], async (bodies) => {
    const result = await gradeAnswers(env, manyAnswers(30), undefined, async (ms) => { waits.push(ms); });
    assert.equal(bodies.length, 2);
    assert.deepEqual(waits, [MAX_RETRY_WAIT_MS]);
    assert.equal(result.errors.size, 30);
  });
});

test("一時障害から再依頼で復旧したら、正常な項目は個別に再採点しない", async () => {
  const ok = (id: string) => ({ id, answer_quotes: ["サイロ化"], verdict: "正解", quality: 5, correct_answer: "c", explanation: "e", note: "n" });
  await withAi([
    () => new Response("{}", { status: 529 }),
    () => aiJson({ grades: [ok("1"), ok("2")] }),
  ], async (bodies) => {
    const result = await gradeAnswers(env, [answer("1"), answer("2")], undefined, noSleep);
    assert.equal(bodies.length, 2);
    assert.equal(result.grades.size, 2);
    assert.equal(result.errors.size, 0);
  });
});

test("個別の再採点が失敗したら、残りの項目へ呼び出しを続けない", async () => {
  const bad = (id: string) => ({ id, answer_quotes: ["無い語句"], verdict: "正解", quality: 4, correct_answer: "c", explanation: "e", note: "n" });
  await withAi([
    () => aiJson({ grades: [bad("1"), bad("2"), bad("3")] }),
    () => aiJson({ grades: [bad("1"), bad("2"), bad("3")] }),
    () => new Response("{}", { status: 401 }),
  ], async (bodies) => {
    const result = await gradeAnswers(env, manyAnswers(3), undefined, noSleep);
    assert.equal(bodies.length, 3);
    assert.equal(result.errors.size, 3);
  });
});

test("長すぎる問題文と、出題側の事情に触れた問題文は採用しない", () => {
  const card = item("a", "プロジェクトバッファ");
  const base = { choices: null, correctChoice: null, explanation: null, expectedAnswer: null };
  for (const format of ["一問一答", "四択", "記述説明", "産出"] as const) {
    const limit = QUESTION_CHAR_LIMITS[format];
    assert.equal(readabilityIssue("あ".repeat(limit), format), null);
    assert.match(readabilityIssue("あ".repeat(limit + 1), format) ?? "", new RegExp(`${limit + 1}字.*上限${limit}字`));
  }
  const tooLong = generationIssue(card, { ...base, question: "あ".repeat(141), format: "一問一答" }, undefined);
  assert.match(tooLong ?? "", /上限140字/);
  // 同じ長さでも、記述説明なら上限内。
  assert.equal(generationIssue(card, { ...base, question: "あ".repeat(141), format: "記述説明" }, undefined), null);

  for (const question of [
    "もう一つ必要な要素は？ただし、直近では「継承」を問うたので、ここでは別の観点から答えてください。",
    "偏りを避けるために、explanationで挙げられている対策を答えてください。",
    "past_notes にある誤りを踏まえて答えてください。",
    "前回の出題とは別の側面を答えてください。",
  ]) {
    assert.match(generationIssue(card, { ...base, question, format: "一問一答" }, undefined) ?? "", /入力データの名前や前回の出題内容/);
  }
  // 英語の例文に出る語や、学習内容としての「前回」は対象にしない。
  for (const question of [
    "次の空所に入る形容詞は？\nHer explanation was ＿＿＿ and easy to follow.",
    "次の空所に入る動詞は？\nPlease ＿＿＿ on the title of the report.",
    "前回の大統領選挙が行われた年に成立した法律は？",
  ]) {
    assert.equal(readabilityIssue(question, "一問一答"), null);
  }
});

test("出題プロンプトは長さの目安と、サーバーの上限を示す", () => {
  const request = buildGenerationRequest([item("a", "選択と集中")], new Map([["a", ["一問一答" as const]]]), new Map(), new Map());
  const system = request.system.join("\n");
  assert.match(system, /## 読みやすさ/);
  assert.match(system, /一問一答140字、四択120字、記述説明160字、産出160字/);
  assert.match(system, /次の5点/);
  assert.match(system, /一問一答で、2つ以上の語句を答えさせない/);
  assert.match(system, /用語（名前）と、その説明・理由・使い方を同時に求めない/);
});

test("一問一答で2つ以上の語句を答えさせる問題文は採用しない", () => {
  const card = item("a", "カリスマ的支配");
  const base = { choices: null, correctChoice: null, explanation: null, expectedAnswer: null };
  const multiple = [
    "合法的支配と対比される、他の2つの支配類型を答えてください。",
    "都合の良い情報ばかり集める傾向は何と呼ばれますか。また、より広い概念は何ですか。両方答えてください。",
    "偏った判断を避けるための具体的な対策を2つ答えてください。",
    "五つの問いのうち、「ミッションは何か」に続く残り二つの問いは何か？",
    "グローバルで活躍するために備えておくべき2つの要素は何ですか？",
    "著者は情報をどの3つにブレイクダウンしてストックしていますか？",
    "連動度を表す指標は何ですか。どちらを組み合わせるべきかも含めて答えてください。",
    "顧客から奪われているものを二つ挙げてください。",
  ];
  for (const question of multiple) {
    assert.equal(asksMultipleAnswers(question, "一問一答"), true, question);
    assert.match(generationIssue(card, { ...base, question, format: "一問一答" }, undefined) ?? "", /2つ以上の語句/);
    // 記述説明など、ほかの形式では対象にしない。
    assert.equal(asksMultipleAnswers(question, "記述説明"), false, question);
  }
  const single = [
    "質の高い休息に必要とされる4つの要素のうち、時間の過ごし方を自分で決めることを指す要素は何ですか？",
    "相関係数が-1のとき、二つの資産の値動きはどのような関係になりますか？",
    "他者の思考を読める、信頼を得られる、動かせるという三つの能力をまとめて何と呼びますか？",
    "二つの時間概念のうち、時計の時間を指すものは何ですか？",
    "「リラックス」「コントロール」「マスタリー」の3つと並ぶ残りの1つは何ですか。",
    "「いつの間にか」を3語の英語で答えてください。",
    "支配の3類型のうち、伝統的支配・合法的支配と並ぶもう1つは？",
  ];
  for (const question of single) assert.equal(asksMultipleAnswers(question, "一問一答"), false, question);
});

test("講評は正解でもq値が2以下の矛盾した採点は捨て、再採点させる", async () => {
  const grade = (verdict: string, quality: number) => ({
    id: "1", answer_quotes: ["サイロ化"], verdict, quality, correct_answer: "サイロ化", explanation: "正解です。", note: "メモ",
  });
  await withAi([
    () => aiJson({ grades: [grade("正解", 2)] }),
    () => aiJson({ grades: [grade("正解", 4)] }),
  ], async (bodies) => {
    const result = await gradeAnswers(env, [answer("1")]);
    assert.equal(bodies.length, 2);
    assert.equal(result.grades.get("1")?.quality, 4);
    assert.equal(result.grades.get("1")?.verdict, "正解");
  });
});
