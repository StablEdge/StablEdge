import { describe, expect, it } from "vitest";
import { THINKING_BUTTON, thinkingButtonMode } from "./modelCatalog";
import { parseModelCatalog } from "./modelCatalogParse";

const wire = (capabilities: Record<string, unknown> = {}) => ({
  models: [{ model_key: "m", display_name: "M", capabilities }],
});

describe("思考能力扁平字段（P-010，capabilities.has_thinking 等）", () => {
  it("没有字段时为 undefined，按钮照现状", () => {
    const [model] = parseModelCatalog(wire()).models;
    expect(model.thinking).toBeUndefined();
    expect(thinkingButtonMode(model.thinking)).toBe(THINKING_BUTTON.NORMAL);
  });

  it("只留布尔值的键并折成驼峰；全都不是布尔值时当没有；不认 thinking_forced 和旧的 thinking 对象", () => {
    const [kept] = parseModelCatalog(
      wire({
        has_thinking: true,
        thinking_forced: true,
        supports_thinking_disabled: "no",
        default_thinking: false,
      }),
    ).models;
    expect(kept.thinking).toEqual({ supported: true, defaultOn: false });
    const [none] = parseModelCatalog(wire({ has_thinking: null })).models;
    expect(none.thinking).toBeUndefined();
    const [legacy] = parseModelCatalog(
      wire({ thinking: { supported: true, can_disable: false } }),
    ).models;
    expect(legacy.thinking).toBeUndefined();
  });

  it("强制思考按 has_thinking + supports_thinking_disabled=false 下发时锁在开", () => {
    const [model] = parseModelCatalog(
      wire({ has_thinking: true, supports_thinking_disabled: false }),
    ).models;
    expect(model.thinking).toEqual({ supported: true, canDisable: false });
    expect(thinkingButtonMode(model.thinking)).toBe(THINKING_BUTTON.LOCKED_ON);
  });

  it("明确不支持 → 隐藏；支持且关不掉 → 锁在开；其余照现状", () => {
    expect(thinkingButtonMode({ supported: false })).toBe(THINKING_BUTTON.HIDDEN);
    expect(thinkingButtonMode({ supported: true, canDisable: false })).toBe(
      THINKING_BUTTON.LOCKED_ON,
    );
    expect(thinkingButtonMode({ supported: true, canDisable: true, defaultOn: false })).toBe(
      THINKING_BUTTON.NORMAL,
    );
    // 能不能关不知道时不锁。
    expect(thinkingButtonMode({ supported: true })).toBe(THINKING_BUTTON.NORMAL);
  });
});

describe("capabilities.source 与上下文窗口（P-015）", () => {
  it("source 只留非空字符串，host 原样保留", () => {
    const [model] = parseModelCatalog(
      wire({ source: { provider_id: "qwen", provider_name: "", host: "dashscope.aliyuncs.com" } }),
    ).models;
    expect(model.source).toEqual({ providerId: "qwen", host: "dashscope.aliyuncs.com" });
    const [none] = parseModelCatalog(wire({ source: { host: " " } })).models;
    expect(none.source).toBeUndefined();
  });

  it("上下文窗口 null / 0 / 缺省都算不知道", () => {
    for (const value of [null, 0, undefined]) {
      const [model] = parseModelCatalog(wire({ context_window_tokens: value })).models;
      expect(model.contextWindowTokens).toBeUndefined();
    }
    const [known] = parseModelCatalog(wire({ context_window_tokens: 131072 })).models;
    expect(known.contextWindowTokens).toBe(131072);
  });
});
