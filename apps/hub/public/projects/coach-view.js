// Projects画面（#365）のうち、DOMに触れない部分。計画は会話（project-coach）で作り、画面は確認と印付けに絞る。
import { escapeHtml } from "../shared/html.js";

const KIND_LABELS = { achieve: "達成型", accumulate: "積み上げ型" };
const OPEN = new Set(["next", "queued", "waiting"]);

/** 今週の一手: 着手中（next）を先頭に、残りは並び順。期日のあるものは期日順。 */
/** @type {typeof import("./coach-view.d.ts").weekActions} */
export function weekActions(project) {
  const open = (project.actions || []).filter((action) => OPEN.has(action.status));
  const rank = (action) => (action.status === "next" ? 0 : 1);
  return [...open].sort((left, right) => rank(left) - rank(right)
    || String(left.dueOn || "9999-99-99").localeCompare(String(right.dueOn || "9999-99-99"))
    || (left.sortOrder ?? 0) - (right.sortOrder ?? 0) || left.id - right.id);
}

/** 最近の動き: 終えた一手と段取りを新しい順に5件。 */
/** @type {typeof import("./coach-view.d.ts").recentMoves} */
export function recentMoves(project, limit = 5) {
  const actions = (project.actions || []).filter((action) => action.status === "done" && action.completedAt)
    .map((action) => ({ at: action.completedAt, label: action.content, kind: "一手" }));
  const milestones = (project.milestones || []).filter((milestone) => milestone.status === "done" && milestone.completedAt)
    .map((milestone) => ({ at: milestone.completedAt, label: milestone.title, kind: "段取り" }));
  return [...actions, ...milestones].sort((left, right) => right.at.localeCompare(left.at)).slice(0, limit);
}

/** 一手を終えたときの送り方。着手中（next）でなければそのまま完了。next なら次の候補へ送り、候補がなければ1行入力を求める。 */
/** @type {typeof import("./coach-view.d.ts").completionPlan} */
export function completionPlan(project, action) {
  if (action.status !== "next") return { kind: "complete" };
  const following = weekActions(project).find((candidate) => candidate.id !== action.id && candidate.status === "queued");
  return following ? { kind: "advance", nextActionId: following.id } : { kind: "ask" };
}

function shortDate(value) {
  return value ? `${Number(value.slice(5, 7))}/${Number(value.slice(8, 10))}` : "";
}

/** @type {typeof import("./coach-view.d.ts").renderProjectRow} */
export function renderProjectRow(project, today) {
  const first = weekActions(project)[0];
  const due = first?.dueOn ? `<small class="${first.dueOn < today ? "late" : ""}">${escapeHtml(shortDate(first.dueOn))}</small>` : "";
  const nextStep = (project.milestones || []).find((milestone) => milestone.status === "open");
  return `<li><a class="project-row" href="/projects/?id=${project.id}">
    <span class="project-row-title"><b>${escapeHtml(project.title)}</b><small>${escapeHtml(KIND_LABELS[project.kind] || "達成型")}${project.stale ? " · 2週間動きなし" : ""}</small></span>
    <span class="project-row-week">${first ? `${escapeHtml(first.content)}${due}` : "今週の一手はまだありません"}</span>
    ${nextStep ? `<span class="project-row-step">次の段取り: ${escapeHtml(nextStep.title)}</span>` : ""}
  </a></li>`;
}

function actionRow(action, today) {
  const due = action.dueOn ? `<small class="${action.dueOn < today ? "late" : ""}">${escapeHtml(shortDate(action.dueOn))}</small>` : "";
  return `<li class="week-action" data-action-id="${action.id}">
    <button class="check-button" type="button" data-complete-action="${action.id}" aria-label="${escapeHtml(action.content)}を終えた"></button>
    <span>${escapeHtml(action.content)}${due}</span>
    <button class="text-button" type="button" data-edit-action="${action.id}">直す</button>
  </li>`;
}

