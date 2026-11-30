import { escapeHtml } from "./shared/html.js";
import { spendDifference, unclassifiedToShow } from "./home-finance.js";
import { closingView, msUntilClosing } from "./home-closing.js";
import { REUNION_DISMISSED_KEY, reunionVisible, reunionInboxText, renderReunionBody } from "./home-reunion.js";
import { readApiJson } from "./api-client.js";
import { renderJournalTrendHtml, yesterdayMissing } from "./journal-trend.js";
import { createTodayPanel } from "./today-panel.js";
import { renderLearningStages } from "./learning-stages.js";
import { transactionDisplay } from "./transaction-display.js";
import { knowledgeActivity, jstToday, reviewPanel } from "./knowledge-activity.js";
import { HUB_PARTS, partUrl, emptyHub, withLoading, withPart, withPartError, partStatus, hubSource } from "./home-parts.js";
import { createHomeSettings } from "./home-settings-panel.js";
import { skipRequest, restoreRequest, withAdded, withRemoved, inboxMetaLabel } from "./home-inbox.js";
import { createFocusPanel } from "./home-focus.js";

const ids = [
  "sourceBadge", "refreshButton", "quickAddMenu", "dateLabel", "updatedLabel",
  "compassLink", "projectsLink", "financialLink", "knowledgeLink", "compassMeta", "projectsMeta", "writingMeta", "financialMeta", "knowledgeMeta",
  "batchAlert", "batchAlertList", "loadingState", "errorState", "errorMessage", "todayPanel",
  "retryButton", "hubContent", "learningStages", "focusList", "manageFocusButton", "focusModal", "focusModalBackdrop", "closeFocusButton",
  "focusMessage", "focusManageList", "inboxList", "inboxMeta", "writingLink", "expenseList", "journalList", "journalTrend", "journalMissingMeta", "allInboxLink", "allExpensesLink", "allKnowledgeLink",
  "inboxQuickForm", "inboxQuickInput", "inboxQuickSubmit", "inboxQuickError", "knowledgeQueueMeta", "reviewStats", "reviewMessage", "reviewQueueStart", "reviewLogLink",
  "expensesFoldMeta", "knowledgeFoldMeta", "expensesUnclassifiedMeta", "spendCompare", "unclassifiedLink",
  "closingPanel", "closingCount", "closingDone", "closingList", "reunionPanel", "reunionBody", "reunionClose",
  "homeSettingsButton", "homeSettingsModal", "homeSettingsBackdrop", "homeSettingsClose", "homeSettingsMessage", "homeSettingsList",
];

const els = Object.fromEntries(ids.map((id) => [id, document.getElementById(id)]));
const today = createTodayPanel(els.todayPanel);
const focusPanel = createFocusPanel(els, { empty });
const homeSettings = createHomeSettings(els, { onReveal: (revealed) => loadHome(revealed) });


function formatYen(value) {
  if (value === null || value === undefined) return "—";
  return new Intl.NumberFormat("ja-JP", {
    style: "currency",
    currency: "JPY",
    maximumFractionDigits: 0,
  }).format(Number(value) || 0);
}

function formatCount(value) {
  return Number.isFinite(value) ? `${value}件` : "—";
}

function labeledCount(label, value) {
  return Number.isFinite(value) ? `${label} ${value}件` : "—";
}

function formatDate(value, includeTime = false) {
  if (!value) return "日付不明";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "日付不明";
  return new Intl.DateTimeFormat("ja-JP", includeTime
    ? { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }
    : { month: "short", day: "numeric", weekday: "short" }
  ).format(parsed);
}

// 「今日」は端末の時刻帯ではなく、ほかの欄と同じ日本時間で決める。
function setClock() {
  const now = new Date();
  els.dateLabel.textContent = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "long", day: "numeric", weekday: "short" }).format(now);
}

function empty(message) {
  return `<div class="empty"><span>◇</span><p>${escapeHtml(message)}</p></div>`;
}

