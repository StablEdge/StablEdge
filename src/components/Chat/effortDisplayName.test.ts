import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";
import enChat from "../../i18n/locales/en-US/chat.json";
import zhChat from "../../i18n/locales/zh-CN/chat.json";
import { effortDisplayName } from "./effortDisplayName";

/** 从扁平语言包取值的最小 t：键不存在时回退 defaultValue。 */
function fakeT(bundle: Record<string, string>): TFunction {
  const lookup = (key: string, opts?: { defaultValue?: string }) =>
    bundle[key] ?? opts?.defaultValue ?? key;
  return lookup as unknown as TFunction;
}

describe("effortDisplayName（U-17）", () => {
  it("英文界面把服务端的中文档名换成英文", () => {
    const t = fakeT(enChat);
    expect(effortDisplayName({ id: "high", display_name: "高" }, t)).toBe("High");
    expect(effortDisplayName({ id: "default", display_name: "默认思考" }, t)).toBe(
      "Default thinking",
    );
  });

  it("中文界面显示中文档名", () => {
    const t = fakeT(zhChat);
    expect(effortDisplayName({ id: "low", display_name: "low" }, t)).toBe("低");
    expect(effortDisplayName({ id: "max", display_name: "max" }, t)).toBe("最大");
    expect(effortDisplayName({ id: "xhigh", display_name: "xhigh" }, t)).toBe("超高");
  });

  it("未知档位回退服务端名称", () => {
    const t = fakeT(enChat);
    expect(effortDisplayName({ id: "ultra", display_name: "超高" }, t)).toBe("超高");
  });
});
