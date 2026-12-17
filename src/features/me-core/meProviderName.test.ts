import { describe, expect, it } from "vitest";
import { providerDisplayName } from "./meProviderName";

const PRESET = {
  label: "Qwen",
  display_names: { "zh-CN": "通义千问", "en-US": "Qwen" },
};

describe("providerDisplayName（P-026）", () => {
  it("自动带出的中文名在英文界面显示英文名", () => {
    expect(providerDisplayName({ id: "qwen", name: "通义千问" }, PRESET, "en-US")).toBe("Qwen");
  });

  it("中文界面显示中文名", () => {
    expect(providerDisplayName({ id: "qwen", name: "Qwen" }, PRESET, "zh-CN")).toBe("通义千问");
  });

  it("没有这个语种的名字时用接口按语种挑好的 label", () => {
    expect(providerDisplayName({ id: "qwen", name: "通义千问" }, PRESET, "ja-JP")).toBe("Qwen");
  });

  it("名字为空时用预设名", () => {
    expect(providerDisplayName({ id: "qwen", name: "" }, PRESET, "en-US")).toBe("Qwen");
  });

  it("没传 name 时 MH 读回 provider id，也当自动名", () => {
    expect(providerDisplayName({ id: "qwen-2", name: "qwen-2" }, PRESET, "zh-CN")).toBe("通义千问");
  });

  it("用户改过的名字原样显示", () => {
    expect(providerDisplayName({ id: "qwen", name: "公司千问" }, PRESET, "en-US")).toBe("公司千问");
  });

  it("老 wheel 没有 display_names 时只认 label", () => {
    const old = { label: "通义千问" };
    expect(providerDisplayName({ id: "qwen", name: "通义千问" }, old, "zh-CN")).toBe("通义千问");
    expect(providerDisplayName({ id: "q", name: "" }, old, "en-US")).toBe("通义千问");
  });

  it("没有预设时用名字，名字也没有用 id", () => {
    expect(providerDisplayName({ id: "my-gw", name: "网关" }, undefined, "en-US")).toBe("网关");
    expect(providerDisplayName({ id: "my-gw", name: "" }, null, "en-US")).toBe("my-gw");
  });

  it("自定义类型没起名（存的是类型 id）：显示当前语言的类型名；起了名的原样显示", () => {
    const gw = { id: "my-gw", type: "openai_compat", name: "openai_compat" };
    expect(providerDisplayName(gw, null, "en-US", "OpenAI compatible")).toBe("OpenAI compatible");
    expect(providerDisplayName(gw, undefined, "zh-CN", "OpenAI 兼容")).toBe("OpenAI 兼容");
    expect(
      providerDisplayName({ ...gw, name: "公司网关" }, null, "en-US", "OpenAI compatible"),
    ).toBe("公司网关");
  });
});