function renderNavigation(navigation) {
  els.compassLink.href = navigation.compass;
  els.projectsLink.href = navigation.projects || "/projects/";
  els.financialLink.href = navigation.financial;
  els.knowledgeLink.href = navigation.knowledge;
  els.writingLink.href = navigation.writing || "/writing/";
  els.allInboxLink.href = `${navigation.compass || "/compass/"}?view=inbox`;
  els.allExpensesLink.href = navigation.financial;
  els.unclassifiedLink.href = navigation.financial;
  els.allKnowledgeLink.href = navigation.knowledge;
}

/** 問題キューの件数。解ける問題があればKnowledgeから直接復習を始め、なければ通常の入口へ案内する。 */
function renderReview(summary, navigation) {
  const readyDue = summary.reviewReadyDue;
  const activity = knowledgeActivity(summary);
  els.knowledgeLink.href = activity.startReview ? navigation.knowledgeReview : navigation.knowledge;
  els.knowledgeMeta.textContent = activity.label;
  els.knowledgeFoldMeta.textContent = activity.label;
  els.knowledgeLink.title = [
    Number.isFinite(readyDue) ? `すぐ解ける ${readyDue}問` : '復習数を取得できません',
    activity.detail,
    `採点待ち ${formatCount(summary.reviewWaitingGrading)}`,
    `未確認 ${formatCount(summary.reviewUnconfirmed)}`,
    summary.reviewGradingErrors > 0 ? `採点エラー ${summary.reviewGradingErrors}件` : null,
    summary.reviewGenerationHeld > 0 ? `問題を作れず保留 ${summary.reviewGenerationHeld}件` : null,
  ].filter(Boolean).join(" · ");
  // 採点待ち・未確認は、マウスを重ねられない端末でも読めるように見出しにも出す。
  const queue = [
    summary.reviewWaitingGrading > 0 ? `採点待ち ${summary.reviewWaitingGrading}件` : null,
    summary.reviewUnconfirmed > 0 ? `未確認 ${summary.reviewUnconfirmed}件` : null,
  ].filter(Boolean);
  els.knowledgeQueueMeta.hidden = queue.length === 0;
  els.knowledgeQueueMeta.textContent = queue.join(" · ");
  renderReviewPanel(summary, navigation);
}

// 「復習」欄: 問題キューから始めるボタンと、今日の回答数・採点待ち・未確認だけを出す（#341）。
function renderReviewPanel(summary, navigation) {
  const panel = reviewPanel(summary);
  els.reviewStats.innerHTML = panel.stats.map((stat) => `<div data-stat="${stat.key}"><dt>${escapeHtml(stat.label)}</dt><dd>${escapeHtml(stat.value)}</dd></div>`).join("");
  els.reviewMessage.hidden = !panel.message;
  els.reviewMessage.textContent = panel.message || "";
  els.reviewQueueStart.hidden = !panel.startReview;
  els.reviewQueueStart.href = navigation.knowledgeReview;
  els.reviewLogLink.hidden = !panel.showLog;
  els.reviewLogLink.href = navigation.knowledgeLog;
}

/** 確認が必要な項目（復習バッチの異常・採点エラー・問題の生成保留・DB容量の逼迫）。無ければ非表示。取得できない（null）ときも出さない。 */
function renderAlerts(summary) {
  const batch = Array.isArray(summary.reviewBatchAlerts) ? summary.reviewBatchAlerts : [];
  const queue = [
    summary.reviewGradingErrors > 0 ? `採点エラーが${summary.reviewGradingErrors}件あります` : null,
    summary.reviewGenerationHeld > 0 ? `問題を作れず保留になったナレッジが${summary.reviewGenerationHeld}件あります` : null,
  ];
  const messages = [...batch, ...queue, summary.databaseAlert].filter((message) => typeof message === "string" && message);
  els.batchAlert.hidden = messages.length === 0;
  els.batchAlertList.replaceChildren(...messages.map((message) => {
    const item = document.createElement("li");
    item.textContent = message;
    return item;
  }));
}

