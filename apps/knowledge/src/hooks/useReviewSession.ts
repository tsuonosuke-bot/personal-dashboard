import { useCallback, useRef, useState } from "react";
import { fixReviewQuestion, serveReviewQuestions, submitReviewAnswer } from "../lib/api";
import type { QuestionFixResult, QuizVerdict, ReviewAnswerResult, ReviewQuestion, ReviewTargetEdit } from "../types";

export type ReviewStage = "setup" | "loading" | "question" | "feedback" | "done";

/**
 * 1問ごとの結果。四択と無回答は回答時に記録済み、それ以外は採点待ち。
 * fixed は問いを直して、記録せずに作り直した問題（出題中に直したか、採点前の回答を取り消した）。
 */
export interface ReviewOutcome {
  id: number;
  knowledge_id: string;
  status: "graded" | "answered" | "skipped" | "fixed";
  verdict: QuizVerdict | null;
}

/** 回答した直後に見せる答え合わせ。 */
export interface ReviewFeedback {
  question: ReviewQuestion;
  answer: string;
  accepted: ReviewAnswerResult;
}

/** 一度に受け取る問題数。使い切ったら次を自動で受け取る。 */
const SERVE_BATCH = 30;

/**
 * キューの上から順に解き続ける。回答は1問ごとにすぐ送るので、いつ終えても答えた分は残る。
 * 飛ばした問題は出題待ちのまま残り、この回では二度と出さず、次の復習でまた出る。
 * knowledgeIds を渡すと、そのナレッジの問題だけを出す（ノートの復習、#96）。
 */
