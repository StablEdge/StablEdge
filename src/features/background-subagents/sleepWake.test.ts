import { describe, expect, it } from "vitest";
import { SLEEP_WAKE_AT_KEY, sleepWakeLabel, wakeClock } from "./sleepWake";

const t = (key: string, options?: Record<string, unknown>) => `${key}${JSON.stringify(options)}`;

describe("sleep 唤醒文案", () => {
  it("唤醒时刻按本地时间显示为 HH:MM，个位补零", () => {
    const at = new Date(2026, 10, 8, 9, 5, 30).getTime();
    expect(wakeClock(at)).toBe("09:05");
  });

  it("无效时刻返回空串", () => {
    expect(wakeClock(Number.NaN)).toBe("");
    expect(wakeClock(0)).toBe("");
  });

  it("文案带唤醒时刻与原因；拿不到时刻时只显示原因", () => {
    const at = new Date(2026, 10, 8, 14, 30).getTime();
    expect(sleepWakeLabel(t, at, "看部署结果")).toBe(
      `${SLEEP_WAKE_AT_KEY}{"time":"14:30","reason":"看部署结果"}`,
    );
    expect(sleepWakeLabel(t, Number("not-a-number"), "看部署结果")).toBe("看部署结果");
  });
});
