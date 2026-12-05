import { describe, expect, it, vi } from "vitest";
import { createDurationProbe, parseProbeDuration, PROBE_TIMEOUT_SECONDS, TIMED_EXEC } from "../src/adapter/duration-probe";

function port(mdls = true, ffprobe = true) {
  return { fileInPath: vi.fn((path: string) => ["/usr/bin/nice", "/usr/bin/perl"].includes(path) ||
    (mdls && path === "/usr/bin/mdls") || (ffprobe && path === "/opt/homebrew/bin/ffprobe")),
  exec: vi.fn(async (_file: string, _args: string[]) => ({ status: 0, stdout: "(null)", stderr: "" })) };
}
describe("duration metadata adapter", () => {
  it("defers tool discovery and prefers cached macOS metadata without invoking ffprobe", async () => {
    const api = port(), probe = createDurationProbe(api, () => true);
    expect(api.fileInPath).not.toHaveBeenCalled(); expect(api.exec).not.toHaveBeenCalled();
    api.exec.mockResolvedValue({ status: 0, stdout: "1530.250\n", stderr: "" });
    expect(await probe("/Course/01.mp4")).toBe(1530.25);
    expect(api.exec).toHaveBeenCalledExactlyOnceWith("/usr/bin/nice", ["-n", "15", "/usr/bin/perl", "-e", TIMED_EXEC,
      String(PROBE_TIMEOUT_SECONDS), "/usr/bin/mdls", "-raw", "-nullMarker", "", "-name", "kMDItemDurationSeconds", "/Course/01.mp4"]);
  });
  it("falls back to bounded ffprobe metadata and passes unusual names as literal arguments", async () => {
    const api = port(), path = '/Course/含 空格 "$(touch nope)`x`\n01.mkv';
    api.exec.mockResolvedValueOnce({ status: 0, stdout: "(null)", stderr: "" })
      .mockResolvedValueOnce({ status: 0, stdout: '{"format":{"duration":"42.5"}}', stderr: "" });
    expect(await createDurationProbe(api, () => true)(path)).toBe(42.5);
    expect(api.exec.mock.calls[1]?.[1]).toEqual(["-n", "15", "/usr/bin/perl", "-e", TIMED_EXEC, "2",
      "/opt/homebrew/bin/ffprobe", "-v", "quiet", "-threads", "1", "-protocol_whitelist", "file,pipe", "-probesize", "1048576",
      "-analyzeduration", "1000000", "-show_entries", "format=duration:stream=duration", "-of", "json", "-i", path]);
  });
  it("keeps failures unknown and tolerates absent tools or unsupported hosts", async () => {
    expect(await createDurationProbe(undefined, () => true)("/Course/01.mp4")).toBeUndefined();
    const api = port(false, false);
    expect(await createDurationProbe(api, () => true)("/Course/01.mp4")).toBeUndefined(); expect(api.exec).not.toHaveBeenCalled();
    const failing = port(); failing.exec.mockRejectedValue(new Error("Unavailable"));
    expect(await createDurationProbe(failing, () => true)("/Course/01.mp4")).toBeUndefined();
    failing.exec.mockResolvedValue({ status: 14, stdout: "100", stderr: "" });
    expect(await createDurationProbe(failing, () => true)("/Course/01.mp4")).toBeUndefined();
  });
  it("rejects network/relative paths and missing files without starting a tool", async () => {
    const api = port(), probe = createDurationProbe(api, () => false);
    for (const path of ["https://host/a.mp4", "relative.mp4", "/A/../B.mp4", "/Course/a.mp3", "/Course/01.mp4"])
      expect(await probe(path)).toBeUndefined();
    expect(api.exec).not.toHaveBeenCalled();
  });
  it("uses valid container duration or the longest valid stream and rejects malformed results", () => {
    expect(parseProbeDuration('{"format":{"duration":"45.25"},"streams":[{"duration":"40"}]}')).toBe(45.25);
    expect(parseProbeDuration('{"format":{"duration":"N/A"},"streams":[{"duration":"20"},{"duration":"40.25"}]}')).toBe(40.25);
    for (const text of ["bad", "null", "{}", '{"format":{"duration":"Infinity"}}', '{"format":{"duration":-1}}', '{"format":{"duration":0}}'])
      expect(parseProbeDuration(text)).toBeUndefined();
  });
});
