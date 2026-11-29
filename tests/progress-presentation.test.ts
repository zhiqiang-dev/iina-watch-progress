import { describe, expect, it } from "vitest";
import { formatTime, formatRowTime, positionRatio, remainingTime, recentTime, progressDescription } from "../src/ui/progress-presentation";
import { createRecord } from "../src/core/progress-engine";

describe("progress presentation", () => {
  it("fills the shared time columns without trailing blank space for short or unknown times", () => {
    expect(formatRowTime(0, 5)).toBe("00:00"); expect(formatRowTime(0, 5, true)).toBe("--:--");
    expect(formatRowTime(25, 8)).toBe("00:00:25"); expect(formatRowTime(3661, 8)).toBe("01:01:01");
    expect(formatRowTime(25, 9)).toBe("000:00:25"); expect(formatRowTime(360000, 9)).toBe("100:00:00");
    expect(formatRowTime(0, 9, true)).toBe("---:--:--");
  });
  it("distinguishes the last position from historical progress after rewinding", () => {
    const record = { ...createRecord("/Course/01.mp4", 1), duration: 100, position: 20, maxPosition: 80, progress: 0.8 };
    expect(positionRatio(record.position, record.duration)).toBe(0.2);
    expect(progressDescription(record)).toContain("历史最远 01:20 / 01:40");
    expect(progressDescription(record)).not.toContain("%");
    expect(remainingTime(record.position, record.duration)).toBe("剩余 01:20");
  });
  it("formats unknown, zero, over-duration, and hour-long media safely", () => {
    expect(formatTime(0, true)).toBe("—"); expect(formatTime(3661)).toBe("01:01:01");
    expect(formatTime(0)).toBe("00:00"); expect(formatTime(9)).toBe("00:09"); expect(formatTime(609)).toBe("10:09");
    expect(formatTime(360000)).toBe("100:00:00");
    expect(positionRatio(120, 100)).toBe(1); expect(positionRatio(20, 0)).toBe(0);
    expect(remainingTime(120, 100)).toBe("剩余 00:00"); expect(remainingTime(0, 0)).toBe("时长未知");
    expect(recentTime(0)).toBe("未观看"); expect(recentTime(1000, 2000)).toBe("刚刚");
  });
});
