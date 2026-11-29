// Projects画面（#365）。計画は会話（project-coach）で作り、ここでは確かめることと印を付けることだけを行う。
// 一覧は /projects/、1つのProjectは /projects/?id=<id>。書き込みは既存のAPIを使い、競合確認の値はそのまま送る。
import { projectRequest } from "./projects/api.js";
import { escapeHtml } from "./shared/html.js";
import { completionPlan, renderProjectDetail, renderProjectRow } from "./projects/coach-view.js";

const $ = (id) => document.getElementById(id);
const els = {
  sourceBadge: $("sourceBadge"), refreshButton: $("refreshButton"), addProjectButton: $("addProjectButton"),
  loadingState: $("loadingState"), errorState: $("errorState"), errorMessage: $("errorMessage"), retryButton: $("retryButton"),
  listSection: $("listSection"), listCount: $("listCount"), projectList: $("projectList"),
  detailSection: $("detailSection"), detailTitle: $("detailTitle"), detailBody: $("detailBody"),
  projectModal: $("projectModal"), projectBackdrop: $("projectBackdrop"), projectClose: $("projectClose"), projectCancel: $("projectCancel"),
  projectEditorTitle: $("projectEditorTitle"), projectForm: $("projectForm"), projectSave: $("projectSave"), projectFormError: $("projectFormError"),
  titleInput: $("projectTitleInput"), outcomeInput: $("projectOutcomeInput"), whyInput: $("projectWhyInput"),
  kindInput: $("projectKindInput"), targetInput: $("projectTargetInput"), nextActionInput: $("projectNextActionInput"),
  toast: $("toast"),
};

const state = { projects: [], project: null, checkins: [], insights: undefined, editing: null, busy: false };
const projectId = (() => {
  const raw = new URLSearchParams(window.location.search).get("id") || "";
  return /^[1-9]\d{0,15}$/.test(raw) ? Number(raw) : null;
})();

function todayInTokyo() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function showToast(message) {
  els.toast.textContent = message;
  els.toast.hidden = false;
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => { els.toast.hidden = true; }, 3_500);
}

const apiError = (payload) => new Error(typeof payload?.error === "string" ? payload.error : "処理を完了できませんでした。再試行してください。");

function send(url, method, action, body) {
  return projectRequest(url, {
    method,
    credentials: "same-origin",
    headers: { Accept: "application/json", "Content-Type": "application/json", "X-Dashboard-Action": action },
    body: JSON.stringify(body),
  }, apiError);
}

function setSource(source) {
  const partial = source?.state === "partial";
  els.sourceBadge.textContent = partial ? "一部取得不可" : "SUPABASE LIVE";
  els.sourceBadge.classList.toggle("live", !partial);
}

function applyPayload(payload) {
  if (!payload || !Array.isArray(payload.projects)) throw new Error("Projectデータの形式が正しくありません。");
  if (payload.source) setSource(payload.source);
  if (projectId) state.project = payload.projects.find((project) => project.id === projectId) || null;
  else state.projects = payload.projects;
}

function render() {
  const today = todayInTokyo();
  els.loadingState.hidden = true;
  if (projectId) {
    els.listSection.hidden = true;
    els.detailSection.hidden = false;
    if (!state.project) {
      els.detailTitle.textContent = "Projectが見つかりません";
      els.detailBody.innerHTML = `<p class="quiet">完了・削除されたか、IDが違います。</p>`;
      return;
    }
    document.title = `${state.project.title} — Projects`;
    els.detailTitle.textContent = state.project.title;
    els.detailBody.innerHTML = renderProjectDetail(state.project, state.checkins, today, state.insights);
    return;
  }
  els.detailSection.hidden = true;
  els.listSection.hidden = false;
  els.listCount.textContent = `${state.projects.length}件`;
  els.projectList.innerHTML = state.projects.length
    ? state.projects.map((project) => renderProjectRow(project, today)).join("")
    : `<li class="quiet">進行中のProjectはありません。</li>`;
}

async function loadCheckins() {
  try {
    const payload = await projectRequest(`/api/project-checkins?projectId=${projectId}`, { credentials: "same-origin", headers: { Accept: "application/json" } }, apiError);
    state.checkins = Array.isArray(payload?.checkins) ? payload.checkins : null;
  } catch {
    state.checkins = null;
  }
}

