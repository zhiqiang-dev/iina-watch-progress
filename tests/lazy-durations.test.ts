import { afterEach, describe, expect, it, vi } from "vitest";
import { LazyDurations, MAX_DURATION_REQUESTS } from "../src/core/lazy-durations";

const file = (id: string) => ({ id, path: `/Course/${id}.mp4` });
afterEach(() => vi.useRealTimers());
function worker(probe = vi.fn(async (_path: string) => 100 as number | undefined)) {
  vi.useFakeTimers(); vi.setSystemTime(1_000_000);
  const durations = new Map<string, number>();
  const accept = vi.fn((id: string, duration: number) => { durations.set(id, duration); });
  return { probe, durations, accept, loader: new LazyDurations(probe, id => !durations.has(id), accept) };
}
describe("global lazy duration worker", () => {
  it("does no startup work, serializes visible requests and deduplicates across windows", async () => {
    const app = worker(); await vi.advanceTimersByTimeAsync(10000); expect(app.probe).not.toHaveBeenCalled();
    app.loader.request("one", [file("1"), file("2")]); app.loader.request("two", [file("1"), file("3")]);
    await vi.advanceTimersByTimeAsync(249); expect(app.probe).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(501);
    expect(app.probe.mock.calls.map(([path]) => path)).toEqual(["/Course/1.mp4", "/Course/3.mp4", "/Course/2.mp4"]);
    expect(app.accept).toHaveBeenCalledTimes(3); expect(vi.getTimerCount()).toBe(0);
  });
  it("replaces scrolling work, cancels hidden views, and discards an obsolete in-flight result", async () => {
    let resolve!: (value: number) => void;
    const app = worker(vi.fn(() => new Promise<number>(done => { resolve = done; })));
    app.loader.request("one", [file("1")]); app.loader.request("one", [file("2")]);
    await vi.advanceTimersByTimeAsync(250); expect(app.probe).toHaveBeenCalledExactlyOnceWith("/Course/2.mp4");
    app.loader.request("one", []); resolve(100); await vi.advanceTimersByTimeAsync(1000);
    expect(app.accept).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
    app.loader.request("one", [file("3")]); app.loader.request("one", []);
    await vi.advanceTimersByTimeAsync(1000); expect(app.probe).toHaveBeenCalledTimes(1);
  });
  it("does not overwrite a duration learned from actual playback while probing", async () => {
    let resolve!: (value: number) => void;
    const app = worker(vi.fn(() => new Promise<number>(done => { resolve = done; })));
    app.loader.request("one", [file("1")]); await vi.advanceTimersByTimeAsync(250);
    app.durations.set("1", 120); resolve(100); await vi.advanceTimersByTimeAsync(0);
    expect(app.accept).not.toHaveBeenCalled(); expect(app.durations.get("1")).toBe(120);
  });
  it("backs off failed files without stopping later rows or spinning retry timers", async () => {
    const app = worker(vi.fn(async (path: string) => path.endsWith("1.mp4") ? undefined : 100));
    app.loader.request("one", [file("1"), file("2")]); await vi.advanceTimersByTimeAsync(1000);
    expect(app.probe).toHaveBeenCalledTimes(2); expect(app.durations.get("2")).toBe(100); expect(vi.getTimerCount()).toBe(0);
    app.loader.request("two", [file("1")]); await vi.advanceTimersByTimeAsync(20000); expect(app.probe).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5 * 60_000); app.loader.request("one", [file("1")]);
    await vi.advanceTimersByTimeAsync(250); expect(app.probe).toHaveBeenCalledTimes(3);
  });
  it("bounds a viewport's queue even if its sender supplies a huge list", async () => {
    const app = worker(); app.loader.request("one", Array.from({ length: 10000 }, (_, index) => file(String(index))));
    await vi.runAllTimersAsync(); expect(app.probe).toHaveBeenCalledTimes(MAX_DURATION_REQUESTS);
  });
});
