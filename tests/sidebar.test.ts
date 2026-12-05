import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import { createRecord } from "../src/core/progress-engine";
import { DEFAULT_BROWSE } from "../src/ui/browse-state";
import { ROW_HEIGHT, COMPACT_ROW_HEIGHT } from "../src/ui/sidebar/virtual-list";
import { MSG, type ViewPatch, type ViewSnapshot, type ViewState, type UIAction } from "../src/messaging/message-bus";

let code: string, html: string;
const opened: JSDOM[] = [];
beforeAll(async () => {
  html = await readFile("src/ui/sidebar/index.html", "utf8");
  code = (await build({ entryPoints: ["src/ui/sidebar/index.ts"], bundle: true, write: false, format: "iife", target: "safari14" })).outputFiles[0]!.text;
});
afterEach(() => { opened.splice(0).forEach(dom => dom.window.close()); vi.useRealTimers(); });

function sidebar(count = 1000, displaySetting?: string, unknownDurations = false) {
  vi.useFakeTimers();
  const dom = new JSDOM(html, { url: "https://preview.test/?benchmark=1", runScripts: "outside-only", pretendToBeVisual: true });
  opened.push(dom);
  const w = dom.window, document = w.document, actions: UIAction[] = [], frames = new Map<number, FrameRequestCallback>();
  let frameId = 0, receive: (message: ViewState) => void = () => {};
  const videos = Array.from({ length: count }, (_, i) => ({ ...createRecord(`/Course/${String(i + 1).padStart(3, "0")} 课程.mp4`, 1),
    duration: unknownDurations && i !== 3 ? 0 : 100, status: i < 3 ? "completed" as const : "unwatched" as const }));
  const state: ViewSnapshot = { kind: "snapshot", scope: 1, videos, items: videos.map(r => ({ id: r.id, path: r.filePath })),
    folders: [{ path: "/Course", name: "Course" }], selectedFolder: "/Course", activeId: videos[3]?.id, paused: true,
    settings: { completionThreshold: 0.95 }, storage: { readOnly: false, dirty: false, recovered: false, lastSavedAt: 1 } };
  const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id)! as T;
  Object.defineProperty(el("list"), "clientHeight", { value: 350 });
  Object.assign(w, {
    wpPreview: true, ResizeObserver: class { observe() {} },
    setTimeout, clearTimeout,
    requestAnimationFrame: (callback: FrameRequestCallback) => { frames.set(++frameId, callback); return frameId; },
    cancelAnimationFrame: (id: number) => frames.delete(id),
    iina: { onMessage: (_name: string, handler: typeof receive) => { receive = handler; }, postMessage: (name: string, data: UIAction) => {
      if (name === MSG.ready) receive(structuredClone(state));
      if (name === MSG.action) actions.push(data);
    } },
  });
  w.localStorage.setItem("watch-progress:browse:v1", JSON.stringify([["/Remembered", DEFAULT_BROWSE]]));
  if (displaySetting !== undefined) w.localStorage.setItem("watch-progress:display:v1", displaySetting);
  w.eval(code);
  function flushFrames() { for (const [id, callback] of [...frames]) { frames.delete(id); callback(0); } }
  flushFrames();
  return { w, el, actions, state, flushFrames,
    expandSelection: () => { el<HTMLDetailsElement>("selection").open = true; el("selection").dispatchEvent(new w.Event("toggle")); },
    key: (id: string, key: string, options = {}) => el(id).dispatchEvent(new w.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options })),
    input: (id: string, value: string) => { el<HTMLInputElement>(id).value = value; el(id).dispatchEvent(new w.Event("input", { bubbles: true })); },
    patch: (overrides: Partial<ViewPatch> = {}) => {
      receive(structuredClone({ kind: "patch", scope: 1, videos: [], settings: state.settings, storage: state.storage,
        activeId: state.activeId ?? null, paused: state.paused ?? true, scanError: null, ...overrides })); flushFrames();
    },
  };
}

