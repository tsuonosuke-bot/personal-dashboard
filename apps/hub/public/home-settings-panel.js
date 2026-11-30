import { escapeHtml } from "./shared/html.js";
import { readApiJson } from "./api-client.js";
import { HOME_HIDDEN_KEY, parseHidden, revealedSections } from "./home-sections.js";

// ホームの表示設定。非表示の欄の名前をSupabaseに保存し、全端末で共通にする。
// 欄の一覧と名前は index.html の data-home-section / data-home-label から読む。
// 前回の設定は home-boot.js が描画前に当てているので、ここではその続きから始める。
/**
 * ホームの表示設定（⚙のダイアログ）。非表示の欄の名前を持ち、保存・読み込み・描画前の反映を行う。
 * @param {Record<string, any>} els ホームの要素（homeSettingsButton・homeSettingsModal・homeSettingsList など）
 * @param {{ onReveal: (revealed: string[]) => void }} callbacks 非表示から表示に変えた欄があれば、その欄のデータを読み直す
 */
export function createHomeSettings(els, { onReveal }) {
  let hiddenSections = parseHidden(document.documentElement.dataset.homeHidden);

  function homeSections() {
    const seen = new Map();
    document.querySelectorAll("[data-home-section]").forEach((node) => {
      if (!seen.has(node.dataset.homeSection))
        seen.set(node.dataset.homeSection, node.dataset.homeLabel || node.dataset.homeSection);
    });
    return [...seen];
  }

  function applyHomeSections() {
    const root = document.documentElement;
    root.dataset.homeHidden = hiddenSections.join(" ");
    root.dataset.homeReady = "";
    try {
      window.localStorage.setItem(HOME_HIDDEN_KEY, JSON.stringify(hiddenSections));
    } catch {
      // 保存できない端末では、次に開いたときも設定の取得を待つ。
    }
  }

  function renderHomeSettings() {
    els.homeSettingsList.innerHTML = homeSections()
      .map(
        ([key, label]) =>
          `<label class="home-settings-row"><input type="checkbox" data-home-key="${escapeHtml(key)}"${hiddenSections.includes(key) ? "" : " checked"} /><span>${escapeHtml(label)}</span></label>`,
      )
      .join("");
  }

  function setHomeSettingsMessage(text = "", isError = false) {
    els.homeSettingsMessage.hidden = !text;
    els.homeSettingsMessage.textContent = text;
    els.homeSettingsMessage.classList.toggle("error", isError);
  }

  /** 保存済みの設定を読んで当てる。非表示から表示に変わった欄を返す。 */
  async function loadHomeSettings() {
    try {
      const response = await fetch("/api/home-settings", {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      const payload = await readApiJson(response);
      if (response.ok && Array.isArray(payload.hidden)) {
        const previous = hiddenSections;
        hiddenSections = payload.hidden;
        applyHomeSections();
        return revealedSections(previous, hiddenSections);
      }
    } catch {
      // 設定を読めなくても、手元の設定（なければ全部表示）のまま続ける。
    }
    document.documentElement.dataset.homeReady = "";
    return [];
  }

  async function saveHomeSettings(next) {
    const previous = hiddenSections;
    hiddenSections = next;
    applyHomeSections();
    onReveal(revealedSections(previous, next));
    setHomeSettingsMessage();
    try {
      const response = await fetch("/api/home-settings", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "X-Dashboard-Action": "home-settings-update",
        },
        body: JSON.stringify({ hidden: next }),
      });
      const payload = await readApiJson(response);
      if (!response.ok) throw new Error(payload.error || "保存できませんでした。");
    } catch (error) {
      hiddenSections = previous;
      applyHomeSections();
      renderHomeSettings();
      setHomeSettingsMessage(
        error instanceof Error ? error.message : "保存できませんでした。",
        true,
      );
    }
  }

  function toggleHomeSettings(open) {
    els.homeSettingsModal.hidden = !open;
    if (open) {
      setHomeSettingsMessage();
      renderHomeSettings();
      els.homeSettingsList.querySelector("input")?.focus();
    } else {
      els.homeSettingsButton.focus();
    }
  }
  els.homeSettingsButton.addEventListener("click", () => toggleHomeSettings(true));
  els.homeSettingsClose.addEventListener("click", () => toggleHomeSettings(false));
  els.homeSettingsBackdrop.addEventListener("click", () => toggleHomeSettings(false));
  els.homeSettingsList.addEventListener("change", () => {
    const hidden = [...els.homeSettingsList.querySelectorAll("input[data-home-key]")]
      .filter((input) => !input.checked)
      .map((input) => input.dataset.homeKey);
    void saveHomeSettings(hidden);
  });

  return {
    hidden: () => hiddenSections,
    load: loadHomeSettings,
    isOpen: () => !els.homeSettingsModal.hidden,
    close: () => toggleHomeSettings(false),
  };
}
