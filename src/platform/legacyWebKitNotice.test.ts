import { describe, expect, it } from "vitest";
import { isLegacyWebKit } from "./legacyWebKitNotice";

describe("isLegacyWebKit（保护清单 §41）", () => {
  it("支持 color-mix 的 WebView 不提示", () => {
    expect(isLegacyWebKit(() => true)).toBe(false);
  });

  it("不支持 color-mix（macOS 12 自带 WebKit ≈ Safari 15.6）时提示", () => {
    expect(isLegacyWebKit(() => false)).toBe(true);
  });

  it("只用 color-mix 做探测", () => {
    const seen: string[] = [];
    isLegacyWebKit((p, v) => {
      seen.push(`${p}: ${v}`);
      return true;
    });
    expect(seen).toEqual(["color: color-mix(in srgb, red 50%, blue)"]);
  });
});