function renderSummary(summary, navigation) {
  renderReview(summary, navigation);
  renderAlerts(summary);
  els.inboxMeta.textContent = inboxMetaLabel(summary.pendingInbox, summary.untriagedWants);
  // 1行に収まるよう合計だけを出し、内訳はマウスを重ねたときに見せる。
  const compassDetail = Number.isFinite(summary.untriagedWants)
    ? `Inbox ${formatCount(summary.pendingInbox)} · 未整理のWants ${formatCount(summary.untriagedWants)}`
    : `Inbox ${formatCount(summary.pendingInbox)} · Wants ${formatCount(summary.activeWants)}`;
  const untriaged = (summary.pendingInbox ?? 0) + (summary.untriagedWants ?? 0);
  els.compassMeta.textContent = Number.isFinite(summary.pendingInbox) ? `未整理 ${untriaged}件` : "—";
  els.compassLink.title = compassDetail;
  els.projectsMeta.textContent = labeledCount("進行中", summary.activeProjects);
  els.writingMeta.textContent = labeledCount("アイデア", summary.writingIdeas);
  els.financialMeta.textContent = formatYen(summary.currentMonthSpend);
  renderSpend(summary);
}

function renderSpend(summary) {
  const current = summary.currentMonthSpend;
  const difference = spendDifference(current, summary.previousMonthToDateSpend);
  const compare = difference && { ...difference, label: `${difference.sign}${formatYen(Math.abs(difference.diff))}` };
  els.expensesFoldMeta.textContent = !Number.isFinite(current) ? ""
    : compare ? `今月 ${formatYen(current)}（先月同日比 ${compare.label}）` : `今月 ${formatYen(current)}`;
  els.spendCompare.hidden = !Number.isFinite(current);
  els.spendCompare.innerHTML = Number.isFinite(current) ? [
    `<div><dt>今月の支出</dt><dd>${escapeHtml(formatYen(current))}</dd></div>`,
    compare ? `<div><dt>先月の同じ日まで</dt><dd>${escapeHtml(formatYen(summary.previousMonthToDateSpend))}</dd></div>` : "",
    compare ? `<div><dt>差</dt><dd data-trend="${compare.trend}">${escapeHtml(compare.label)}</dd></div>` : "",
  ].join("") : "";
  // 未分類は対処が要る数字なので、畳んだ行にも出す。0件・取得不可なら出さない。
  const unclassified = unclassifiedToShow(summary.unclassifiedExpenses);
  const hasUnclassified = unclassified !== null;
  els.expensesUnclassifiedMeta.hidden = !hasUnclassified;
  els.expensesUnclassifiedMeta.textContent = hasUnclassified ? `未分類 ${unclassified}件` : "";
  els.unclassifiedLink.hidden = !hasUnclassified;
  els.unclassifiedLink.textContent = hasUnclassified ? `未分類の明細 ${unclassified}件を分類する →` : "";
}

function renderExpenses(items, available = true) {
  if (!available) {
    els.expenseList.innerHTML = empty("家計簿を取得できませんでした");
    return;
  }
  if (!items.length) {
    els.expenseList.innerHTML = empty("家計簿レコードはまだありません");
    return;
  }
  els.expenseList.innerHTML = items.map((item) => {
    const display = transactionDisplay(item);
    return `
    <div class="record-row">
      <span class="record-date">${escapeHtml(formatDate(item.transactionDate))}</span>
      <div><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.category)}${item.payer ? ` · ${escapeHtml(item.payer)}` : ""}</small></div>
      <span class="transaction-money" data-kind="${display.kind}"><small>${display.label}</small><b>${escapeHtml(formatYen(display.amount))}</b></span>
    </div>
  `; }).join("");
}

