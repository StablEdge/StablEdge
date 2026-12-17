import { describe, expect, it } from "vitest";
import { isMacHost, isWindowsHost } from "./hostPlatform";

const WIN_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/142.0";
const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";

describe("isWindowsHost", () => {
  it("按 navigator.platform 判定", () => {
    expect(isWindowsHost({ platform: "Win32", userAgent: MAC_UA })).toBe(true);
    expect(isWindowsHost({ platform: "MacIntel", userAgent: WIN_UA })).toBe(false);
  });

  it("platform 为空时退回 UA", () => {
    expect(isWindowsHost({ platform: "", userAgent: WIN_UA })).toBe(true);
    expect(isWindowsHost({ userAgent: MAC_UA })).toBe(false);
  });

  it("没有 navigator 时视为非 Windows", () => {
    expect(isWindowsHost(null)).toBe(false);
    expect(isWindowsHost({})).toBe(false);
  });
});

describe("isMacHost", () => {
  it("按 navigator.platform 判定，platform 为空时退回 UA", () => {
    expect(isMacHost({ platform: "MacIntel", userAgent: WIN_UA })).toBe(true);
    expect(isMacHost({ platform: "Win32", userAgent: MAC_UA })).toBe(false);
    expect(isMacHost({ platform: "", userAgent: MAC_UA })).toBe(true);
    expect(isMacHost({ userAgent: WIN_UA })).toBe(false);
  });

  it("没有 navigator 时视为非 macOS", () => {
    expect(isMacHost(null)).toBe(false);
    expect(isMacHost({})).toBe(false);
  });
});
