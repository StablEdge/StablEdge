import { describe, expect, it } from "vitest";
import { formatContextWindow } from "./modelSelectorFormatting";

describe("formatContextWindow", () => {
  it("能被 1024 整除又不是整千的按 1024 进位，其余按 1000 进位", () => {
    expect(formatContextWindow(131_072)).toBe("128K");
    expect(formatContextWindow(1_048_576)).toBe("1M");
    expect(formatContextWindow(1_000_000)).toBe("1M");
    expect(formatContextWindow(64_000)).toBe("64K");
    expect(formatContextWindow(200_000)).toBe("200K");
    expect(formatContextWindow(32_768)).toBe("32K");
  });

  it("整千优先（128000 也能被 1024 整除），会四舍五入成 1000K 的归到 M", () => {
    expect(formatContextWindow(128_000)).toBe("128K");
    expect(formatContextWindow(1_024_000)).toBe("1M");
    expect(formatContextWindow(999_999)).toBe("1M");
    expect(formatContextWindow(1_500_000)).toBe("1.5M");
    expect(formatContextWindow(2_097_152)).toBe("2M");
  });

  it("没有或非正数返回 null", () => {
    expect(formatContextWindow(undefined)).toBeNull();
    expect(formatContextWindow(null)).toBeNull();
    expect(formatContextWindow(0)).toBeNull();
  });
});
