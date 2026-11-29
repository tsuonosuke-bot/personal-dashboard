// ホームの「今日の再会」（#361）のうち、DOMに触れない部分。選び方はDB関数 home_reunion が持つ。
import { escapeHtml } from "./shared/html.js";

export const REUNION_DISMISSED_KEY = "hub-reunion-dismissed";
const KIND_LABELS = { knowledge: "ナレッジ", insight: "示唆", journal: "日記" };

/** @type {typeof import("./home-reunion.d.ts").reunionVisible} */
export function reunionVisible(payload, dismissedOn) {
  return Boolean(payload?.item) && payload.today !== dismissedOn;
}

/** @type {typeof import("./home-reunion.d.ts").reunionInboxText} */
export function reunionInboxText(item) {
  return `再会: ${item.title}\n${item.reason}（${KIND_LABELS[item.kind] || item.kind}）`;
}

/** @type {typeof import("./home-reunion.d.ts").renderReunionBody} */
export function renderReunionBody(item) {
  const open = item.href
    ? `<a class="reunion-action" href="${escapeHtml(item.href)}">${item.kind === "knowledge" ? "カードを開いて示唆を足す" : "元のカードを開く"}</a>`
    : "";
  return `<p class="reunion-reason">${escapeHtml(item.reason)}</p>
    <p class="reunion-title"><small>${escapeHtml(KIND_LABELS[item.kind] || item.kind)}</small>${escapeHtml(item.title)}</p>
    ${item.body ? `<p class="reunion-text">${escapeHtml(item.body)}</p>` : ""}
    <div class="reunion-actions">${open}<button class="reunion-action" type="button" data-reunion-inbox>Inboxに入れる（Writing・問いへ）</button></div>`;
}