/** @type {typeof import("./coach-view.d.ts").renderProjectDetail} */
export function renderProjectDetail(project, checkins, today, insights = undefined) {
  const week = weekActions(project);
  const moves = recentMoves(project);
  const steps = [...(project.milestones || [])].sort((left, right) => left.sortOrder - right.sortOrder || left.id - right.id);
  const target = project.targetOn ? `期限 ${escapeHtml(project.targetOn)}` : "期限なし";
  return `<section class="detail-block" aria-labelledby="outcomeTitle">
      <div class="block-head"><h3 id="outcomeTitle">${project.kind === "accumulate" ? "目指す状態" : "完了条件"}</h3><button class="text-button" type="button" data-edit-project>直す</button></div>
      <p class="outcome">${escapeHtml(project.outcome)}</p>
      <p class="meta">${escapeHtml(KIND_LABELS[project.kind] || "達成型")} · ${target}</p>
      ${project.why ? `<p class="why"><small>なぜ</small>${escapeHtml(project.why)}</p>` : ""}
    </section>
    <section class="detail-block" aria-labelledby="stepsTitle">
      <div class="block-head"><h3 id="stepsTitle">段取り</h3><small>${steps.filter((step) => step.status === "done").length}/${steps.length}</small></div>
      ${steps.length ? `<ol class="steps">${steps.map((step) => `<li class="${step.status === "done" ? "done" : ""}">
        <button class="check-button" type="button" data-toggle-step="${step.id}" aria-pressed="${step.status === "done"}" aria-label="${escapeHtml(step.title)}"></button>
        <span>${escapeHtml(step.title)}${step.dueOn ? `<small>${escapeHtml(step.dueOn.slice(0, 7))}</small>` : ""}</span></li>`).join("")}</ol>`
        : `<p class="quiet">段取りはまだありません。Claudeとの立ち上げで決めます。</p>`}
    </section>
    <section class="detail-block" aria-labelledby="weekTitle">
      <div class="block-head"><h3 id="weekTitle">今週の一手</h3><small>${week.length}件</small></div>
      ${week.length ? `<ul class="week-list">${week.map((action) => actionRow(action, today)).join("")}</ul>` : `<p class="quiet">今週の一手はまだありません。</p>`}
      <div id="nextPrompt" hidden></div>
    </section>
    <section class="detail-block" aria-labelledby="movesTitle">
      <div class="block-head"><h3 id="movesTitle">最近の動き</h3></div>
      ${moves.length ? `<ul class="moves">${moves.map((move) => `<li><small>${escapeHtml(shortDate(move.at.slice(0, 10)))} ${escapeHtml(move.kind)}</small>${escapeHtml(move.label)}</li>`).join("")}</ul>` : `<p class="quiet">まだ動きはありません。</p>`}
    </section>
    ${project.kind === "accumulate" || insights?.metrics?.length ? `<section class="detail-block" aria-labelledby="metricsTitle">
      <div class="block-head"><h3 id="metricsTitle">指標（週ごと）</h3></div>
      ${insights === undefined ? `<p class="quiet">読み込み中…</p>` : insights === null ? `<p class="quiet">指標を読み込めませんでした。</p>` : renderMetrics(insights.metrics)}
    </section>` : ""}
    <section class="detail-block" aria-labelledby="relatedTitle">
      <div class="block-head"><h3 id="relatedTitle">関連（自動）</h3></div>
      ${insights === undefined ? `<p class="quiet">読み込み中…</p>` : insights === null ? `<p class="quiet">関連を読み込めませんでした。</p>` : renderRelated(insights.related)}
    </section>
    <section class="detail-block" aria-labelledby="checkinsTitle">
      <div class="block-head"><h3 id="checkinsTitle">確認の履歴</h3></div>
      ${checkins === null ? `<p class="quiet">確認の履歴を読み込めませんでした。</p>`
        : checkins.length ? `<ul class="checkins">${checkins.map((checkin) => `<li><small>${escapeHtml(checkin.checkedOn)}</small><p>${escapeHtml(checkin.summary)}</p>${checkin.decisions ? `<p class="decided">決めたこと: ${escapeHtml(checkin.decisions)}</p>` : ""}</li>`).join("")}</ul>`
        : `<p class="quiet">まだ確認の記録はありません。</p>`}
    </section>`;
}

const RELATED_LABELS = { inbox: "Inbox", journal: "日記", insight: "示唆", knowledge: "ナレッジ", writing: "Writing" };

function metricValue(metric, week) {
  if (week.value === null) return "—";
  if (metric.metric === "quiz_accuracy") return `${Math.round(week.value)}%`;
  if (metric.metric === "spend") return `¥${Math.round(week.value).toLocaleString("ja-JP")}`;
  return String(Math.round(week.value));
}

/** 積み上げ型の指標（#366）。直近の週を大きく、前の週から並べる。 */
/** @type {typeof import("./coach-view.d.ts").renderMetrics} */
export function renderMetrics(metrics) {
  if (!metrics.length) return `<p class="quiet">指標はまだありません。Claudeとの立ち上げで決めます。</p>`;
  return `<ul class="metrics">${metrics.map((metric) => {
    const weeks = metric.weeks;
    const latest = weeks[weeks.length - 1];
    return `<li><span class="metric-label">${escapeHtml(metric.label)}</span>
      <b>${escapeHtml(latest ? metricValue(metric, latest) : "—")}</b>
      <span class="metric-weeks">${weeks.slice(0, -1).map((week) => `<small title="${escapeHtml(week.weekStart)}の週">${escapeHtml(metricValue(metric, week))}</small>`).join("")}</span></li>`;
  }).join("")}</ul>`;
}

/** Projectに近いInbox・日記・示唆など（#366）。紐づけは会話で提案→承認するので、ここは見せるだけ。 */
/** @type {typeof import("./coach-view.d.ts").renderRelated} */
export function renderRelated(related) {
  if (!related.length) return `<p class="quiet">近いものはまだ見つかっていません。</p>`;
  return `<ul class="related">${related.map((item) => {
    const label = `<small>${escapeHtml(RELATED_LABELS[item.kind] || item.kind)} · 近さ${item.similarity.toFixed(2)}</small>${escapeHtml(item.title)}`;
    return `<li>${item.href ? `<a href="${escapeHtml(item.href)}">${label}</a>` : label}</li>`;
  }).join("")}</ul>`;
}
