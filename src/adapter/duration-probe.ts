import { isVideo, normalizePath } from "../core/media-identity";

type ExecPort = Pick<IINA.API.Utils, "exec" | "fileInPath">;
// alarm survives exec: a stalled metadata tool is terminated, not merely ignored.
export const TIMED_EXEC = "alarm shift @ARGV; exec { $ARGV[0] } @ARGV; exit 127;";
export const PROBE_TIMEOUT_SECONDS = 2;

function positive(value: unknown): number | undefined {
  if (typeof value !== "number" && typeof value !== "string") return;
  const duration = Number(value);
  return Number.isFinite(duration) && duration > 0 ? duration : undefined;
}
export function parseProbeDuration(text: string): number | undefined {
  try {
    const data = JSON.parse(text);
    return positive(data?.format?.duration) ?? (Array.isArray(data?.streams) ?
      data.streams.reduce((max: number | undefined, stream: { duration?: unknown }) => {
        const duration = positive(stream?.duration);
        return duration === undefined ? max : Math.max(max ?? 0, duration);
      }, undefined) : undefined);
  } catch { return; }
}

/** Read metadata only; never open a player, decode frames, or interpolate paths into shell code. */
export function createDurationProbe(utils: ExecPort | undefined, exists: (path: string) => boolean): (path: string) => Promise<number | undefined> {
  let discovered = false, available = false, mdls = false, ffprobe: string | undefined;
  const has = (path: string) => { try { return utils?.fileInPath(path) === true; } catch { return false; } };
  async function run(binary: string, args: string[]): Promise<string | undefined> {
    try {
      const result = await utils!.exec("/usr/bin/nice", ["-n", "15", "/usr/bin/perl", "-e", TIMED_EXEC,
        String(PROBE_TIMEOUT_SECONDS), binary, ...args]);
      return result?.status === 0 && typeof result.stdout === "string" ? result.stdout : undefined;
    } catch { return; }
  }
  return async path => {
    if (!utils || normalizePath(path) !== path || !isVideo(path)) return;
    if (!discovered) {
      discovered = true;
      available = has("/usr/bin/nice") && has("/usr/bin/perl");
      mdls = has("/usr/bin/mdls");
      ffprobe = ["/opt/homebrew/bin/ffprobe", "/usr/local/bin/ffprobe"].find(has);
    }
    if (!available || !exists(path)) return;
    if (mdls) {
      const duration = positive(await run("/usr/bin/mdls", ["-raw", "-nullMarker", "", "-name", "kMDItemDurationSeconds", path]));
      if (duration !== undefined) return duration;
    }
    if (!ffprobe) return;
    const output = await run(ffprobe, ["-v", "quiet", "-threads", "1", "-protocol_whitelist", "file,pipe",
      "-probesize", "1048576", "-analyzeduration", "1000000", "-show_entries", "format=duration:stream=duration",
      "-of", "json", "-i", path]);
    return output === undefined ? undefined : parseProbeDuration(output);
  };
}
