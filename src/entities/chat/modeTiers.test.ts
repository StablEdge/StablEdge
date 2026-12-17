import { describe, expect, it } from "vitest";
import { modeFromSignature } from "../../stores/chatActions/threadActionSupport";
import type { UiChatMode } from "./coreTypes";
import { toModeSignature, toWireChatMode, UI_MODE_FOCUS, UI_MODE_TASK } from "./modeTiers";

describe("modeTiers", () => {
  it("任务档映射为 agent + task_builder，签名与 sidecar 一致", () => {
    expect(toWireChatMode(UI_MODE_TASK)).toEqual({
      chatMode: "agent",
      harness: false,
      taskBuilder: true,
    });
    expect(toModeSignature(UI_MODE_TASK)).toBe("agent:task_builder");
  });

  it("专注档在 wire 上是 Agent Lite，签名单独为 agent:focus", () => {
    expect(toWireChatMode(UI_MODE_FOCUS)).toEqual({
      chatMode: "agent",
      harness: false,
      taskBuilder: false,
    });
    expect(toModeSignature(UI_MODE_FOCUS)).toBe("agent:focus");
  });

  it("每个档位的签名都能还原回同一档位", () => {
    const modes: UiChatMode[] = ["agent", "complex", "chat", "plan", "task", "focus"];
    for (const mode of modes) {
      expect(modeFromSignature(toModeSignature(mode))).toBe(mode);
    }
  });
});
