import { describe, expect, it } from "vitest";
import { displayToolOutput } from "./toolOutputDisplay";

const t = (key: string, options?: Record<string, unknown>) => `<${key}${JSON.stringify(options)}>`;

describe("sleep 工具卡", () => {
  it("挂起回执显示「将在 HH:MM 唤醒：原因」", () => {
    const wakeAt = new Date(2026, 10, 8, 15, 7).getTime();
    const receipt = JSON.stringify({
      ok: true,
      status: "running",
      background: true,
      worker_id: "call-1",
      seconds: 1200,
      reason: "看部署结果",
      wake_at: "15:07",
      wake_at_ms: wakeAt,
    });
    expect(displayToolOutput("sleep", "{}", receipt, t)).toBe(
      '<worker.bg.sleepWakeAt{"time":"15:07","reason":"看部署结果"}>',
    );
  });

  it("结构化错误照通用规则显示，不套唤醒文案", () => {
    const error = JSON.stringify({
      ok: false,
      error: { code: "sleep_too_short", message: "最短 10 秒" },
    });
    expect(displayToolOutput("sleep", "{}", error, t)).not.toContain("worker.bg.sleepWakeAt");
  });
});