// 指標と関連（#366）は遅れてもよいので、Projectの表示を待たせず後から描き足す。
async function loadInsights() {
  try {
    const payload = await projectRequest(`/api/project-insights?projectId=${projectId}`, { credentials: "same-origin", headers: { Accept: "application/json" } }, apiError);
    state.insights = payload && Array.isArray(payload.metrics) && Array.isArray(payload.related) ? payload : null;
  } catch {
    state.insights = null;
  }
  if (state.project) render();
}

async function load() {
  els.refreshButton.disabled = true;
  els.errorState.hidden = true;
  try {
    const url = projectId ? `/api/projects?view=all&id=${projectId}&historyLimit=20` : "/api/projects?view=active";
    const [payload] = await Promise.all([
      projectRequest(url, { credentials: "same-origin", headers: { Accept: "application/json" }, cache: "no-store" }, apiError),
      projectId ? loadCheckins() : Promise.resolve(),
    ]);
    applyPayload(payload);
    render();
    if (projectId) void loadInsights();
  } catch (error) {
    els.loadingState.hidden = true;
    els.errorMessage.textContent = error instanceof Error ? error.message : "読み込めませんでした。";
    els.errorState.hidden = false;
  } finally {
    els.refreshButton.disabled = false;
  }
}

async function mutate(work, message) {
  if (state.busy) return;
  state.busy = true;
  try {
    const payload = await work();
    if (payload?.saved && payload.refreshError) {
      showToast(payload.refreshError);
      await load();
      return;
    }
    applyPayload(payload);
    render();
    if (message) showToast(message);
  } catch (error) {
    showToast(error instanceof Error ? error.message : "保存できませんでした。");
    await load();
  } finally {
    state.busy = false;
  }
}

function findAction(id) {
  return state.project?.actions.find((action) => action.id === id) || null;
}

function resolveNext(action, nextActionId, nextActionContent) {
  return send("/api/project-actions", "PATCH", "project-action-resolve", {
    actionId: action.id, originalUpdatedAt: action.updatedAt, resolution: "continue",
    nextActionId, nextActionContent, waitingFor: null, reviewOn: null,
  });
}

function completeAction(id) {
  const project = state.project;
  const action = findAction(id);
  if (!project || !action) return;
  const plan = completionPlan(project, action);
  if (plan.kind === "ask") {
    // 次の候補が無いときだけ、次の一手を1行で聞く（以前の4択はやめた）。
    const prompt = $("nextPrompt");
    prompt.hidden = false;
    prompt.innerHTML = `<form class="inline-form" id="nextForm"><label><span>次の一手</span><input id="nextInput" maxlength="500" required /></label><button class="save-button" type="submit">終えて次へ</button><button type="button" data-cancel-next>やめる</button></form>`;
    $("nextInput").focus();
    $("nextForm").addEventListener("submit", (event) => {
      event.preventDefault();
      const content = $("nextInput").value.trim();
      if (content) void mutate(() => resolveNext(action, null, content), "一手を終えました");
    });
    prompt.querySelector("[data-cancel-next]").addEventListener("click", () => { prompt.hidden = true; prompt.innerHTML = ""; });
    return;
  }
  void mutate(() => plan.kind === "advance"
    ? resolveNext(action, plan.nextActionId, null)
    : send("/api/project-actions", "PUT", "project-action-update", {
      actionId: action.id, originalUpdatedAt: action.updatedAt, operation: "complete", content: null, dueOn: null, startOn: null,
    }), "一手を終えました");
}

function editAction(id) {
  const action = findAction(id);
  const row = els.detailBody.querySelector(`[data-action-id="${id}"]`);
  if (!action || !row) return;
  row.innerHTML = `<form class="inline-form" data-action-form="${id}">
    <label><span>一手</span><input name="content" maxlength="500" required value="${escapeHtml(action.content)}" /></label>
    <label><span>期日</span><input name="dueOn" type="date" value="${escapeHtml(action.dueOn || "")}" /></label>
    <button class="save-button" type="submit">保存</button><button type="button" data-cancel-edit>やめる</button></form>`;
  const form = row.querySelector("form");
  form.elements.content.focus();
  form.querySelector("[data-cancel-edit]").addEventListener("click", render);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const content = form.elements.content.value.trim();
    if (!content) return;
    void mutate(() => send("/api/project-actions", "PUT", "project-action-update", {
      actionId: action.id, originalUpdatedAt: action.updatedAt, operation: "edit", content,
      dueOn: form.elements.dueOn.value || null, startOn: action.startOn ?? null, milestoneId: action.milestoneId ?? null,
    }), "一手を直しました");
  });
}