function renderInbox(items, available = true) {
  if (!available) {
    els.inboxList.innerHTML = empty("Inboxを取得できませんでした");
    return;
  }
  if (!items.length) {
    // 見出しの「未整理のInboxなし」で足りるので、空の一覧は高さを取らない。
    els.inboxList.innerHTML = "";
    return;
  }
  els.inboxList.innerHTML = items.map((item, index) => {
    const age = Number.isFinite(item.ageDays) ? ` · ${item.ageDays}日経過` : "";
    const skip = Number.isSafeInteger(item.id)
      ? `<button class="inbox-skip" type="button" data-inbox-skip="${item.id}" aria-label="「${escapeHtml(item.content)}」を見送る">見送る</button>` : "";
    return `
    <div class="inbox-card">
      <span>${String(index + 1).padStart(2, "0")}</span>
      <a class="inbox-card-link" href="${escapeHtml(item.url || "/compass/?view=inbox")}"><span class="inbox-state">未整理</span><strong>${escapeHtml(item.content)}</strong><small>${escapeHtml(formatDate(item.createdAt))} 登録${age}</small></a>
      ${skip}
    </div>
  `; }).join("");
}

// ホームからの追加・見送り。件数と一覧は手元で先に直し、見送りのあとは裏で取り直して次の1件を補う。
let inboxState = { pending: NaN, items: [] };
// 届いたまとまりを合わせたホームの状態（#334）。まとまりごとに別々に読み、届いた順に描く。
let hub = emptyHub();
let todayStatus = null;

// 「今日の締め」（#337）。夕方以降だけ、今日やり残した記録を短い一覧で出す。0件の行は出さない。
function renderClosing() {
  // 読み込み中のまとまりがあるうちは、残りを数え切れないので出さない。
  const settled = HUB_PARTS.every((part) => partStatus(hub, part) !== "loading");
  const journalTrend = hub.availability.journalTrend !== false ? hub.lists.journalTrend ?? null : null;
  const view = closingView({ summary: settled ? hub.summary : null, journalTrend, today: todayStatus, navigation: hub.navigation });
  els.closingPanel.hidden = !view.show;
  if (!view.show) return;
  els.closingCount.hidden = view.completed === null;
  els.closingCount.textContent = view.completed === null ? "" : `今日 ${view.completed}件完了`;
  els.closingDone.hidden = !view.done;
  els.closingList.innerHTML = view.rows.map((row) => row.href
    ? `<li><a href="${escapeHtml(row.href)}">${escapeHtml(row.label)}<span aria-hidden="true">→</span></a></li>`
    : `<li><span>${escapeHtml(row.label)}</span></li>`).join("");
}
document.addEventListener("hub:today-change", (event) => {
  todayStatus = event.detail;
  renderClosing();
});
function scheduleClosing() {
  const wait = msUntilClosing();
  if (wait > 0) window.setTimeout(() => { renderClosing(); }, wait + 1000);
}
scheduleClosing();

function renderInboxState() {
  if (partStatus(hub, "local") !== "ready") return;
  hub = { ...hub, summary: { ...hub.summary, pendingInbox: inboxState.pending } };
  renderSummary(hub.summary, hub.navigation);
  renderClosing();
  els.learningStages.innerHTML = renderLearningStages(hub.summary, hub.availability);
  renderInbox(inboxState.items, true);
}

async function inboxApi(method, action, body) {
  const response = await fetch("/api/inbox", {
    method,
    credentials: "same-origin",
    headers: { Accept: "application/json", "Content-Type": "application/json", "X-Dashboard-Action": action },
    body: JSON.stringify(body),
  });
  const payload = await readApiJson(response);
  if (!response.ok) throw new Error(payload.error || "Inboxを保存できませんでした。");
  return payload;
}

function shortTitle(content) {
  const line = String(content).split("\n")[0];
  return line.length > 24 ? `${line.slice(0, 24)}…` : line;
}