export function useReviewSession(onAnswered?: () => void | Promise<void>, knowledgeIds?: string[]) {
  const [stage, setStage] = useState<ReviewStage>("setup");
  const [questions, setQuestions] = useState<ReviewQuestion[]>([]);
  const [index, setIndex] = useState(0);
  const [outcomes, setOutcomes] = useState<ReviewOutcome[]>([]);
  const [feedback, setFeedback] = useState<ReviewFeedback | null>(null);
  const [exhausted, setExhausted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** この回で出した問題。飛ばした問題は出題待ちのまま残るので、手元で除く。 */
  const seen = useRef(new Set<number>());
  /** 開始時の絞り込みを、この回の追加取得でも使う。 */
  const activeCategories = useRef<string[]>([]);
  const runVersion = useRef(0);

  const loadNext = useCallback(async (version: number): Promise<boolean> => {
    const served = await serveReviewQuestions(SERVE_BATCH, activeCategories.current, knowledgeIds);
    if (version !== runVersion.current) return false;
    const fresh = served.filter((question) => !seen.current.has(question.id));
    if (fresh.length === 0) return false;
    setQuestions(fresh);
    setIndex(0);
    return true;
  }, [knowledgeIds]);

  const finish = useCallback((ranOut: boolean) => {
    runVersion.current++;
    setExhausted(ranOut);
    setFeedback(null);
    setStage("done");
    void onAnswered?.();
  }, [onAnswered]);

  const start = useCallback(async (categories: string[] = []) => {
    const version = ++runVersion.current;
    activeCategories.current = [...categories];
    seen.current = new Set();
    setOutcomes([]);
    setFeedback(null);
    setError(null);
    setStage("loading");
    try {
      const loaded = await loadNext(version);
      if (version !== runVersion.current) return;
      if (loaded) setStage("question");
      else finish(true);
    } catch (caught) {
      if (version !== runVersion.current) return;
      setError(caught instanceof Error ? caught.message : "問題を取得できませんでした。");
      setStage("setup");
    }
  }, [finish, loadNext]);

  /** 次の問題へ。手元の問題を使い切ったら、キューから次を受け取る。 */
  const advance = useCallback(async () => {
    const version = runVersion.current;
    setFeedback(null);
    setError(null);
    if (index + 1 < questions.length) {
      setIndex(index + 1);
      setStage("question");
      return;
    }
    setStage("loading");
    try {
      const loaded = await loadNext(version);
      if (version !== runVersion.current) return;
      if (loaded) setStage("question");
      else finish(true);
    } catch (caught) {
      if (version !== runVersion.current) return;
      setError(caught instanceof Error ? caught.message : "次の問題を取得できませんでした。");
      finish(false);
    }
  }, [finish, index, loadNext, questions.length]);

  const current = questions[index] ?? null;

  const answerCurrent = useCallback(async (answer: string) => {
    if (!current || busy) return;
    setBusy(true);
    setError(null);
    try {
      const accepted = await submitReviewAnswer(current.id, answer);
      seen.current.add(current.id);
      setOutcomes((list) => [...list, {
        id: current.id,
        knowledge_id: current.knowledge_id,
        status: accepted.status === "graded" ? "graded" : "answered",
        verdict: accepted.result?.verdict ?? null,
      }]);
      setFeedback({ question: current, answer: answer.trim(), accepted });
      setStage("feedback");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "回答を送信できませんでした。");
    } finally {
      setBusy(false);
    }
  }, [busy, current]);

  const skipCurrent = useCallback(() => {
    if (!current || busy) return;
    seen.current.add(current.id);
    setOutcomes((list) => [...list, { id: current.id, knowledge_id: current.knowledge_id, status: "skipped", verdict: null }]);
    void advance();
  }, [advance, busy, current]);

  /** 作り直した問題を、この回の最後に足す。期限が来ていなければ次の復習で出る。 */
  const appendQuestion = useCallback((question: ReviewQuestion | null) => {
    if (!question || seen.current.has(question.id)) return;
    setQuestions((list) => (list.some((item) => item.id === question.id) ? list : [...list, question]));
  }, []);

  /** 出題中の問いを直す。問題は取り下げ、作り直した問題をこの回の最後に足して次へ進む。 */
  const fixCurrent = useCallback(async (edit: ReviewTargetEdit): Promise<QuestionFixResult | null> => {
    if (!current || busy) return null;
    setBusy(true);
    setError(null);
    try {
      const result = await fixReviewQuestion(current.id, { ...edit, withdraw: false });
      seen.current.add(current.id);
      if (result.removal === "discarded") {
        setOutcomes((list) => [...list, { id: current.id, knowledge_id: current.knowledge_id, status: "fixed", verdict: null }]);
        appendQuestion(result.question);
        await advance();
      }
      // 出題中に別の画面で回答されていたなど、取り下げられなかったときは今の問題に留まる。
      return result;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "問いを直せませんでした。");
      return null;
    } finally {
      setBusy(false);
    }
  }, [advance, appendQuestion, busy, current]);

  /**
   * 答え合わせの画面で問いを直す。withdraw なら採点前の回答を記録せずに取り消し、
   * 作り直した問題をこの回の最後に足す。答え合わせの画面には留まる。
   */
  const fixAnswered = useCallback(async (edit: ReviewTargetEdit, withdraw: boolean): Promise<QuestionFixResult | null> => {
    if (!feedback || busy) return null;
    const { question } = feedback;
    setBusy(true);
    setError(null);
    try {
      const result = await fixReviewQuestion(question.id, { ...edit, withdraw });
      if (result.removal === "withdrawn") {
        setOutcomes((list) => list.map((outcome) => (outcome.id === question.id
          ? { ...outcome, status: "fixed", verdict: null }
          : outcome)));
        appendQuestion(result.question);
      }
      return result;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "問いを直せませんでした。");
      return null;
    } finally {
      setBusy(false);
    }
  }, [appendQuestion, busy, feedback]);

  const reset = useCallback(() => {
    runVersion.current++;
    activeCategories.current = [];
    seen.current = new Set();
    setStage("setup");
    setQuestions([]);
    setOutcomes([]);
    setFeedback(null);
    setIndex(0);
    setError(null);
    setExhausted(false);
  }, []);

  return {
    stage, current, outcomes, feedback, exhausted, busy, error,
    start, answerCurrent, skipCurrent, fixCurrent, fixAnswered, next: advance, stop: () => finish(false), reset,
  };
}
