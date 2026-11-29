import { folderPath, isVideo, mediaId, normalizePath } from "./media-identity";

export interface MediaItem { id: string; path: string; playlistIndex?: number; }
export interface ListedFile { filename: string; isDir: boolean; }

export class FolderListingCache {
  private readonly entries = new Map<string, { at: number; files: ListedFile[] } | { at: number; error: unknown }>();
  private fileCount = 0;
  constructor(private readonly read: (path: string) => ListedFile[], private readonly ttl = 5000,
    private readonly maxFolders = 8, private readonly maxFiles = 20_000) {}
  list(path: string, now: number, force = false): ListedFile[] {
    const cached = this.entries.get(path);
    const age = cached ? now - cached.at : -1;
    if (!force && cached && age >= 0 && age < ("error" in cached ? Math.min(this.ttl, 1000) : this.ttl)) {
      this.entries.delete(path);
      this.entries.set(path, cached);
      if ("error" in cached) throw cached.error;
      return cached.files;
    }
    this.remove(path);
    try {
      const files = this.read(path);
      if (!Array.isArray(files)) throw new Error("文件夹不可访问");
      if (files.length <= this.maxFiles) {
        this.entries.set(path, { at: now, files });
        this.fileCount += files.length;
        this.trim();
      }
      return files;
    } catch (error) {
      this.entries.set(path, { at: now, error });
      this.trim();
      throw error;
    }
  }
  private remove(path: string): void {
    const entry = this.entries.get(path);
    if (entry && "files" in entry) this.fileCount -= entry.files.length;
    this.entries.delete(path);
  }
  private trim(): void {
    while (this.entries.size > Math.max(0, this.maxFolders) || this.fileCount > this.maxFiles) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.remove(oldest.value);
    }
  }
}

export function playlistItems(entries: { filename: string }[], cwd?: string): MediaItem[] {
  const seen = new Set<string>();
  return entries.flatMap((entry, playlistIndex) => {
    const path = normalizePath(entry.filename, cwd);
    if (!path || !isVideo(path) || seen.has(path)) return [];
    seen.add(path);
    return [{ id: mediaId(path), path, playlistIndex }];
  });
}

/** The folder count includes direct sibling videos, even if IINA's playlist is partial. */
export function includeFolder(items: MediaItem[], folder: string, files: ListedFile[]): MediaItem[] {
  const byPath = new Map(items.map(item => [item.path, item]));
  for (const file of files) {
    if (file.isDir || !file.filename || file.filename.includes("/") || !isVideo(file.filename)) continue;
    const path = normalizePath(`${folder}/${file.filename}`);
    if (path && !byPath.has(path)) byPath.set(path, { id: mediaId(path), path });
  }
  return [...byPath.values()].filter(item => folderPath(item.path) === folder);
}
