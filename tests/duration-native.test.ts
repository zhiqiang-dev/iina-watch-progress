import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createDurationProbe, TIMED_EXEC } from "../src/adapter/duration-probe";

const exec = promisify(execFile);
const ffmpeg = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"].find(existsSync);
const ffprobe = ["/opt/homebrew/bin/ffprobe", "/usr/local/bin/ffprobe"].find(existsSync);
const native = process.platform === "darwin" && ffmpeg && ffprobe ? it : it.skip;

describe("optional native metadata verification (synthetic files only)", () => {
  native("reads unplayed MP4/MKV files with the production arguments and IINA's minimal process environment", async () => {
    const folder = await mkdtemp(join(tmpdir(), "watch-progress-duration-"));
    try {
      const mp4 = join(folder, "01 教程 $(literal).mp4"), mkv = join(folder, "02 教程.mkv");
      await exec(ffmpeg!, ["-v", "error", "-f", "lavfi", "-i", "color=c=black:s=32x32:r=5", "-t", "2.4", "-c:v", "mpeg4", "-an", mp4]);
      await exec(ffmpeg!, ["-v", "error", "-i", mp4, "-c", "copy", mkv]);
      const tools: string[] = [];
      const probe = createDurationProbe({ fileInPath: existsSync, exec: async (file, args) => {
        tools.push(args[6]!);
        try {
          const { stdout, stderr } = await exec(file, args, { encoding: "utf8", timeout: 5000, env: { LC_ALL: "en_US.UTF-8" } });
          return { status: 0, stdout, stderr };
        } catch { return { status: 1, stdout: "", stderr: "" }; }
      } }, existsSync);
      expect(await probe(mp4)).toBeCloseTo(2.4, 1); expect(await probe(mkv)).toBeCloseTo(2.4, 1);
      expect(tools).toContain(ffprobe);
    } finally { await rm(folder, { recursive: true, force: true }); }
  }, 15000);
  native("actually terminates a stalled tool instead of leaving a background process", async () => {
    await expect(exec("/usr/bin/nice", ["-n", "15", "/usr/bin/perl", "-e", TIMED_EXEC, "1", "/bin/sleep", "10"],
      { timeout: 4000, env: { LC_ALL: "en_US.UTF-8" } })).rejects.toMatchObject({ signal: "SIGALRM" });
  }, 5000);
});
