import { describe, expect, it, vi } from "vitest";
import { FolderListingCache } from "../src/core/playlist-service";

const files = (count = 1) => Array.from({ length: count }, (_, index) => ({ filename: `${index}.mp4`, isDir: false }));

describe("bounded folder scan cache", () => {
  it("reuses multiple folders and evicts the least recently used folder", () => {
    const read = vi.fn(() => files());
    const cache = new FolderListingCache(read, 5000, 2);
    cache.list("/A", 0); cache.list("/B", 1); cache.list("/A", 2); cache.list("/C", 3);
    expect(read).toHaveBeenCalledTimes(3);
    cache.list("/A", 4); cache.list("/B", 5);
    expect(read).toHaveBeenCalledTimes(4);
    expect(read.mock.calls.at(-1)).toEqual(["/B"]);
  });
  it("bounds total cached entries and bypasses an oversized directory", () => {
    const read = vi.fn((path: string) => files(path === "/Huge" ? 5 : 2));
    const cache = new FolderListingCache(read, 5000, 8, 4);
    cache.list("/A", 0); cache.list("/B", 1); cache.list("/C", 2); cache.list("/B", 3);
    expect(read).toHaveBeenCalledTimes(3);
    cache.list("/A", 4);
    expect(read).toHaveBeenCalledTimes(4);
    cache.list("/Huge", 5); cache.list("/Huge", 6); cache.list("/A", 7);
    expect(read).toHaveBeenCalledTimes(6);
  });
  it("refreshes on TTL expiry, force refresh and clock rollback", () => {
    const read = vi.fn(() => files());
    const cache = new FolderListingCache(read);
    cache.list("/A", 100); cache.list("/A", 4999); cache.list("/A", 5100);
    cache.list("/A", 5101, true); cache.list("/A", 5000);
    expect(read).toHaveBeenCalledTimes(4);
  });
  it("briefly caches errors including undefined and retries recovered directories", () => {
    let offline = true;
    const read = vi.fn(() => { if (offline) throw undefined; return files(); });
    const cache = new FolderListingCache(read);
    for (const now of [0, 500]) {
      let threw = false;
      try { cache.list("/A", now); } catch { threw = true; }
      expect(threw).toBe(true);
    }
    expect(read).toHaveBeenCalledTimes(1);
    offline = false;
    expect(cache.list("/A", 1000)).toHaveLength(1);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
