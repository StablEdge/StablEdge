import { describe, expect, it } from "vitest";
import type { ChatModel } from "../../../stores/modelStore";
import { requireAuthorizedAgentModelKey, resolveThinkingWire } from "./agentNode";

const models: ChatModel[] = [
  {
    key: "claude-sonnet",
    label: "Sonnet",
    displayName: "Sonnet",
    thinkingEfforts: [{ id: "medium", display_name: "Medium", is_default: true }],
    defaultThinkingEffortId: "medium",
  },
];

describe("resolveThinkingWire", () => {
  it("关闭档显式发 false，而不是省略字段", () => {
    // sidecar 侧 `enable_thinking` 默认 True，省略只表示"交给模型默认"。这里若发 undefined，
    // 节点上选的"强制关闭"就静默失效——没有报错、没有日志，只是照样思考。
    expect(resolveThinkingWire({ thinking: "off" }, models, "claude-sonnet")).toEqual({
      enableThinking: false,
    });
    // 关了就不该再带强度：两者同时下发时 sidecar 以关为准，但发出去只会让日志难读。
    expect(
      resolveThinkingWire({ thinking: "off", reasoningEffort: "medium" }, models, "claude-sonnet")
        .reasoningEffort,
    ).toBeUndefined();
  });

  it("auto 档沿用模型默认强度，老图没有这个字段时行为不变", () => {
    const auto = resolveThinkingWire({ thinking: "auto" }, models, "claude-sonnet");
    expect(auto).toEqual({ enableThinking: true, reasoningEffort: "medium" });
    expect(resolveThinkingWire({}, models, "claude-sonnet")).toEqual(auto);
  });

  it("模型没有可选档位时不表态", () => {
    // 这一档必须留 undefined 而不是 false：模型自己会不会思考由它决定，我们只是没意见。
    expect(resolveThinkingWire({}, models, "gpt-5")).toEqual({
      enableThinking: undefined,
      reasoningEffort: undefined,
    });
  });
});

describe("requireAuthorizedAgentModelKey", () => {
  it.each(["", "auto", "missing-model"])("rejects unavailable model %j before IPC", (modelKey) => {
    expect(() => requireAuthorizedAgentModelKey(modelKey, models)).toThrow();
  });

  it("accepts a concrete key from the current catalog", () => {
    expect(requireAuthorizedAgentModelKey("claude-sonnet", models)).toBe("claude-sonnet");
  });
});