describe("bundled sidebar interactions", () => {
  it("waits for first paint before requesting only visible unknown durations, then debounces scrolling", () => {
    const app = sidebar(1000, undefined, true);
    expect(app.actions).toEqual([]); vi.advanceTimersByTime(1499); expect(app.actions).toEqual([]);
    vi.advanceTimersByTime(1);
    const request = app.actions.at(-1)!; expect(request.type).toBe("request-durations");
    if (request.type !== "request-durations") throw new Error("Missing duration request");
    expect(request.ids.length).toBeGreaterThan(0); expect(request.ids.length).toBeLessThan(20);
    expect(request.ids).not.toContain(app.state.activeId);
    expect(request.ids).not.toContain(app.state.videos[999]!.id);
    const id = request.ids[0]!, record = app.state.videos.find(record => record.id === id)!;
    app.patch({ videos: [{ ...record, duration: 90 }] });
    expect(app.el("list-content").querySelector(`[data-id="${id}"] .row-duration`)?.textContent).toBe("01:30");
    const beforeMove = app.actions.length;
    app.key("list", "End"); app.flushFrames();
    expect(app.actions).toHaveLength(beforeMove + 1);
    expect(app.actions.at(-1)).toEqual({ type: "request-durations", ids: [] });
    app.key("list", "Home"); app.flushFrames();
    const before = app.actions.length; vi.advanceTimersByTime(399); expect(app.actions).toHaveLength(before);
    vi.advanceTimersByTime(1); expect(app.actions).toHaveLength(before + 1);
    const latest = app.actions.at(-1)!;
    expect(latest.type === "request-durations" && latest.ids.includes(id)).toBe(false);
  });
  it("cancels delayed duration requests when the page is hidden and requests the new viewport on return", () => {
    const app = sidebar(1000, undefined, true);
    Object.defineProperty(app.w.document, "hidden", { configurable: true, value: true });
    app.w.document.dispatchEvent(new app.w.Event("visibilitychange")); vi.advanceTimersByTime(5000);
    expect(app.actions.filter(action => action.type === "request-durations")).toEqual([]);
    Object.defineProperty(app.w.document, "hidden", { configurable: true, value: false });
    app.w.document.dispatchEvent(new app.w.Event("visibilitychange")); app.flushFrames(); vi.advanceTimersByTime(1500);
    expect(app.actions.at(-1)?.type).toBe("request-durations");
    Object.defineProperty(app.w.document, "hidden", { configurable: true, value: true });
    app.w.document.dispatchEvent(new app.w.Event("visibilitychange"));
    expect(app.actions.at(-2)).toEqual({ type: "request-durations", ids: [] });
  });
  it("updates time column CSS only when the shared format grows", () => {
    const app = sidebar(), write = vi.spyOn(app.el("list-content").style, "setProperty");
    const record = app.state.videos[3]!;
    app.patch({ videos: [{ ...record, position: 10 }] });
    expect(write).not.toHaveBeenCalled();
    app.patch({ videos: [{ ...record, duration: 3600 }] });
    expect(write).toHaveBeenCalledExactlyOnceWith("--time-chars", "8");
    app.patch({ videos: [{ ...record, duration: 3600, position: 11 }] });
    expect(write).toHaveBeenCalledTimes(1);
  });
  it("coalesces hover layout reads per frame and discards stale targets", () => {
    const app = sidebar(), seek = app.el("list-content").querySelector<HTMLInputElement>('[data-active="true"] .row-seek')!;
    const bounds = vi.spyOn(seek, "getBoundingClientRect").mockReturnValue({ left: 10, width: 100 } as DOMRect);
    const move = (x: number) => seek.dispatchEvent(new app.w.MouseEvent("pointermove", { bubbles: true, clientX: x }));
    for (let x = 20; x <= 70; x++) move(x);
    expect(bounds).not.toHaveBeenCalled(); app.flushFrames();
    expect(bounds).toHaveBeenCalledTimes(1); expect(seek.title).toBe("01:00");
    move(30); seek.dispatchEvent(new app.w.MouseEvent("pointerout", { bubbles: true })); app.flushFrames();
    expect(bounds).toHaveBeenCalledTimes(1);
    move(40); seek.disabled = true; app.flushFrames(); expect(bounds).toHaveBeenCalledTimes(1);
    seek.disabled = false; move(40); seek.remove(); app.flushFrames(); expect(bounds).toHaveBeenCalledTimes(1);
  });
  it("targets the right-clicked row without playing it and keeps that target during playback changes", () => {
    const app = sidebar(), row = app.el("list-content").querySelector<HTMLElement>(".video-row")!, id = row.dataset.id!;
    row.dispatchEvent(new app.w.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 900, clientY: 700 }));
    expect(app.el("row-menu").hidden).toBe(false); expect(app.actions).toEqual([]);
    expect(app.el("selected-name").textContent).toBe("001 课程.mp4");
    expect(app.el("row-menu").querySelector<HTMLButtonElement>('[data-row-action="complete"]')!.disabled).toBe(true);
    app.patch({ activeId: app.state.videos[4]!.id, paused: false });
    app.el("row-menu").querySelector<HTMLButtonElement>('[data-row-action="reveal-file"]')!.click();
    expect(app.actions).toEqual([{ type: "reveal-file", id }]);
    expect(app.el("row-menu").hidden).toBe(true);
    expect(app.w.document.activeElement).toBe(app.el("list"));
  });
  it("supports keyboard row actions, read-only updates and menu dismissal", () => {
    const app = sidebar(); app.key("list", "F10", { shiftKey: true });
    const menu = app.el("row-menu"), button = (action: string) => menu.querySelector<HTMLButtonElement>(`[data-row-action="${action}"]`)!;
    expect(button("toggle-playback").textContent).toBe("继续播放");
    app.patch({ storage: { ...app.state.storage, readOnly: true } });
    expect(button("complete").disabled).toBe(true); expect(button("reset").disabled).toBe(true);
    app.key("row-menu", "ArrowDown"); expect(app.w.document.activeElement).toBe(button("reveal-file"));
    app.key("row-menu", "Escape"); expect(menu.hidden).toBe(true);
    app.key("list", "F10", { shiftKey: true });
    app.el("list").dispatchEvent(new app.w.Event("scroll")); expect(menu.hidden).toBe(true);
    app.key("list", "F10", { shiftKey: true }); app.input("search", "058"); app.key("search", "Enter");
    expect(menu.hidden).toBe(true);
    app.input("search", ""); app.key("search", "Enter"); app.key("list", "F10", { shiftKey: true });
    button("toggle-playback").click(); expect(app.actions.at(-1)).toEqual({ type: "toggle-playback", id: app.state.activeId });
  });
  it("starts with statistics/settings/details collapsed and remembers the statistics display choice", () => {
    const app = sidebar();
    expect(app.el("stats-panel").hidden).toBe(true); expect(app.el("settings-panel").hidden).toBe(true);
    expect(app.el<HTMLDetailsElement>("selection").open).toBe(false);
    app.el("settings-toggle").click(); expect(app.el("settings-panel").hidden).toBe(false);
    expect(app.el("settings-toggle").getAttribute("aria-expanded")).toBe("true");
    app.el("show-stats").click(); expect(app.el("stats-panel").hidden).toBe(false);
    const saved = app.w.localStorage.getItem("watch-progress:display:v1")!;
    app.key("settings-close", "Escape"); expect(app.el("settings-panel").hidden).toBe(true);
    expect(app.w.document.activeElement).toBe(app.el("settings-toggle"));
    expect(sidebar(8, saved).el("stats-panel").hidden).toBe(false);
    expect(sidebar(8, "broken").el("stats-panel").hidden).toBe(true);
  });
  it("shows elapsed time and total on opposite sides, labels status on the heading and omits percentages", () => {
    const app = sidebar(), rows = app.el("list-content").querySelectorAll(".video-row");
    expect(rows[0]!.querySelector(".row-position")?.textContent).toBe("00:00");
    expect(rows[0]!.querySelector(".row-duration")?.textContent).toBe("01:40");
    expect(rows[0]!.querySelector(".row-heading .row-badge")?.textContent).toBe("已完成");
    expect(app.el("list-content").textContent).not.toContain("%");
    app.patch({ videos: [{ ...app.state.videos[3]!, duration: 3661 }] });
    expect(app.el("list-content").style.getPropertyValue("--time-chars")).toBe("8");
    expect(app.el("list-content").querySelector('[data-active="true"] .row-duration')?.textContent).toBe("01:01:01");
    app.patch({ videos: [{ ...app.state.videos[3]!, duration: 0 }] });
    expect(app.el("list-content").querySelector('[data-active="true"] .row-duration')?.textContent).toBe("--:--:--");
    expect(app.el("list-content").querySelector<HTMLInputElement>('[data-active="true"] .row-seek')?.disabled).toBe(true);
  });
  it("refreshes collapsed selection details on expansion without stale positions or read-only controls", () => {
    const app = sidebar(); app.patch({ videos: [{ ...app.state.videos[3]!, position: 10 }] });
    expect(app.el("selected-position").textContent).toBe(""); app.expandSelection();
    expect(app.el("selected-position").textContent).toContain("00:10");
    app.el<HTMLDetailsElement>("selection").open = false; app.el("selection").dispatchEvent(new app.w.Event("toggle"));
    app.patch({ videos: [{ ...app.state.videos[3]!, position: 20 }], storage: { ...app.state.storage, readOnly: true } });
    app.expandSelection(); expect(app.el("selected-position").textContent).toContain("00:20");
    expect(app.el<HTMLButtonElement>("complete-selected").disabled).toBe(true);
    app.el("settings-toggle").click(); app.el("search").click(); expect(app.el("settings-panel").hidden).toBe(true);
  });
  it("keeps the browsing anchor when changing two-line density at the end of a long list", () => {
    const app = sidebar(); app.key("list", "End"); app.flushFrames();
    const list = app.el("list"), anchor = Math.floor(list.scrollTop / ROW_HEIGHT);
    app.el<HTMLSelectElement>("density").value = "compact";
    app.el("density").dispatchEvent(new app.w.Event("change")); app.flushFrames();
    expect(Math.floor(list.scrollTop / COMPACT_ROW_HEIGHT)).toBe(anchor);
    expect(app.el("selected-name").textContent).toBe("1000 课程.mp4");
    expect(app.el("list-content").style.height).toBe(`${1000 * COMPACT_ROW_HEIGHT}px`);
    expect(app.el("list-content").children.length).toBeLessThan(20);
  });
  it("keeps playback toggles and row seeking working after merging the time and progress line", () => {
    const app = sidebar();
    const active = app.el("list-content").querySelector<HTMLElement>('[data-active="true"]')!;
    const seek = active.querySelector<HTMLInputElement>(".row-seek")!;
    seek.value = "25"; seek.dispatchEvent(new app.w.Event("input", { bubbles: true }));
    expect(active.querySelector(".row-position")?.textContent).toBe("00:25");
    expect(active.querySelector(".row-duration")?.textContent).toBe("01:40");
    expect(active.querySelector<HTMLElement>(".row-position")?.title).toContain("剩余 01:15");
    seek.dispatchEvent(new app.w.Event("change", { bubbles: true }));
    active.querySelector<HTMLButtonElement>(".row-icon")!.click();
    expect(app.actions).toEqual([{ type: "seek", id: app.state.activeId, position: 25 }, { type: "toggle-playback", id: app.state.activeId }]);
  });
  it("keeps a long list virtualized and waits for IME completion before querying, without re-sorting", () => {
    const app = sidebar();
    expect(app.el("list-content").children.length).toBeLessThan(20);
    app.el("search").dispatchEvent(new app.w.CompositionEvent("compositionstart"));
    app.input("search", "不匹配"); vi.advanceTimersByTime(1000); app.flushFrames();
    expect(app.el("list-count").textContent).toBe("1000 个视频");
    app.input("search", "058"); app.el("search").dispatchEvent(new app.w.CompositionEvent("compositionend"));
    vi.advanceTimersByTime(149); expect(app.el("list-count").textContent).toBe("1000 个视频");
    vi.advanceTimersByTime(1); app.flushFrames(); expect(app.el("list-count").textContent).toBe("1 个视频 / 共 1000 个");
    expect(app.el("list").dataset.sorts).toBe("1");
    app.input("search", "059"); app.key("search", "Enter"); app.flushFrames();
    expect(app.el("list-content").textContent).toContain("059 课程.mp4");
    expect(app.actions).toEqual([]);
  });
  it("does not redraw rows or unrelated sections for storage-only updates, but updates read-only controls", () => {
    const app = sidebar(), before = { ...app.el("list").dataset };
    app.patch({ storage: { ...app.state.storage, dirty: true } });
    for (const key of ["frames", "patched", "renderSelection", "renderStats", "renderNavigation"]) expect(app.el("list").dataset[key]).toBe(before[key]);
    expect(app.el("storage-status").textContent).toBe("等待保存…");
    app.expandSelection();
    app.patch({ storage: { ...app.state.storage, readOnly: true } });
    expect(app.el<HTMLButtonElement>("complete-selected").disabled).toBe(true);
    expect(app.el("list").dataset.frames).toBe(before.frames);
  });
  it("refreshes completion counts, continue selection and navigation when a video's status changes", () => {
    const app = sidebar();
    app.patch({ videos: [{ ...app.state.videos[3]!, status: "completed", progress: 1, completionSource: "manual" }] });
    expect(app.el("completed").textContent).toBe("4/1000");
    expect(app.el("selected-status").textContent).toBe("已完成"); app.expandSelection();
    expect(app.el<HTMLButtonElement>("complete-selected").disabled).toBe(true);
    app.el("next-unfinished").click(); expect(app.el("selected-name").textContent).toBe("005 课程.mp4");
    app.patch({ settings: { completionThreshold: 0.8, saveIntervalSeconds: 30 } });
    expect(app.el<HTMLSelectElement>("threshold").value).toBe("0.8");
    expect(app.el<HTMLSelectElement>("save-interval").value).toBe("30");
  });
  it("does not draw visible rows for an offscreen playing item or repeat navigation work on wheel events", () => {
    const app = sidebar(); app.key("list", "End"); app.flushFrames();
    const before = { ...app.el("list").dataset };
    for (let i = 0; i < 30; i++) app.el("list").dispatchEvent(new app.w.WheelEvent("wheel"));
    app.patch({ videos: [{ ...app.state.videos[3]!, position: 1, maxPosition: 1, progress: 0.01, lastPlayedAt: 1000 }] });
    for (const key of ["frames", "patched", "renderSelection", "renderStats", "renderNavigation"]) expect(app.el("list").dataset[key]).toBe(before[key]);
  });
  it("locates a filtered-out filename number, restores the filter and never plays as a side effect", () => {
    const app = sidebar();
    app.w.document.querySelector<HTMLButtonElement>('[data-filter="completed"]')!.click();
    app.key("list", "j", { metaKey: true }); expect(app.w.document.activeElement).toBe(app.el("video-number"));
    app.input("video-number", "５８"); app.el("jump-form").dispatchEvent(new app.w.Event("submit", { bubbles: true, cancelable: true })); app.flushFrames();
    expect(app.el("selected-name").textContent).toBe("058 课程.mp4"); expect(app.el("restore-query").hidden).toBe(false);
    expect(app.actions).toEqual([]);
    app.el("restore-query").click(); expect(app.el("list-count").textContent).toBe("3 个视频 / 共 1000 个");
    app.key("list", "f", { metaKey: true }); expect(app.w.document.activeElement).toBe(app.el("search"));
  });
  it("selects adjacent unfinished videos and exposes recent folders without opening a video", () => {
    const app = sidebar(); app.el("next-unfinished").click();
    expect(app.el("selected-name").textContent).toBe("005 课程.mp4"); app.el("previous-unfinished").click();
    expect(app.el("selected-name").textContent).toBe("004 课程.mp4");
    expect(app.el<HTMLSelectElement>("folder").disabled).toBe(false);
    app.el<HTMLSelectElement>("folder").value = "/Remembered"; app.el("folder").dispatchEvent(new app.w.Event("change"));
    expect(app.actions).toEqual([{ type: "folder", path: "/Remembered" }]);
  });
  it("restores the displayed seek position after cancellation and ignores stale media patches", () => {
    const app = sidebar(); app.expandSelection(); app.input("selected-seek", "50"); expect(app.el("selected-position").textContent).toContain("00:50");
    app.el("selected-seek").dispatchEvent(new app.w.Event("pointercancel", { bubbles: true }));
    expect(app.el<HTMLInputElement>("selected-seek").value).toBe("0");
    app.patch({ scope: 999, videos: [{ ...app.state.videos[3]!, position: 80 }], media: { id: app.state.activeId!, width: 4, height: 4, codec: "wrong" } });
    expect(app.el<HTMLInputElement>("selected-seek").value).toBe("0");
  });
});
