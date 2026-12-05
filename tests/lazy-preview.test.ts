import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";

let html: string, preview: string, sidebar: string, dom: JSDOM | undefined;
beforeAll(async () => {
  html = await readFile("src/ui/sidebar/index.html", "utf8");
  const bundle = async (entry: string) => (await build({ entryPoints: [entry], bundle: true, write: false,
    format: "iife", target: "safari14" })).outputFiles[0]!.text;
  [preview, sidebar] = await Promise.all([bundle("src/ui/preview.ts"), bundle("src/ui/sidebar/index.ts")]);
});
afterEach(() => { dom?.window.close(); vi.useRealTimers(); });
describe("bundled lazy-duration preview", () => {
  it("gradually fills visible durations, keeps unwatched status and loads the end only after scrolling", async () => {
    vi.useFakeTimers();
    dom = new JSDOM(html, { url: "https://preview.test/?count=1000&lazy=1", runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window, list = w.document.getElementById("list")!, frames = new Map<number, FrameRequestCallback>();
    let frameId = 0;
    Object.defineProperty(list, "clientHeight", { value: 350 });
    Object.assign(w, { ResizeObserver: class { observe() {} }, setTimeout, clearTimeout,
      requestAnimationFrame: (callback: FrameRequestCallback) => { frames.set(++frameId, callback); return frameId; },
      cancelAnimationFrame: (id: number) => frames.delete(id) });
    const paint = () => { for (const [id, callback] of [...frames]) { frames.delete(id); callback(0); } };
    w.eval(preview); w.eval(sidebar); paint();
    const durations = () => [...list.querySelectorAll(".row-duration")].map(node => node.textContent);
    expect(durations()).toContain("--:--");
    await vi.advanceTimersByTimeAsync(1499); paint(); expect(durations()).toContain("--:--");
    await vi.advanceTimersByTimeAsync(3001); paint(); expect(durations()).not.toContain("--:--");
    expect(list.querySelector('.video-row[data-status="unwatched"] .row-duration')?.textContent).toBe("50:10");
    list.dispatchEvent(new w.KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true })); paint();
    expect(w.document.getElementById("selected-name")?.textContent).toBe("1000. 视频 1000.mp4");
    expect(durations()).toContain("--:--");
    await vi.advanceTimersByTimeAsync(399); paint(); expect(durations()).toContain("--:--");
    await vi.advanceTimersByTimeAsync(4001); paint(); expect(durations()).not.toContain("--:--");
    expect(list.querySelectorAll(".video-row").length).toBeLessThan(20);
  });
});
