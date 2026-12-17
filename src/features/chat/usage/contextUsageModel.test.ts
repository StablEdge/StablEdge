import { describe, expect, it } from "vitest";
import type { ThreadContextUsage, UsageScope } from "../../../stores/chatState";
import type { ChatModel } from "../../../stores/modelStore";
import { primaryContextTokens, resolveUsageModel } from "./contextUsageModel";

const OPUS: ChatModel = {
  key: "claude-opus",
  label: "Claude Opus",
  displayName: "Claude Opus",
  contextWindowTokens: 200_000,
};
const SONNET: ChatModel = {
  key: "claude-sonnet",
  label: "Claude Sonnet",
  displayName: "Claude Sonnet",
  contextWindowTokens: 1_000_000,
};
const NO_WINDOW: ChatModel = { key: "no-window", label: "No Window", displayName: "No Window" };
const MODELS = [OPUS, SONNET, NO_WINDOW];

function scope(partial: Partial<UsageScope>): UsageScope {
  return { contextTokens: 0, contextWindow: 0, modelKey: "", cumulativeTokens: 0, ...partial };
}

function usage(partial: Partial<ThreadContextUsage>): ThreadContextUsage {
  return {
    currentSegmentId: "segment-1",
    modeSignature: "agent:complex",
    currentSegment: scope({}),
    lifetime: scope({}),
    ...partial,
  };
}

describe("resolveUsageModel", () => {
  it("跟随对话当前选择的模型，而不是上一次 usage 的模型", () => {
    const current = scope({ modelKey: OPUS.key, contextWindow: 200_000, contextTokens: 5000 });
    expect(resolveUsageModel(MODELS, SONNET.key, current)).toEqual({
      modelKey: SONNET.key,
      modelName: "Claude Sonnet",
      contextWindow: 1_000_000,
    });
  });

  it("usage 就是当前模型时采用实测窗口", () => {
    const current = scope({ modelKey: SONNET.key, contextWindow: 900_000, contextTokens: 5000 });
    expect(resolveUsageModel(MODELS, SONNET.key, current).contextWindow).toBe(900_000);
  });

  it("目录里没有窗口时退回 usage 的窗口", () => {
    const current = scope({ modelKey: OPUS.key, contextWindow: 180_000 });
    const resolved = resolveUsageModel(MODELS, NO_WINDOW.key, current);
    expect(resolved.modelKey).toBe(NO_WINDOW.key);
    expect(resolved.modelName).toBe("No Window");
    expect(resolved.contextWindow).toBe(180_000);
  });

  it("对话还没选模型时退回 usage 自己的模型与窗口", () => {
    const current = scope({ modelKey: OPUS.key, contextWindow: 190_000 });
    expect(resolveUsageModel(MODELS, "", current)).toEqual({
      modelKey: OPUS.key,
      modelName: "Claude Opus",
      contextWindow: 190_000,
    });
  });

  it("目录里查不到的模型显示 key，新对话没有 usage 时用目录窗口", () => {
    expect(resolveUsageModel(MODELS, "unknown-model", undefined).modelName).toBe("unknown-model");
    expect(resolveUsageModel(MODELS, SONNET.key, undefined).contextWindow).toBe(1_000_000);
  });
});

describe("primaryContextTokens", () => {
  it("Lite 优先取 agent 角色的占用", () => {
    const value = usage({
      modeSignature: "agent:lite",
      currentSegment: scope({
        contextTokens: 9000,
        roleUsage: {
          agent: { contextTokens: 3000, cumulativeTokens: 3000, modelKey: OPUS.key },
          "agent/executor": { contextTokens: 7000, cumulativeTokens: 7000, modelKey: OPUS.key },
        },
      }),
    });
    expect(primaryContextTokens(value)).toBe(3000);
  });

  it("Complex 优先取 agent/executor 角色的占用", () => {
    const value = usage({
      currentSegment: scope({
        contextTokens: 9000,
        roleUsage: {
          agent: { contextTokens: 3000, cumulativeTokens: 3000, modelKey: OPUS.key },
          "agent/executor": { contextTokens: 7000, cumulativeTokens: 7000, modelKey: OPUS.key },
        },
      }),
    });
    expect(primaryContextTokens(value)).toBe(7000);
  });

  it("没有角色明细时退回分段占用，没有用量时为 0", () => {
    expect(primaryContextTokens(usage({ currentSegment: scope({ contextTokens: 4200 }) }))).toBe(
      4200,
    );
    expect(primaryContextTokens(undefined)).toBe(0);
  });
});
