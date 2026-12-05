import { MSG, type ViewState, type ViewSnapshot, type UIAction, type MediaInfo } from "../../messaging/message-bus";
import { VideoListModel, type VideoFilter, type VideoSort } from "../video-list-model";
import { VirtualVideoList, formatTime as time } from "./virtual-list";
import { DEFAULT_SAVE_INTERVAL } from "../../models/settings";
import { BrowseStateStore, DEFAULT_BROWSE, captureAnchor, restoreAnchor, type BrowseState } from "../browse-state";
import { positionRatio, remainingTime } from "../progress-presentation";
import { ViewUpdateBuffer } from "../view-update-buffer";
import { SearchInput } from "../search-input";
import { RenderSections } from "../render-sections";
import { adjacentUnfinished, numberedVideos } from "../list-navigation";
import { RowMenu } from "./row-menu";
import { VisibleDurations } from "../visible-durations";

interface WebViewBridge {
  postMessage(name: string, data?: unknown): void;
  onMessage(name: string, handler: (data: ViewState) => void): void;
}
declare global { interface Window { iina?: WebViewBridge; wpPreview?: boolean; } }
function el<T extends HTMLElement = HTMLElement>(id: string): T { return document.getElementById(id)! as T; }
function text(id: string, value: string): void { const node = el(id); if (node.textContent !== value) node.textContent = value; }
function width(id: string, value: string): void { const node = el(id); if (node.style.width !== value) node.style.width = value; }
function disable(id: string, value: boolean): void { const node = el<HTMLButtonElement>(id); if (node.disabled !== value) node.disabled = value; }
const list = el("list"), model = new VideoListModel();
if (window.wpPreview && new URLSearchParams(location.search).has("benchmark")) list.dataset.benchmark = "true";
const visibleDurations = new VisibleDurations(ids => send({ type: "request-durations", ids }));
const virtual = new VirtualVideoList(list, el("list-content"), model, (ids, range) => visibleDurations.update(ids, range));
const sections = new RenderSections();
function changedSection(section: string, dependencies: readonly unknown[]): boolean {
  if (!sections.changed(section, dependencies)) return false;
  if (list.dataset.benchmark === "true") {
    const key = `render${section}`;
    list.dataset[key] = String(Number(list.dataset[key] ?? 0) + 1);
  }
  return true;
}
const hiddenUpdates = new ViewUpdateBuffer();
const completedCount = el("completed").firstChild!, completedTotal = el("completed").querySelector("small")!, rateCount = el("rate").firstChild!;
let state: ViewSnapshot | undefined;
let selectedId: string | undefined;
let filter: VideoFilter = "all", search = "", sort: VideoSort = "name", folderKey = "";
let density: BrowseState["density"] = "comfortable";
const mediaCache = new Map<string, MediaInfo>();
let scrubbing: { id: string; position: number } | undefined;
const browserStorage = (() => { try { return window.localStorage; } catch { return undefined; } })();
const browseStore = new BrowseStateStore(browserStorage);
let follow = true, lastActiveId: string | undefined, pendingFollow: string | undefined, locateRequested = false;
let pendingRestore: BrowseState | undefined, rememberTimer: number | undefined;
let locateBlocked = false, revealedQuery: { filter: VideoFilter; search: string; sort: VideoSort } | undefined;
const searchInput = new SearchInput(() => updateQuery());
const rowMenu = new RowMenu(el("row-menu"), list, id => {
  const record = model.records.get(id);
  return record && model.indexOf(id) >= 0 ? { name: record.fileName, completed: record.status === "completed",
    readOnly: !!state?.storage.readOnly, active: state?.activeId === id, paused: state?.paused ?? true } : undefined;
}, id => {
  selectedId = id; pauseFollow(); updateRows(); renderSelection(); renderNavigation(); rememberSoon();
}, (type, id) => send({ type, id }));
try { el<HTMLInputElement>("show-stats").checked = JSON.parse(browserStorage?.getItem("watch-progress:display:v1") ?? "null")?.showStats === true; }
catch { /* Display preferences must never block playback or record loading. */ }
el("stats-panel").hidden = !el<HTMLInputElement>("show-stats").checked;
function setSettings(open: boolean, restoreFocus = false): void {
  if (open) rowMenu.close();
  el("settings-panel").hidden = !open; el("settings-toggle").setAttribute("aria-expanded", String(open));
  if (open) el("settings-close").focus(); else if (restoreFocus) el("settings-toggle").focus();
}
function rememberNow(): void {
  if (rememberTimer !== undefined) window.clearTimeout(rememberTimer); rememberTimer = undefined;
  if (!state?.selectedFolder || !model.total || pendingRestore) return;
  browseStore.set(state.selectedFolder, { filter, search, sort, selectedId, follow, density,
    ...captureAnchor(model.ids, list.scrollTop, virtual.rowHeight) });
}
function rememberSoon(): void {
  if (rememberTimer !== undefined) window.clearTimeout(rememberTimer);
  rememberTimer = window.setTimeout(rememberNow, 600);
}
function queryControls(): void {
  el<HTMLInputElement>("search").value = search; el<HTMLSelectElement>("sort").value = sort;
  el<HTMLSelectElement>("density").value = density;
  for (const button of document.querySelectorAll<HTMLElement>("[data-filter]")) button.setAttribute("aria-selected", String(button.dataset.filter === filter));
}
function renderNavigation(): void {
  const active = state?.activeId ? model.records.get(state.activeId) : undefined;
  const inList = model.indexOf(state?.activeId) >= 0;
  if (!changedSection("Navigation", [state?.activeId, state?.paused, active?.fileName, active?.filePath, follow, inList, locateBlocked, !!revealedQuery, selectedId, model.navigationRevision])) return;
  text("current-name", active ? `${state?.paused ? "已暂停" : "正在播放"} · ${active.fileName}` : state?.activeId ? "当前视频在其他文件夹" : "尚未播放视频");
  el("current-name").title = active?.filePath ?? ""; disable("locate-current", !state?.activeId);
  text("follow-current", follow ? "跟随开" : "跟随关"); el("follow-current").setAttribute("aria-pressed", String(follow));
  if (model.indexOf(state?.activeId) >= 0) locateBlocked = false;
  el("locate-notice").hidden = !locateBlocked && !revealedQuery;
  text("locate-hint", revealedQuery ? "正在临时显示定位的视频，原筛选已保留。" : "当前视频被搜索或状态筛选隐藏。");
  el("reveal-current").hidden = !!revealedQuery; el("restore-query").hidden = !revealedQuery;
  const from = model.indexOf(selectedId ?? state?.activeId);
  disable("previous-unfinished", !adjacentUnfinished(model.ids, model.records, from, -1));
  disable("next-unfinished", !adjacentUnfinished(model.ids, model.records, from, 1));
  disable("jump-number", !model.total);
}
function pauseFollow(): void {
  if (!follow && !pendingFollow) return;
  follow = false; pendingFollow = undefined; renderNavigation(); rememberSoon();
}
function locateCurrent(explicit = true): void {
  const id = state?.activeId; if (!id) return;
  if (explicit) { follow = true; setSettings(false); }
  if (!model.records.has(id)) { locateRequested = true; send({ type: "locate-current" }); return; }
  const index = model.indexOf(id);
  if (index < 0) { locateBlocked = true; renderNavigation(); return; }
  selectedId = id; virtual.reveal(index); renderSelection(); updateRows(); renderNavigation(); rememberSoon();
}
function send(action: UIAction): void { window.iina?.postMessage(MSG.action, action); }
function updateRows(changedIds?: string[]): void { virtual.update({ selectedId, activeId: state?.activeId, paused: state?.paused ?? true }, changedIds); }
function renderSelection(): void {
  const record = selectedId ? model.records.get(selectedId) : undefined;
  const expanded = el<HTMLDetailsElement>("selection").open;
  if (!changedSection("Selection", [record, state?.activeId, state?.storage.readOnly, selectedId ? mediaCache.get(selectedId) : undefined, !!scrubbing, expanded])) return;
  el("selection").hidden = !record;
  if (!record) return;
  const percent = Math.floor(record.progress * 100);
  text("selected-name", record.fileName); el("selected-name").title = record.filePath;
  text("selected-status", record.status === "completed" ? "已完成" : record.status === "watching" ? "观看中" : "未观看");
  if (!expanded) return;
  const seek = el<HTMLInputElement>("selected-seek");
  if (scrubbing?.id !== record.id) {
    el("selected-track").dataset.jumping = String(Math.abs(record.position - Number(seek.value)) > 3);
    el("selected-track").style.setProperty("--history", `${percent}%`);
    el("selected-track").style.setProperty("--position", `${positionRatio(record.position, record.duration) * 100}%`);
    text("selected-position", `${time(record.position)} / ${time(record.duration, true)} · ${remainingTime(record.position, record.duration)}`);
    seek.max = String(Math.max(1, record.duration)); seek.value = String(record.position);
    seek.setAttribute("aria-valuetext", `${time(record.position)} / ${time(record.duration, true)}`);
  }
  seek.disabled = state?.activeId !== record.id || record.duration <= 0;
  seek.title = seek.disabled ? "播放此视频后可调整位置" : "拖动预览，松开跳转";
  text("selected-source", record.status === "completed" ? record.completionSource === "manual" ? "手动完成" : "自动完成" : record.status === "watching" ? "观看中" : "未观看");
  disable("complete-selected", record.status === "completed" || !!state?.storage.readOnly); disable("reset-selected", !!state?.storage.readOnly);
  if (el<HTMLDetailsElement>("video-details").open) renderDetails();
}
function renderDetails(): void {
  const record = selectedId ? model.records.get(selectedId) : undefined; if (!record) return;
  const media = mediaCache.get(record.id);
  text("selected-resolution", media?.width && media.height ? `${media.width} × ${media.height}` : "播放后获取");
  text("selected-codec", media?.codec || "—"); text("selected-watched", time(record.watchedTime));
  text("selected-plays", `${record.playCount} 次`); text("selected-recent", record.lastPlayedAt ? new Date(record.lastPlayedAt).toLocaleString() : "尚未观看");
  text("selected-path", record.filePath);
}
function renderOverview(): void {
  if (!state) return;
  if (changedSection("Stats", [model.total, model.completed, model.watching])) renderStats();
  if (changedSection("Continue", [model.continueRecord, model.total])) renderContinue();
  if (changedSection("Storage", [state.storage.readOnly, state.storage.error, state.storage.dirty, state.storage.lastSavedAt, state.storage.recovered,
    state.scanError, state.settings.completionThreshold, state.settings.saveIntervalSeconds])) renderStorage();
}
function renderStats(): void {
  const rate = model.total ? model.completed / model.total : 0;
  const number = String(model.completed), total = `/${model.total}`, rateText = rate > 0 && rate < 0.001 ? "<0.1" : String(Math.round(rate * 1000) / 10);
  if (completedCount.nodeValue !== number) completedCount.nodeValue = number;
  if (completedTotal.textContent !== total) completedTotal.textContent = total;
  text("watching", String(model.watching));
  if (rateCount.nodeValue !== rateText) rateCount.nodeValue = rateText;
  width("overall-progress", `${rate * 100}%`);
}
function renderContinue(): void {
  const latest = model.continueRecord;
  disable("continue", !latest);
  text("continue-label", latest?.lastPlayedAt ? "继续观看" : latest ? "开始观看" : model.total ? "全部已看完" : "继续观看");
  text("continue-hint", latest ? `${latest.fileName}${latest.position > 0 ? ` · ${time(latest.position)}` : ""}` : model.total ? "这个文件夹的所有视频均已完成" : "打开视频文件夹，开始记录观看进度");
  el("continue").title = el("continue-hint").textContent ?? "";
}
function renderStorage(): void {
  if (!state) return;
  const notice = [state.storage.error, state.scanError, state.storage.recovered ? "已从有效快照恢复记录。" : undefined].filter(Boolean).join(" ");
  el("notice").hidden = !notice; text("notice", notice);
  text("storage-status", state.storage.readOnly ? "记录只读" : state.storage.error ? "记录未保存" : state.storage.dirty ? "等待保存…" : state.storage.lastSavedAt ? "观看记录已保存" : "尚无观看记录");
  const threshold = el<HTMLSelectElement>("threshold"), value = String(state.settings.completionThreshold);
  if (threshold.value !== value) threshold.value = value;
  threshold.disabled = state.storage.readOnly;
  const interval = el<HTMLSelectElement>("save-interval"), seconds = state.settings.saveIntervalSeconds ?? DEFAULT_SAVE_INTERVAL;
  if (interval.value !== String(seconds)) interval.value = String(seconds);
  interval.disabled = state.storage.readOnly;
  text("save-hint", `仅有变化时写入。暂停、切换和手动操作立即保存；异常退出可能丢失最近约 ${seconds} 秒的进度。`);
}
function renderListState(): void {
  const count = model.ids.length;
  if (!changedSection("ListState", [count, model.total])) return;
  text("list-count", `${count} 个视频${count !== model.total ? ` / 共 ${model.total} 个` : ""}`);
  el("list-count").title = el("list-count").textContent ?? "";
  list.hidden = count === 0; el("empty").hidden = count > 0;
  text("empty-title", model.total ? "没有匹配的视频" : "还没有视频");
  text("empty-description", model.total ? "试试其他文件名，或切换观看状态。" : "在 IINA 中打开本地视频或文件夹，观看记录会自动出现在这里。");
}
function render(next: ViewState): void {
  let restoredFolder = false;
  let changedIds: string[] | undefined;
  if (next.kind === "patch" && (!state || (next.scope !== undefined && next.scope !== state.scope))) return;
  if (next.media) {
    const old = mediaCache.get(next.media.id);
    if (!old || old.width !== next.media.width || old.height !== next.media.height || old.codec !== next.media.codec) {
      mediaCache.set(next.media.id, next.media);
      if (mediaCache.size > 100) mediaCache.delete(mediaCache.keys().next().value!);
    }
  }
  if (next.kind === "patch") {
    if (!state || (next.scope !== undefined && next.scope !== state.scope)) return;
    state = { ...state, storage: next.storage, settings: next.settings, activeId: next.activeId ?? undefined, paused: next.paused, scanError: next.scanError ?? undefined };
    const anchor = captureAnchor(model.ids, list.scrollTop, virtual.rowHeight), revision = model.orderRevision;
    const changed = next.videos.filter(record => {
      const old = model.records.get(record.id);
      return old && (Object.keys(record).length !== Object.keys(old).length ||
        (Object.keys(record) as (keyof typeof record)[]).some(key => record[key] !== old[key]));
    });
    changedIds = changed.map(record => record.id);
    model.apply(changed);
    if (revision !== model.orderRevision) {
      changedIds = undefined;
      const index = model.indexOf(anchor.anchorId);
      virtual.scrollTo(index >= 0 ? index * virtual.rowHeight + anchor.anchorOffset : anchor.scrollTop);
    }
  } else {
    visibleDurations.reset();
    rowMenu.close();
    if (state?.selectedFolder !== next.selectedFolder) {
      rememberNow();
      searchInput.reset();
      const saved = next.selectedFolder ? browseStore.get(next.selectedFolder) : undefined;
      const browsing = saved ?? DEFAULT_BROWSE;
      selectedId = browsing.selectedId; filter = browsing.filter; search = browsing.search; sort = browsing.sort; follow = browsing.follow; density = browsing.density;
      virtual.setDensity(density);
      pendingRestore = saved; restoredFolder = !!saved; pendingFollow = undefined;
      revealedQuery = undefined; locateBlocked = false; list.scrollTop = 0;
      el("jump-form").hidden = true; navigationMessage();
      model.setQuery(filter, search, sort); queryControls();
    }
    state = next;
    const ids = new Set(next.items.map(item => item.id));
    model.replace(next.videos.filter(record => ids.has(record.id)));
    text("folder-title", next.selectedFolder ? next.folders.find(folder => folder.path === next.selectedFolder)?.name ?? "视频课程" : "视频课程");
    el("folder-title").title = next.selectedFolder ?? "";
    const recentFolders = browseStore.recentFolders().filter(path => !next.folders.some(folder => folder.path === path));
    const key = JSON.stringify([next.folders, recentFolders]);
    if (key !== folderKey) {
      folderKey = key;
      const options: (HTMLOptionElement | HTMLOptGroupElement)[] = next.folders.map(folder => {
        const option = document.createElement("option"); option.value = folder.path; option.textContent = folder.path; return option;
      });
      if (recentFolders.length) {
        const group = document.createElement("optgroup"); group.label = "最近浏览的文件夹";
        group.append(...recentFolders.map(path => { const option = document.createElement("option"); option.value = path; option.textContent = path; return option; }));
        options.push(group);
      }
      el<HTMLSelectElement>("folder").replaceChildren(...options);
    }
    el<HTMLSelectElement>("folder").value = next.selectedFolder ?? ""; el<HTMLSelectElement>("folder").disabled = next.folders.length + recentFolders.length < 2;
  }
  if (model.total && (!selectedId || !model.records.has(selectedId))) selectedId = state.activeId && model.records.has(state.activeId) ? state.activeId : model.ids[0];
  if (state.activeId && state.activeId !== lastActiveId) {
    lastActiveId = state.activeId;
    if (follow && !restoredFolder && !pendingRestore) pendingFollow = state.activeId;
  }
  if (scrubbing && scrubbing.id !== state.activeId) {
    virtual.setScrubbing(scrubbing.id, false); scrubbing = undefined; delete el<HTMLInputElement>("selected-seek").dataset.scrubbing;
  }
  renderOverview(); renderListState(); renderSelection(); renderNavigation(); updateRows(changedIds);
  rowMenu.refresh();
  if (pendingRestore && model.total) { virtual.scrollTo(restoreAnchor(model.ids, pendingRestore, virtual.rowHeight)); pendingRestore = undefined; }
  if (locateRequested && state.activeId && model.records.has(state.activeId)) { locateRequested = false; locateCurrent(); }
  else if (pendingFollow && model.records.has(pendingFollow)) { pendingFollow = undefined; locateCurrent(false); }
}
function updateQuery(manual = true): void {
  rowMenu.close();
  searchInput.cancel();
  if (manual) { pauseFollow(); revealedQuery = undefined; }
  model.setQuery(filter, search, sort); virtual.scrollTo(0); queryControls(); renderListState(); renderSelection(); updateRows(); renderNavigation(); rememberSoon();
}
list.addEventListener("wheel", pauseFollow, { passive: true });
list.addEventListener("touchmove", pauseFollow, { passive: true });
list.addEventListener("scroll", rememberSoon, { passive: true });
window.addEventListener("pagehide", rememberNow);
list.addEventListener("click", event => {
  const target = event.target as HTMLElement, row = target.closest<HTMLElement>(".video-row");
  if (target.closest(".row-seek")) return;
  if (!row?.dataset.id) return;
  selectedId = row.dataset.id; list.focus({ preventScroll: true }); updateRows(); renderSelection(); renderNavigation();
  rememberSoon();
  if (target.closest(".row-icon")) send({ type: "toggle-playback", id: selectedId });
});
list.addEventListener("dblclick", event => {
  const target = event.target as HTMLElement;
  if (target.closest(".row-icon,.row-seek")) return;
  const id = target.closest<HTMLElement>(".video-row")?.dataset.id;
  if (id) send({ type: "play", id });
});
list.addEventListener("keydown", event => {
  if (event.shiftKey && event.key === "F10" && selectedId) { event.preventDefault(); rowMenu.open(selectedId); return; }
  if ((event.target as HTMLElement).matches("input[type=range]")) return;
  if ((event.key === "Enter" || event.key === " ") && selectedId) {
    event.preventDefault(); send({ type: event.key === " " ? "toggle-playback" : "play", id: selectedId }); return;
  }
  if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key) || !model.ids.length) return;
  pauseFollow();
  event.preventDefault();
  const current = model.indexOf(selectedId);
  const index = event.key === "Home" ? 0 : event.key === "End" ? model.ids.length - 1 : Math.max(0, Math.min(model.ids.length - 1, current + (event.key === "ArrowDown" ? 1 : -1)));
  selectedId = model.ids[index];
  if (index * virtual.rowHeight < list.scrollTop) virtual.scrollTo(index * virtual.rowHeight);
  else if ((index + 1) * virtual.rowHeight > list.scrollTop + list.clientHeight) virtual.scrollTo((index + 1) * virtual.rowHeight - list.clientHeight);
  updateRows(); renderSelection(); renderNavigation(); rememberSoon();
});
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-filter]")) button.addEventListener("click", () => {
  filter = button.dataset.filter as VideoFilter;
  for (const sibling of document.querySelectorAll("[data-filter]")) sibling.setAttribute("aria-selected", String(sibling === button));
  updateQuery();
});
el("search").addEventListener("input", event => { search = (event.target as HTMLInputElement).value; searchInput.input(); });
el("search").addEventListener("compositionstart", () => searchInput.compositionStart());
el("search").addEventListener("compositionend", () => { search = el<HTMLInputElement>("search").value; searchInput.compositionEnd(); });
el("search").addEventListener("keydown", event => { if (event.key === "Enter" && !event.isComposing) searchInput.flush(); });
el("sort").addEventListener("change", event => { sort = (event.target as HTMLSelectElement).value as VideoSort; updateQuery(); });
el("density").addEventListener("change", event => {
  const anchor = captureAnchor(model.ids, list.scrollTop, virtual.rowHeight);
  density = (event.target as HTMLSelectElement).value as BrowseState["density"]; virtual.setDensity(density);
  virtual.scrollTo(restoreAnchor(model.ids, anchor, virtual.rowHeight)); rememberSoon();
});
function seekTarget(target: EventTarget | null): { input: HTMLInputElement; id: string } | undefined {
  if (!(target instanceof HTMLInputElement) || !target.matches(".row-seek,#selected-seek") || target.disabled) return;
  const id = target.id === "selected-seek" ? selectedId : target.closest<HTMLElement>(".video-row")?.dataset.id;
  return id ? { input: target, id } : undefined;
}
document.addEventListener("input", event => {
  const target = seekTarget(event.target); if (!target) return;
  const position = Number(target.input.value); target.input.dataset.scrubbing = "true";
  scrubbing = { id: target.id, position }; virtual.setScrubbing(target.id, true);
  virtual.previewPosition(target.id, position);
  if (selectedId === target.id) {
    const record = model.records.get(target.id)!;
    el("selected-track").style.setProperty("--position", `${positionRatio(position, record.duration) * 100}%`);
    el("selected-track").dataset.jumping = "true";
    text("selected-position", `${time(position)} / ${time(record.duration)} · ${remainingTime(position, record.duration)}`);
  }
});
document.addEventListener("change", event => {
  const target = seekTarget(event.target); if (!target) return;
  delete target.input.dataset.scrubbing; virtual.setScrubbing(target.id, false); scrubbing = undefined;
  send({ type: "seek", id: target.id, position: Number(target.input.value) });
});
document.addEventListener("pointercancel", event => {
  const target = seekTarget(event.target); if (!target) return;
  delete target.input.dataset.scrubbing; virtual.setScrubbing(target.id, false); scrubbing = undefined; sections.invalidate("Selection"); updateRows(); renderSelection();
});
let hoverFrame: number | undefined, hover: { input: HTMLInputElement; x: number } | undefined;
function cancelHover(): void {
  if (hoverFrame !== undefined) cancelAnimationFrame(hoverFrame);
  hoverFrame = undefined; hover = undefined;
}
document.addEventListener("pointermove", event => {
  const target = seekTarget(event.target);
  if (!target || document.hidden) { cancelHover(); return; }
  hover = { input: target.input, x: event.clientX };
  if (hoverFrame !== undefined) return;
  hoverFrame = requestAnimationFrame(() => {
    hoverFrame = undefined;
    const current = hover; hover = undefined;
    if (!current?.input.isConnected || current.input.disabled || document.hidden) return;
    const bounds = current.input.getBoundingClientRect();
    if (bounds.width <= 0) return;
    const seconds = Math.min(1, Math.max(0, (current.x - bounds.left) / bounds.width)) * Number(current.input.max);
    const title = time(seconds);
    if (current.input.title !== title) current.input.title = title;
  });
});
document.addEventListener("pointerout", cancelHover);
document.addEventListener("pointercancel", cancelHover);
document.addEventListener("scroll", cancelHover, { capture: true, passive: true });
function navigationMessage(message = ""): void { text("navigation-message", message); el("navigation-message").hidden = !message; }
function selectLocated(id: string): void {
  setSettings(false);
  pauseFollow();
  if (model.indexOf(id) < 0) {
    revealedQuery ??= { filter, search, sort }; filter = "all"; search = ""; updateQuery(false);
  }
  selectedId = id; virtual.reveal(model.indexOf(id)); updateRows(); renderSelection(); renderNavigation(); rememberSoon();
  list.focus({ preventScroll: true });
}
function selectUnfinished(direction: -1 | 1): void {
  const id = adjacentUnfinished(model.ids, model.records, model.indexOf(selectedId ?? state?.activeId), direction);
  if (id) { navigationMessage(); selectLocated(id); }
}
function showNumberJump(): void {
  if (!model.total) return;
  setSettings(false);
  el("jump-form").hidden = false; const input = el<HTMLInputElement>("video-number"); input.focus(); input.select();
}
el("previous-unfinished").addEventListener("click", () => selectUnfinished(-1));
el("next-unfinished").addEventListener("click", () => selectUnfinished(1));
el("jump-number").addEventListener("click", showNumberJump);
el("cancel-jump").addEventListener("click", () => { el("jump-form").hidden = true; navigationMessage(); list.focus(); });
el("jump-form").addEventListener("submit", event => {
  event.preventDefault();
  const input = el<HTMLInputElement>("video-number").value, matches = numberedVideos(model.records.values(), input);
  if (matches.length !== 1) {
    navigationMessage(matches.length ? `有 ${matches.length} 个相同编号的视频，请用文件名关键词搜索。` : "没有找到这个文件名编号，请输入文件名开头的数字。");
    return;
  }
  navigationMessage(); el("jump-form").hidden = true; selectLocated(matches[0]!);
});
document.addEventListener("keydown", event => {
  if (event.isComposing || event.altKey) return;
  if (event.key === "Escape" && !el("settings-panel").hidden) { event.preventDefault(); setSettings(false, true); return; }
  if ((event.metaKey || event.ctrlKey) && !event.shiftKey) {
    const key = event.key.toLowerCase();
    if (!["f", "l", "j"].includes(key)) return;
    event.preventDefault();
    if (key === "f") { const input = el<HTMLInputElement>("search"); input.focus(); input.select(); }
    else if (key === "l") locateCurrent();
    else showNumberJump();
    return;
  }
  if (event.key === "Escape" && !el("jump-form").hidden) { event.preventDefault(); el("jump-form").hidden = true; navigationMessage(); list.focus(); }
});
el("locate-current").addEventListener("click", () => locateCurrent());
el("follow-current").addEventListener("click", () => { follow = !follow; if (follow) locateCurrent(false); renderNavigation(); rememberSoon(); });
el("reveal-current").addEventListener("click", () => {
  revealedQuery = { filter, search, sort }; filter = "all"; search = "";
  updateQuery(false); locateCurrent();
});
el("restore-query").addEventListener("click", () => {
  if (!revealedQuery) return;
  ({ filter, search, sort } = revealedQuery); revealedQuery = undefined; updateQuery();
});
el("continue").addEventListener("click", () => { if (model.continueRecord) send({ type: "continue", id: model.continueRecord.id }); });
el("play-selected").addEventListener("click", () => { if (selectedId) send({ type: "play", id: selectedId }); });
el("complete-selected").addEventListener("click", () => { if (selectedId) send({ type: "complete", id: selectedId }); });
el("reset-selected").addEventListener("click", () => { if (selectedId) send({ type: "reset", id: selectedId }); });
el("folder").addEventListener("change", event => { setSettings(false); send({ type: "folder", path: (event.target as HTMLSelectElement).value }); });
el("threshold").addEventListener("change", event => send({ type: "threshold", value: Number((event.target as HTMLSelectElement).value) }));
el("save-interval").addEventListener("change", event => send({ type: "save-interval", value: Number((event.target as HTMLSelectElement).value) }));
el("refresh").addEventListener("click", () => { setSettings(false); send({ type: "refresh" }); });
el("detach").addEventListener("click", () => { setSettings(false); send({ type: "detach" }); });
el("reveal-data").addEventListener("click", () => send({ type: "reveal-data" }));
el("reveal-file").addEventListener("click", () => { if (selectedId) send({ type: "reveal-file", id: selectedId }); });
el("video-details").addEventListener("toggle", () => { if (el<HTMLDetailsElement>("video-details").open) renderDetails(); });
el("selection").addEventListener("toggle", renderSelection);
el("settings-toggle").addEventListener("click", () => setSettings(el("settings-panel").hidden));
el("settings-close").addEventListener("click", () => setSettings(false, true));
document.addEventListener("click", event => {
  const target = event.target as Node;
  if (!el("settings-panel").hidden && !el("settings-panel").contains(target) && !el("settings-toggle").contains(target)) setSettings(false);
});
el("show-stats").addEventListener("change", () => {
  const showStats = el<HTMLInputElement>("show-stats").checked;
  el("stats-panel").hidden = !showStats;
  try { browserStorage?.setItem("watch-progress:display:v1", JSON.stringify({ showStats })); } catch { /* Keep session-only state. */ }
});
if (window.wpPreview) el("preview-label").hidden = false;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) visibleDurations.reset();
  cancelHover();
  rowMenu.close();
  virtual.setVisible(!document.hidden);
  if (document.hidden) rememberNow(); else for (const next of hiddenUpdates.drain()) render(next);
  send({ type: "visibility", visible: !document.hidden });
});
if (window.iina) {
  window.iina.onMessage(MSG.view, next => {
    if (document.hidden) { hiddenUpdates.push(next); return; }
    for (const pending of hiddenUpdates.drain()) render(pending);
    render(next);
  });
  window.iina.postMessage(MSG.ready, { visible: !document.hidden });
}
else { text("storage-status", "请在 IINA 中打开插件，或运行 pnpm preview"); el("empty").hidden = false; list.hidden = true; }