async function addInbox() {
  const content = els.inboxQuickInput.value.trim();
  if (!content) return;
  els.inboxQuickSubmit.disabled = true;
  els.inboxQuickError.hidden = true;
  try {
    const row = await inboxApi("POST", "inbox-create", { content });
    els.inboxQuickInput.value = "";
    if (Number.isFinite(inboxState.pending) && Number.isSafeInteger(row.id)) {
      inboxState = withAdded(inboxState, row);
      renderInboxState();
    }
    today.notify("Inboxに追加しました");
  } catch (error) {
    // 入力は消さずに残す。
    els.inboxQuickError.textContent = error instanceof Error ? error.message : "Inboxを保存できませんでした。";
    els.inboxQuickError.hidden = false;
  } finally {
    els.inboxQuickSubmit.disabled = false;
    els.inboxQuickInput.focus();
  }
}

async function skipInbox(id, button) {
  const item = inboxState.items.find((candidate) => candidate.id === id);
  if (!item) return;
  button.disabled = true;
  try {
    await inboxApi("PATCH", "inbox-update", skipRequest(item));
    inboxState = withRemoved(inboxState, id);
    renderInboxState();
    void loadHub({ silent: true, parts: ["local"] });
    today.notify(`「${shortTitle(item.content)}」を見送りにしました`, async () => {
      await inboxApi("PATCH", "inbox-update", restoreRequest(item));
      await loadHub({ silent: true, parts: ["local"] });
      return "Inboxへ戻しました";
    });
  } catch (error) {
    button.disabled = false;
    today.notify(error instanceof Error ? error.message : "Inboxを更新できませんでした。");
  }
}

function moodLabel(value) {
  return ({ "-2": "かなり低い", "-1": "低い", "0": "普通", "1": "良い", "2": "とても良い" })[String(value)] || "記録なし";
}

function renderJournalTags(entry) {
  const tags = [
    ...(entry.themes || []).map((value) => ({ kind: "テーマ", value })),
    ...(entry.emotions || []).map((value) => ({ kind: "感情", value })),
    ...(entry.entities || []).map((value) => ({ kind: "関連", value })),
    ...(entry.categories || []).map((value) => ({ kind: "分類", value })),
  ];
  if (!tags.length) return "";
  return `<div class="journal-tags">${tags.map((tag) => `<span title="${escapeHtml(tag.kind)}">${escapeHtml(tag.value)}</span>`).join("")}</div>`;
}

