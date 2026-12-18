import { beforeEach, describe, expect, it, vi } from "vitest";

const chat = vi.hoisted(() => ({ state: {} as Record<string, any> }));
const hydrate = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));

vi.mock("../../stores/chatStore", () => ({
  useChatStore: {
    getState: () => chat.state,
    setState: (patch: unknown) => patch,
    subscribe: () => () => undefined,
  },
}));
vi.mock("../../stores/modelStore", () => ({
  useModelStore: {
    getState: () => ({
      models: [
        { key: "model-a", contextWindowTokens: 128_000 },
        { key: "model-b", contextWindowTokens: 1_000_000 },
      ],
      selectedModelKey: "model-a",
      modelByThread: { t2: "model-b" },
    }),
  },
  resolveThreadModelKey: (
    state: { modelByThread: Record<string, string>; selectedModelKey: string },
    threadId: string,
  ) => state.modelByThread[threadId] || state.selectedModelKey,
}));
vi.mock("../../stores/chatActions/threadActionSupport", () => ({ hydrateThreadUsage: hydrate }));
vi.mock("../../platform/invoke", () => ({ invokeCmd: vi.fn() }));

import { contextOf, contextRoles, hydrateUsage } from "./bridgeActivity";

const roleUsage = {
  agent: { contextTokens: 9_000, cumulativeTokens: 40_000 },
  "agent/executor": { contextTokens: 30_000, cumulativeTokens: 90_000 },
  compact: { contextTokens: 2_000, cumulativeTokens: 2_000 },
  subagent: { contextTokens: 5_000, cumulativeTokens: 12_000 },
  harness_reviewer: { contextTokens: 1, cumulativeTokens: 1 },
  "plugin:x": { contextTokens: 1, cumulativeTokens: 1 },
};

beforeEach(() => {
  hydrate.mockClear();
  chat.state = { contextUsageByThread: {} };
});

describe("contextOf", () => {
  it("falls back to {used: 0, limit} from the selected model when there is no usage yet", () => {
    expect(contextOf("t1")).toEqual({ used: 0, limit: 128_000 });
    expect(contextOf("t2")).toEqual({ used: 0, limit: 1_000_000 });
  });

  it("uses the primary role and lists role rows like the usage panel", () => {
    chat.state.contextUsageByThread.t1 = {
      modeSignature: "agent:complex",
      // 目录里有窗口时用目录值，帧里量到的 200K 不覆盖它（contextUsageModel 的口径，P-032）。
      currentSegment: {
        contextTokens: 1,
        contextWindow: 200_000,
        modelKey: "model-a",
        roleUsage,
        cumulativeTokens: 0,
      },
    };
    expect(contextOf("t1")).toEqual({
      used: 30_000,
      limit: 128_000,
      roles: [
        { role: "agent", used: 9_000, total: 40_000 },
        { role: "executor", used: 30_000, total: 90_000 },
        { role: "compact", used: 2_000, total: 2_000 },
        { role: "subagent", used: 5_000, total: 12_000 },
      ],
    });
  });

  it("drops executor rows in Lite and omits roles when there are none", () => {
    expect(contextRoles(roleUsage, true).map((row) => row.role)).toEqual([
      "agent",
      "compact",
      "subagent",
    ]);
    chat.state.contextUsageByThread.t1 = {
      currentSegment: { contextTokens: 7, contextWindow: 0, roleUsage: {}, cumulativeTokens: 7 },
    };
    expect(contextOf("t1")).toEqual({ used: 7, limit: 128_000 });
  });
});

describe("hydrateUsage", () => {
  it("pulls usage once for a conversation that has none", () => {
    hydrateUsage("t1");
    expect(hydrate).toHaveBeenCalledTimes(1);
    expect(hydrate.mock.calls[0][2]).toBe("t1");
    chat.state.contextUsageByThread.t1 = { currentSegment: {} };
    hydrateUsage("t1");
    expect(hydrate).toHaveBeenCalledTimes(1);
  });
});
