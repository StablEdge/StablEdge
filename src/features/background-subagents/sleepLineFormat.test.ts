import { describe, expect, it } from "vitest";
import { countdownText, sleepDurationText } from "./sleepLineState";

const WAKE_AT = 1_800_000_000_000;
const SECOND = 1000;

describe("sleep 倒计时与时长文案", () => {
  it("mm:ss，60 分钟显示 60:00，不足 1 秒向上取整，到点后不出现负数", () => {
    expect(countdownText(WAKE_AT, WAKE_AT - 3600 * SECOND)).toBe("60:00");
    expect(countdownText(WAKE_AT, WAKE_AT - 65 * SECOND)).toBe("01:05");
    expect(countdownText(WAKE_AT, WAKE_AT - 1)).toBe("00:01");
    expect(countdownText(WAKE_AT, WAKE_AT + 5 * SECOND)).toBe("00:00");
  });

  it("预定时长按整小时 / 整分钟 / 秒 / 分秒取文案", () => {
    const t = (key: string, options?: Record<string, unknown>) =>
      `${key}${JSON.stringify(options)}`;
    expect(sleepDurationText(t, 3600)).toBe('status.sleepDurationHours{"count":1}');
    expect(sleepDurationText(t, 300)).toBe('status.sleepDurationMinutes{"count":5}');
    expect(sleepDurationText(t, 45)).toBe('status.sleepDurationSeconds{"count":45}');
    expect(sleepDurationText(t, 90)).toBe(
      'status.sleepDurationMinutesSeconds{"minutes":1,"seconds":30}',
    );
  });
});