function toggleStep(id) {
  const project = state.project;
  const step = project?.milestones.find((milestone) => milestone.id === id);
  if (!project || !step) return;
  void mutate(() => send("/api/project-milestones", "PATCH", "project-milestone-update", {
    projectId: project.id, originalProjectUpdatedAt: project.updatedAt, milestoneId: step.id, originalUpdatedAt: step.updatedAt,
    operation: step.status === "done" ? "reopen" : "complete", title: null, dueOn: null,
  }), step.status === "done" ? "段取りを戻しました" : "段取りを終えました");
}

function openEditor(project = null) {
  state.editing = project;
  els.projectEditorTitle.textContent = project ? "完了条件・なぜを直す" : "Projectを作成";
  els.projectSave.textContent = project ? "保存" : "作成";
  els.titleInput.value = project?.title || "";
  els.outcomeInput.value = project?.outcome || "";
  els.whyInput.value = project?.why || "";
  els.kindInput.value = project?.kind || "achieve";
  els.targetInput.value = project?.targetOn || "";
  els.nextActionInput.closest("label").hidden = Boolean(project);
  els.nextActionInput.required = !project;
  els.projectFormError.hidden = true;
  els.projectModal.hidden = false;
  els.titleInput.focus();
}

function closeEditor() {
  els.projectModal.hidden = true;
  state.editing = null;
}

function updateBody(project, values) {
  return {
    id: project.id, title: values.title, outcome: values.outcome, theme: project.theme ?? null, targetOn: values.targetOn,
    originalUpdatedAt: project.updatedAt, why: values.why, kind: values.kind,
  };
}

els.projectForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = {
    title: els.titleInput.value.trim(), outcome: els.outcomeInput.value.trim(), why: els.whyInput.value.trim() || null,
    kind: els.kindInput.value, targetOn: els.targetInput.value || null, nextAction: els.nextActionInput.value.trim(),
  };
  els.projectSave.disabled = true;
  try {
    if (state.editing) {
      const project = state.editing;
      closeEditor();
      await mutate(() => send("/api/projects", "PATCH", "project-update", updateBody(project, values)), "保存しました");
      return;
    }
    const created = await send("/api/projects", "POST", "project-create", {
      title: values.title, outcome: values.outcome, theme: null, targetOn: values.targetOn, nextAction: values.nextAction,
    });
    const list = Array.isArray(created?.projects) ? created.projects : [];
    const project = list.length === 1 ? list[0] : list.find((entry) => entry.title === values.title) || null;
    // 作成APIは型・なぜを受け取らないので、作った直後に書き足す。
    if (project && (values.why || values.kind !== "achieve")) {
      await send("/api/projects", "PATCH", "project-update", updateBody(project, values));
    }
    closeEditor();
    window.location.href = project ? `/projects/?id=${project.id}` : "/projects/";
  } catch (error) {
    els.projectFormError.textContent = error instanceof Error ? error.message : "保存できませんでした。";
    els.projectFormError.hidden = false;
  } finally {
    els.projectSave.disabled = false;
  }
});

els.detailBody.addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target.closest("button") : null;
  if (!target || state.busy) return;
  if (target.dataset.completeAction) completeAction(Number(target.dataset.completeAction));
  else if (target.dataset.editAction) editAction(Number(target.dataset.editAction));
  else if (target.dataset.toggleStep) toggleStep(Number(target.dataset.toggleStep));
  else if ("editProject" in target.dataset && state.project) openEditor(state.project);
});

els.addProjectButton.addEventListener("click", () => openEditor());
for (const button of [els.projectClose, els.projectCancel, els.projectBackdrop]) button.addEventListener("click", closeEditor);
document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !els.projectModal.hidden) closeEditor(); });
els.refreshButton.addEventListener("click", () => void load());
els.retryButton.addEventListener("click", () => void load());

// ホームの「＋ → Project作成」（/projects/?new=project）から来たら、読み込み後に作成を開く。
const openNewProjectOnLoad = new URLSearchParams(window.location.search).get("new") === "project";
void load().then(() => { if (openNewProjectOnLoad && !projectId) openEditor(); });
