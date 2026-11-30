import { escapeHtml } from "./shared/html.js";
import { readApiJson } from "./api-client.js";

/** ホームに出せるFocusの上限。サーバーの FOCUS_LIMIT と同じ。 */
const FOCUS_BOARD_LIMIT = 5;

/**
 * ホームのFocus欄と、Focus管理のダイアログ（編集・並べ替え・表示の切り替え・入れ替え）。
 * 一覧の描画は Hub の読み込みから render で受け取り、管理ダイアログは /api/focus を直接読む。
 * @param {Record<string, any>} els ホームの要素（focusList・manageFocusButton・focusModal など）
 * @param {{ empty: (message: string) => string }} helpers
 */
export function createFocusPanel(els, { empty }) {
  let focusItems = [];
  let focusReturnTarget = null;

  function renderFocus(items, available = true) {
    els.manageFocusButton.disabled = !available;
    if (!available) {
      els.focusList.innerHTML = empty("Focusを取得できませんでした");
      return;
    }
    if (!items.length) {
      els.focusList.innerHTML = `<div class="focus-empty"><span>◇</span><p>今のFocusはまだありません</p><a href="/compass/">Wantから追加する →</a></div>`;
      return;
    }
    els.focusList.innerHTML = items
      .slice(0, 5)
      .map(
        (item, index) => `
      <button class="focus-card" type="button" data-focus-open="${item.id}" aria-label="${escapeHtml(item.content)}を編集">
        <span class="focus-number">${String(index + 1).padStart(2, "0")}</span>
        <strong>${escapeHtml(item.content)}</strong>
        ${item.note ? `<small>${escapeHtml(item.note)}</small>` : ""}
      </button>
    `,
      )
      .join("");
  }

  function setFocusMessage(message = "", isError = false) {
    els.focusMessage.hidden = !message;
    els.focusMessage.className = `focus-message${isError ? " error" : ""}`;
    els.focusMessage.textContent = message;
  }

  function focusSnapshot(item) {
    return {
      content: item.content,
      note: item.note,
      status: item.status,
      sortOrder: item.sortOrder,
    };
  }

  function renderFocusManagement() {
    if (!focusItems.length) {
      els.focusManageList.innerHTML = empty("Focusはまだありません");
      return;
    }
    const activeItems = focusItems.filter((item) => item.status === "active");
    els.focusManageList.innerHTML = focusItems
      .map((item) => {
        const activeIndex = activeItems.findIndex((active) => active.id === item.id);
        const active = item.status === "active";
        return `<form class="focus-editor${active ? "" : " archived"}" data-focus-id="${item.id}">
        <div class="focus-editor-top">
          <span class="focus-status ${active ? "active" : "archived"}">${active ? `表示中 ${activeIndex + 1}/${activeItems.length}` : "表示解除中"}</span>
          ${
            active
              ? `<div class="focus-order-actions">
            <button type="button" data-focus-action="up" ${activeIndex === 0 ? "disabled" : ""} aria-label="上へ移動">↑</button>
            <button type="button" data-focus-action="down" ${activeIndex === activeItems.length - 1 ? "disabled" : ""} aria-label="下へ移動">↓</button>
          </div>`
              : ""
          }
        </div>
        <label><span>言葉</span><input name="content" maxlength="240" required value="${escapeHtml(item.content)}"></label>
        <label><span>補足</span><textarea name="note" maxlength="2000" rows="2" placeholder="なぜ残したいか（任意）">${escapeHtml(item.note || "")}</textarea></label>
        <div class="focus-editor-actions">
          <button class="focus-save" type="submit">保存</button>
          ${
            active || activeItems.length < FOCUS_BOARD_LIMIT
              ? `<button class="focus-toggle" type="button" data-focus-action="${active ? "archive" : "activate"}">${active ? "表示から外す" : "再び表示"}</button>`
              : `<button class="focus-toggle" type="button" data-focus-action="swap">入れ替えて表示</button>`
          }
        </div>
        ${
          !active && activeItems.length >= FOCUS_BOARD_LIMIT
            ? `<label class="focus-swap-field"><span>入れ替える表示中Focus</span><select name="swapTarget">
          ${activeItems.map((target, index) => `<option value="${target.id}"${index === activeItems.length - 1 ? " selected" : ""}>${String(index + 1).padStart(2, "0")} ${escapeHtml(target.content)}</option>`).join("")}
        </select></label>`
            : ""
        }
      </form>`;
      })
      .join("");
  }

  async function focusApi(action, body) {
    const response = await fetch("/api/focus", {
      method: "PATCH",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-Dashboard-Action": action,
      },
      body: JSON.stringify(body),
    });
    const payload = await readApiJson(response);
    if (!response.ok) throw new Error(payload.error || "Focusを更新できませんでした。");
    return payload;
  }

  async function loadFocusManagement(successMessage = "") {
    els.focusManageList.innerHTML = `<div class="focus-loading"><span class="spinner"></span><p>Focusを読み込んでいます</p></div>`;
    const response = await fetch("/api/focus", {
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    const payload = await readApiJson(response);
    if (!response.ok) throw new Error(payload.error || "Focusを読み込めませんでした。");
    focusItems = Array.isArray(payload.items) ? payload.items : [];
    renderFocusManagement();
    renderFocus(
      focusItems.filter((item) => item.status === "active"),
      true,
    );
    setFocusMessage(successMessage);
  }

  async function openFocusModal(selectedId = null) {
    focusReturnTarget = document.activeElement;
    els.focusModal.hidden = false;
    document.body.classList.add("modal-open");
    setFocusMessage();
    try {
      await loadFocusManagement();
      const selected = selectedId
        ? els.focusManageList.querySelector(`[data-focus-id="${selectedId}"] input`)
        : null;
      (selected || els.closeFocusButton).focus();
    } catch (error) {
      els.focusManageList.innerHTML = empty("Focusを読み込めませんでした");
      setFocusMessage(
        error instanceof Error ? error.message : "Focusを読み込めませんでした。",
        true,
      );
      els.closeFocusButton.focus();
    }
  }

  function closeFocusModal() {
    els.focusModal.hidden = true;
    document.body.classList.remove("modal-open");
    if (focusReturnTarget instanceof HTMLElement) focusReturnTarget.focus();
    focusReturnTarget = null;
  }

  function formValues(form) {
    return {
      content: form.elements.content.value,
      note: form.elements.note.value.trim() || null,
    };
  }

  async function saveFocusForm(form, nextStatus) {
    const id = Number(form.dataset.focusId);
    const item = focusItems.find((candidate) => candidate.id === id);
    if (!item) throw new Error("Focusの最新状態を確認できませんでした。");
    const values = formValues(form);
    await focusApi("focus-update", {
      id,
      content: values.content,
      note: values.note,
      status: nextStatus || item.status,
      original: focusSnapshot(item),
    });
  }

  async function reorderFocus(itemId, direction) {
    const originalIds = focusItems
      .filter((item) => item.status === "active")
      .map((item) => item.id);
    const index = originalIds.indexOf(itemId);
    const destination = direction === "up" ? index - 1 : index + 1;
    if (index < 0 || destination < 0 || destination >= originalIds.length) return;
    const ids = [...originalIds];
    [ids[index], ids[destination]] = [ids[destination], ids[index]];
    await focusApi("focus-reorder", { ids, originalIds });
  }

  els.manageFocusButton.addEventListener("click", () => openFocusModal());
  els.focusList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-focus-open]");
    if (button) openFocusModal(Number(button.dataset.focusOpen));
  });
  els.closeFocusButton.addEventListener("click", closeFocusModal);
  els.focusModalBackdrop.addEventListener("click", closeFocusModal);
  els.focusManageList.addEventListener("submit", async (event) => {
    const form = event.target.closest(".focus-editor");
    if (!form) return;
    event.preventDefault();
    setFocusMessage();
    form.querySelectorAll("button, input, textarea").forEach((control) => {
      control.disabled = true;
    });
    try {
      await saveFocusForm(form);
      await loadFocusManagement("保存しました。");
    } catch (error) {
      setFocusMessage(
        error instanceof Error ? error.message : "Focusを更新できませんでした。",
        true,
      );
      form.querySelectorAll("button, input, textarea").forEach((control) => {
        control.disabled = false;
      });
    }
  });
  els.focusManageList.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-focus-action]");
    const form = button?.closest(".focus-editor");
    if (!button || !form) return;
    const action = button.dataset.focusAction;
    const id = Number(form.dataset.focusId);
    setFocusMessage();
    button.disabled = true;
    try {
      if (action === "up" || action === "down") {
        await reorderFocus(id, action);
        await loadFocusManagement("並び順を更新しました。");
      } else if (action === "swap") {
        const archiveId = Number(form.elements.swapTarget?.value);
        if (!archiveId) throw new Error("入れ替える表示中Focusを選んでください。");
        await focusApi("focus-swap", { activateId: id, archiveId });
        await loadFocusManagement("入れ替えて表示しました。外したFocusは表示解除中に残ります。");
      } else {
        await saveFocusForm(form, action === "activate" ? "active" : "archived");
        await loadFocusManagement(
          action === "activate" ? "Focusに再表示しました。" : "表示から外しました。",
        );
      }
    } catch (error) {
      setFocusMessage(
        error instanceof Error ? error.message : "Focusを更新できませんでした。",
        true,
      );
      button.disabled = false;
    }
  });

  return {
    render: renderFocus,
    isOpen: () => !els.focusModal.hidden,
    close: closeFocusModal,
  };
}