function renderJournal(items, available = true) {
  if (!available) {
    els.journalList.innerHTML = empty("Journalを取得できませんでした");
    return;
  }
  // 基準日以前のJournalが無い期間はカードを出さない（空のカードで場所を取らない）。
  const found = (items || []).filter((item) => item.entry);
  if (!found.length) {
    els.journalList.innerHTML = empty(items?.length ? "この期間のJournalはありません" : "表示する基準日がありません");
    return;
  }
  els.journalList.innerHTML = found.map((item) => {
    const entry = item.entry;
    const difference = entry.daysBeforeTarget === 0 ? "基準日と一致" : `基準日の${entry.daysBeforeTarget}日前`;
    const emotion = entry.emotionSummary
      ? `<div class="journal-detail-row"><dt>感情</dt><dd>${escapeHtml(entry.emotionSummary)}</dd></div>`
      : "";
    const sourcePageUrls = entry.sourcePageUrls || [];
    const sources = sourcePageUrls.length
      ? `<div class="journal-sources">${sourcePageUrls.map((url, index) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Notion原文${sourcePageUrls.length > 1 ? ` ${index + 1}` : ""} ↗</a>`).join("")}</div>`
      : `<p class="journal-no-source">Notion原文リンクなし</p>`;
    return `<details class="journal-card">
      <summary>
        <span class="journal-period"><strong>${escapeHtml(item.label)}</strong><small>基準日 ${escapeHtml(formatDate(item.targetDate))}</small></span>
        <span class="journal-actual"><b>${escapeHtml(formatDate(entry.entryDate))}</b><small>${escapeHtml(difference)}</small></span>
        <span class="journal-excerpt">${escapeHtml(entry.summary)}</span>
        <span class="journal-toggle" aria-hidden="true">＋</span>
      </summary>
      <div class="journal-detail">
        <dl>
          <div class="journal-detail-row"><dt>要約</dt><dd>${escapeHtml(entry.summary)}</dd></div>
          ${emotion}
          <div class="journal-detail-row"><dt>気分</dt><dd>${escapeHtml(moodLabel(entry.mood))}</dd></div>
        </dl>
        ${renderJournalTags(entry)}
        ${sources}
      </div>
    </details>`;
  }).join("");
}

function renderJournalTrend(trend, available = true) {
  els.journalTrend.innerHTML = renderJournalTrendHtml(trend, available);
  // 昨日の日記が無いときだけ、畳んだ行で知らせる。日記はNotion・会話側で書き、Hubからは書かない。
  els.journalMissingMeta.hidden = !(available && yesterdayMissing(trend));
}

// たまに見る欄は畳んでおき、開いた欄だけをこの端末に覚える（中身は保存しない）。
const FOLD_STORAGE_KEY = "hub-home-open";

function readOpenFolds() {
  try {
    const value = JSON.parse(window.localStorage.getItem(FOLD_STORAGE_KEY) || "[]");
    return Array.isArray(value) ? value.filter((key) => typeof key === "string") : [];
  } catch {
    return [];
  }
}

function setupFolds() {
  const open = readOpenFolds();
  const folds = [...document.querySelectorAll("details[data-fold]")];
  for (const fold of folds) {
    fold.open = open.includes(fold.dataset.fold);
    fold.addEventListener("toggle", () => {
      const keys = folds.filter((node) => node.open).map((node) => node.dataset.fold);
      try {
        window.localStorage.setItem(FOLD_STORAGE_KEY, JSON.stringify(keys));
      } catch {
        // 保存できない環境では、開閉はこのページを開いている間だけ保たれる。
      }
    });
  }
}

function renderSource() {
  const source = hubSource(hub);
  if (source.state === "loading") return;
  const hasError = source.state === "error";
  const partial = source.state === "partial";
  els.sourceBadge.className = `source-badge ${hasError ? "error" : partial ? "partial" : "live"}`;
  els.sourceBadge.querySelector("span").textContent = hasError ? "接続エラー" : partial ? "一部取得不可" : "LIVE";
  if (!hasError && source.fetchedAt) els.updatedLabel.textContent = `${formatDate(source.fetchedAt, true)} 更新${partial ? " · 一部取得不可" : ""}`;
}

/** まとまりがまだ届いていない・読めなかった欄に出す中身。読めなかったときは、その欄だけを読み直せる。 */
function panelState(part, label) {
  const status = partStatus(hub, part);
  if (status === "loading") return `<div class="panel-state" role="status"><span class="spinner" aria-hidden="true"></span><p>${escapeHtml(label)}を読み込んでいます</p></div>`;
  if (status === "error") {
    const message = hub.parts[part]?.message || `${label}を読み込めませんでした。`;
    return `<div class="panel-state error" role="alert"><p>${escapeHtml(message)}</p><button type="button" data-hub-retry="${escapeHtml(part)}">再試行</button></div>`;
  }
  return null;
}

/** 届いているまとまりの分だけ描き、ほかの欄は読み込み中か失敗の表示にする。 */
function renderHome() {
  const { summary, availability, lists, navigation } = hub;
  if (navigation) {
    renderNavigation(navigation);
    today.setNavigation(navigation);
    renderSummary(summary, navigation);
  }
  els.learningStages.innerHTML = renderLearningStages(summary, availability);
  const local = panelState("local", "Focus・Inbox");
  if (local) {
    els.focusList.innerHTML = local;
    els.manageFocusButton.disabled = true;
    els.inboxList.innerHTML = local;
  } else {
    focusPanel.render(lists.focus || [], availability.focus);
    renderInbox(lists.inbox || [], availability.inbox);
  }
  const finance = panelState("finance", "家計簿");
  if (finance) els.expenseList.innerHTML = finance;
  else renderExpenses(lists.recentExpenses || [], availability.expenses);
  const knowledge = panelState("knowledge", "復習");
  if (knowledge) {
    els.reviewStats.innerHTML = "";
    els.reviewMessage.hidden = false;
    els.reviewMessage.innerHTML = knowledge;
  }
  const journal = panelState("journal", "Journal");
  if (journal) {
    els.journalList.innerHTML = journal;
    els.journalTrend.innerHTML = "";
    els.journalMissingMeta.hidden = true;
  } else {
    renderJournal(lists.journalMoments, availability.journal);
    renderJournalTrend(lists.journalTrend, availability.journalTrend !== false);
  }
  renderClosing();
  renderSource();
}

function showHubContent() {
  els.loadingState.hidden = true;
  els.hubContent.hidden = false;
  hubHasData = true;
}

let hubLoadGeneration = 0;
let hubHasData = false;
/** まとまりごとの読み込み。新しく読み始めたら、同じまとまりの古い読み込みは止めて結果も捨てる。 */
const partLoads = {};

/** まとまり1つを読む。読めたら true、読めなかったら false、より新しい読み込みに替わったら null。 */
async function loadPart(part) {
  partLoads[part]?.abort();
  const controller = new AbortController();
  partLoads[part] = controller;
  const current = () => partLoads[part] === controller;
  try {
    const response = await fetch(partUrl(part, homeSettings.hidden()), { signal: controller.signal, headers: { Accept: "application/json" }, cache: "no-store" });
    const payload = await readApiJson(response);
    if (!current()) return null;
    if (!response.ok) throw new Error(payload.error?.message || "データを読み込めませんでした。");
    hub = withPart(hub, part, payload);
    if (part === "local") inboxState = { pending: payload.summary?.pendingInbox ?? NaN, items: payload.inbox || [] };
    showHubContent();
    return true;
  } catch (error) {
    if (!current()) return null;
    hub = withPartError(hub, part, error instanceof Error ? error.message : "データを読み込めませんでした。");
    return false;
  } finally {
    if (current()) {
      delete partLoads[part];
      if (hubHasData) renderHome();
    }
  }
}

/**
 * ホームのデータを、取得元のまとまりごとに並べて読む。遅いまとまりはほかの欄を待たせない。
 * silent: 表示中の内容を残したまま裏で取り直す（読み込み中の表示を出さない）。parts: 読み直すまとまり。
 */
async function loadHub({ silent = false, parts = HUB_PARTS } = {}) {
  const generation = ++hubLoadGeneration;
  els.refreshButton.disabled = true;
  els.loadingState.hidden = silent && hubHasData;
  els.errorState.hidden = true;
  els.hubContent.hidden = !hubHasData;
  hub = withLoading(hub, parts);
  if (hubHasData) renderHome();
  const results = await Promise.all(parts.map((part) => loadPart(part)));
  if (generation !== hubLoadGeneration) return;
  els.refreshButton.disabled = false;
  els.loadingState.hidden = true;
  // どのまとまりも読めず、表示できる内容がないときだけ、全体の失敗として出す。
  if (!hubHasData && results.every((result) => result === false)) {
    renderSource();
    els.errorMessage.textContent = parts.map((part) => hub.parts[part]?.message).find(Boolean) || "データを読み込めませんでした。";
    els.errorState.hidden = false;
  }
}

async function retryPart(part) {
  hub = withLoading(hub, [part]);
  renderHome();
  await loadPart(part);
}

// 今日の再会（#361）。ほかの欄とは別に取り、待たせない。対象がない日・閉じた日は欄ごと出さない。
let reunion = null;
function reunionDismissedOn() {
  try { return window.localStorage.getItem(REUNION_DISMISSED_KEY); } catch { return null; }
}
function renderReunion() {
  const show = reunionVisible(reunion, reunionDismissedOn());
  els.reunionPanel.hidden = !show;
  els.reunionBody.innerHTML = show ? renderReunionBody(reunion.item) : "";
}
async function loadReunion() {
  try {
    const response = await fetch("/api/home-reunion", { headers: { Accept: "application/json" }, cache: "no-store" });
    const payload = await readApiJson(response);
    reunion = response.ok ? payload : null;
  } catch {
    reunion = null;
  }
  renderReunion();
}
els.reunionClose.addEventListener("click", () => {
  try { if (reunion?.today) window.localStorage.setItem(REUNION_DISMISSED_KEY, reunion.today); } catch { /* 閉じるのはこの画面だけでもよい */ }
  renderReunion();
});
els.reunionBody.addEventListener("click", async (event) => {
  const button = event.target instanceof Element ? event.target.closest("[data-reunion-inbox]") : null;
  if (!button || !reunion?.item) return;
  button.disabled = true;
  try {
    const row = await inboxApi("POST", "inbox-create", { content: reunionInboxText(reunion.item) });
    if (Number.isFinite(inboxState.pending) && Number.isSafeInteger(row.id)) {
      inboxState = withAdded(inboxState, row);
      renderInboxState();
    }
    today.notify("Inboxに入れました。Inboxで執筆・問いに振り分けられます");
  } catch (error) {
    today.notify(error instanceof Error ? error.message : "Inboxに入れられませんでした。");
    button.disabled = false;
  }
});

/** 表示している欄のデータを読む。revealed を渡すと、新しく表示した欄の分だけ裏で取り直す。 */
function loadHome(revealed = null) {
  if (!homeSettings.hidden().includes("today") && (!revealed || revealed.includes("today"))) void today.load();
  if (!homeSettings.hidden().includes("reunion") && (!revealed || revealed.includes("reunion"))) void loadReunion();
  if (!revealed) void loadHub();
  else if (revealed.some((key) => key !== "today")) void loadHub({ silent: true });
}

// A sleeping tab must never label yesterday's answers as today's achievements.
let displayedDay = jstToday();
function refreshJstDay() {
  if (displayedDay === jstToday()) return;
  displayedDay = jstToday();
  setClock();
  if (hub.navigation) renderReview(hub.summary, hub.navigation);
  // 日付が変わったら昨日の締めは消し、翌日の夕方にまた出す。
  todayStatus = null;
  renderClosing();
  scheduleClosing();
  loadHome();
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshJstDay(); });
function scheduleJstMidnight() {
  const next = Date.parse(`${jstToday()}T00:00:00+09:00`) + 86400000;
  window.setTimeout(() => { refreshJstDay(); scheduleJstMidnight(); }, Math.max(1000, next - Date.now()));
}
scheduleJstMidnight();

els.refreshButton.addEventListener("click", () => loadHome());
els.retryButton.addEventListener("click", () => loadHub());
els.hubContent.addEventListener("click", (event) => {
  const button = event.target instanceof Element ? event.target.closest("[data-hub-retry]") : null;
  if (button) void retryPart(button.dataset.hubRetry);
});
els.inboxQuickForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void addInbox();
});
els.inboxList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-inbox-skip]");
  if (button && !button.disabled) void skipInbox(Number(button.dataset.inboxSkip), button);
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || today.isOpen()) return;
  if (els.quickAddMenu.open) {
    els.quickAddMenu.removeAttribute("open");
    els.quickAddMenu.querySelector("summary").focus();
  } else if (homeSettings.isOpen()) homeSettings.close();
  else if (focusPanel.isOpen()) focusPanel.close();
});
document.addEventListener("click", (event) => {
  if (!els.quickAddMenu.contains(event.target)) els.quickAddMenu.removeAttribute("open");
});
setClock();
setupFolds();
// この端末に前回の設定があれば、それを使ってすぐ読み始める。なければ設定を先に読み、非表示の欄は読まない。
if ("homeReady" in document.documentElement.dataset) {
  loadHome();
  void homeSettings.load().then((revealed) => { if (revealed.length) loadHome(revealed); });
} else {
  void homeSettings.load().then(() => loadHome());
}

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js");
  });
}
