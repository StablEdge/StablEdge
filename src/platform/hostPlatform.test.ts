import { describe, expect, it } from "vitest";
import { isLinuxHost, isMacHost, isWindowsHost } from "./hostPlatform";

const WIN_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/142.0";
const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";
const LINUX_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
const ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0 Mobile Safari/537.36";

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

  it("Linux 宿主不算 macOS", () => {
    expect(isMacHost({ platform: "Linux x86_64", userAgent: LINUX_UA })).toBe(false);
  });
});

describe("isLinuxHost", () => {
  it("按 navigator.platform 判定（WebKitGTK 形如 Linux x86_64）", () => {
    expect(isLinuxHost({ platform: "Linux x86_64", userAgent: LINUX_UA })).toBe(true);
    expect(isLinuxHost({ platform: "Linux aarch64", userAgent: LINUX_UA })).toBe(true);
    expect(isLinuxHost({ platform: "Win32", userAgent: LINUX_UA })).toBe(false);
    expect(isLinuxHost({ platform: "MacIntel", userAgent: LINUX_UA })).toBe(false);
  });

  it("platform 为空时退回 UA", () => {
    expect(isLinuxHost({ platform: "", userAgent: LINUX_UA })).toBe(true);
    expect(isLinuxHost({ userAgent: WIN_UA })).toBe(false);
    expect(isLinuxHost({ userAgent: MAC_UA })).toBe(false);
  });

  it("Android 不算 Linux，哪怕 platform 也写着 Linux", () => {
    expect(isLinuxHost({ platform: "Linux armv8l", userAgent: ANDROID_UA })).toBe(false);
    expect(isLinuxHost({ platform: "", userAgent: ANDROID_UA })).toBe(false);
  });

  it("Windows / macOS 宿主不算 Linux", () => {
    expect(isLinuxHost({ platform: "Win32", userAgent: WIN_UA })).toBe(false);
    expect(isLinuxHost({ platform: "MacIntel", userAgent: MAC_UA })).toBe(false);
  });

  it("没有 navigator 时视为非 Linux", () => {
    expect(isLinuxHost(null)).toBe(false);
    expect(isLinuxHost({})).toBe(false);
  });
});
