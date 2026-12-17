/** `llm_retry`（问题 1B 守护重试）状态条目 handler 单测。 */
import { describe, expect, it, vi } from "vitest";
import { handleLlmRetry } from "./streamMisc";
import type { StreamContext } from "./streamSegments";
import type { ChatState } from "../chatState";

function createCtx() {
  const state = {
    segmentsByThread: {},
    statusText: "",
    statusTextByThread: {},
    activeThreadId: "thread-1",
  } as Partial<ChatState> as ChatState;
  const set = vi.fn((updater: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
    const partial = typeof updater === "function" ? updater(state) : updater;
    Object.assign(state, partial);
  });
  const ctx: StreamContext = {
    threadId: "thread-1",
    assistantTurnId: "turn-a",
    get: () => state,
    set,
    scheduleSave: vi.fn(),
  };
  return { state, ctx };
}

describe("handleLlmRetry", () => {
  it("surfaces retry progress through the status text channel", () => {
    const { state, ctx } = createCtx();
    handleLlmRetry(
      {
        source: "agent",
        attempt: 2,
        max_attempts: 3,
        delay_seconds: 8,
        error_type: "ReadTimeout",
        message: "read timed out",
      },
      ctx,
    );
    expect(state.statusText).toBe("@i18n:status.llmRetry:2:3");
  });

  it("ignores malformed payloads", () => {
    const { state, ctx } = createCtx();
    handleLlmRetry({ attempt: 0, max_attempts: 0 }, ctx);
    expect(state.statusText).toBe("");
  });

  it("renders quiet planning text for harness-source retries (no n/N)", () => {
    const { state, ctx } = createCtx();
    handleLlmRetry(
      {
        source: "harness",
        attempt: 1,
        max_attempts: 3,
        delay_seconds: 2,
        error_type: "RuntimeError",
        message: "bad gateway",
      },
      ctx,
    );
    // 辅助节点重试不复用主回答「调用超时，自动重试中 (n/N)」。
    expect(state.statusText).toBe("@i18n:status.harnessRetry");
    expect(state.statusText).not.toContain("1/3");
  });
});
