import { describe, expect, it } from "vitest";
import type { ThreadContextUsage, UsageScope } from "../../../stores/chatState";
import type { ChatModel } from "../../../stores/modelStore";
import { DEFAULT_CONTEXT_WINDOW_TOKENS, getRingContextWindow } from "../../../stores/modelCatalog";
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

  it("目录里有窗口就用目录值，即使 usage 就是当前模型（用户改窗口立刻生效，P-032）", () => {
    const current = scope({ modelKey: SONNET.key, contextWindow: 900_000, contextTokens: 5000 });
    expect(resolveUsageModel(MODELS, SONNET.key, current).contextWindow).toBe(1_000_000);
  });

  it("选了目录里对不上的模型：先用 usage 窗口，没有就用默认值，不取全目录最小值", () => {
    const current = scope({ modelKey: "gone-model", contextWindow: 1_000_000 });
    expect(resolveUsageModel(MODELS, "gone-model", current).contextWindow).toBe(1_000_000);
    expect(resolveUsageModel(MODELS, "gone-model", undefined).contextWindow).toBe(
      DEFAULT_CONTEXT_WINDOW_TOKENS,
    );
  });

  it("目录里没有窗口时退回 usage 的窗口", () => {
    const current = scope({ modelKey: OPUS.key, contextWindow: 180_000 });
    const resolved = resolveUsageModel(MODELS, NO_WINDOW.key, current);
    expect(resolved.modelKey).toBe(NO_WINDOW.key);
    expect(resolved.modelName).toBe("No Window");
    expect(resolved.contextWindow).toBe(180_000);
  });

  it("对话还没选模型时退回 usage 自己的模型，窗口仍先用目录值", () => {
    const current = scope({ modelKey: OPUS.key, contextWindow: 190_000 });
    expect(resolveUsageModel(MODELS, "", current)).toEqual({
      modelKey: OPUS.key,
      modelName: "Claude Opus",
      contextWindow: 200_000,
    });
    const unlisted = scope({ modelKey: "gone-model", contextWindow: 190_000 });
    expect(resolveUsageModel(MODELS, "", unlisted).contextWindow).toBe(190_000);
  });

  it("目录里查不到的模型显示 key，新对话没有 usage 时用目录窗口", () => {
    expect(resolveUsageModel(MODELS, "unknown-model", undefined).modelName).toBe("unknown-model");
    expect(resolveUsageModel(MODELS, SONNET.key, undefined).contextWindow).toBe(1_000_000);
  });
});

describe("getRingContextWindow", () => {
  it("选中的模型带窗口就用它", () => {
    expect(getRingContextWindow(MODELS, SONNET.key)).toBe(1_000_000);
  });

  it("选了但对不上或没有窗口时用默认值，不拿全目录最小值", () => {
    expect(getRingContextWindow(MODELS, "gone-model")).toBe(DEFAULT_CONTEXT_WINDOW_TOKENS);
    expect(getRingContextWindow(MODELS, NO_WINDOW.key)).toBe(DEFAULT_CONTEXT_WINDOW_TOKENS);
  });

  it("完全没选模型时取目录最小窗口，目录没有窗口时用默认值", () => {
    const wide = { ...OPUS, key: "wide", contextWindowTokens: 400_000 };
    expect(getRingContextWindow([SONNET, wide, NO_WINDOW], "")).toBe(400_000);
    expect(getRingContextWindow([NO_WINDOW], "")).toBe(DEFAULT_CONTEXT_WINDOW_TOKENS);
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
