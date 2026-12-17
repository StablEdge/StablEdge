import { afterEach, describe, expect, it } from "vitest";
import {
  clearThemeIcons,
  getThemeIconsVersion,
  isSafeThemeIconSource,
  lookupThemeIcon,
  setThemeIcons,
  type ThemeIconSource,
} from "./iconRegistry";

const MASK_X: ThemeIconSource = { kind: "mask", url: "blob:theme/x" };
const IMAGE_X: ThemeIconSource = { kind: "image", url: "blob:theme/x-color" };
const MASK_SLOT: ThemeIconSource = { kind: "mask", url: "blob:theme/modal-close" };
const REMOTE_URL = "https://example.invalid/a.svg";

afterEach(() => {
  clearThemeIcons();
});

describe("isSafeThemeIconSource", () => {
  it("只收 mask / image 两种 kind 和 blob: 地址", () => {
    expect(isSafeThemeIconSource(MASK_X)).toBe(true);
    expect(isSafeThemeIconSource(IMAGE_X)).toBe(true);
    expect(isSafeThemeIconSource({ kind: "svg", url: "blob:a" })).toBe(false);
    expect(isSafeThemeIconSource({ kind: "mask", url: REMOTE_URL })).toBe(false);
    expect(isSafeThemeIconSource({ kind: "mask", url: "data:image/svg+xml,<svg/>" })).toBe(false);
    expect(isSafeThemeIconSource(null)).toBe(false);
    expect(isSafeThemeIconSource("blob:a")).toBe(false);
  });

  it("会让 CSS url() 提前闭合或换行的字符一律拒收", () => {
    for (const url of ['blob:a")', "blob:a'", "blob:a\\b", "blob:a b", "blob:a(b", "blob:a\nb"]) {
      expect(isSafeThemeIconSource({ kind: "mask", url })).toBe(false);
    }
  });
});

describe("setThemeIcons / lookupThemeIcon", () => {
  it("没有主题图标时一律返回 null", () => {
    expect(lookupThemeIcon("X")).toBeNull();
    expect(lookupThemeIcon("X", "modal.close")).toBeNull();
  });

  it("图标位优先于图标名；图标位没给时回退到图标名", () => {
    setThemeIcons({ byName: { X: MASK_X }, bySlot: { "modal.close": MASK_SLOT } });
    expect(lookupThemeIcon("X", "modal.close")).toEqual(MASK_SLOT);
    expect(lookupThemeIcon("X", "tab.close")).toEqual(MASK_X);
    expect(lookupThemeIcon("X")).toEqual(MASK_X);
    expect(lookupThemeIcon("Check")).toBeNull();
  });

  it("不合规的条目静默丢弃，其余照常生效", () => {
    setThemeIcons({
      byName: { X: MASK_X, Check: { kind: "mask", url: REMOTE_URL } },
      bySlot: {},
    });
    expect(lookupThemeIcon("X")).toEqual(MASK_X);
    expect(lookupThemeIcon("Check")).toBeNull();
  });

  it("整份替换：新表里没有的旧条目不再生效", () => {
    setThemeIcons({ byName: { X: MASK_X }, bySlot: {} });
    setThemeIcons({ byName: { Check: IMAGE_X }, bySlot: {} });
    expect(lookupThemeIcon("X")).toBeNull();
    expect(lookupThemeIcon("Check")).toEqual(IMAGE_X);
  });

  it("写入的是副本，调用方之后改自己的对象不影响已生效的表", () => {
    const source = { kind: "mask" as const, url: "blob:theme/x" };
    setThemeIcons({ byName: { X: source }, bySlot: {} });
    source.url = "blob:theme/changed";
    expect(lookupThemeIcon("X")?.url).toBe("blob:theme/x");
  });
});

describe("版本号与通知", () => {
  it("set 一次加一；已经是空表时 clear 不加", () => {
    const start = getThemeIconsVersion();
    clearThemeIcons();
    expect(getThemeIconsVersion()).toBe(start);
    setThemeIcons({ byName: { X: MASK_X }, bySlot: {} });
    expect(getThemeIconsVersion()).toBe(start + 1);
    clearThemeIcons();
    expect(getThemeIconsVersion()).toBe(start + 2);
    clearThemeIcons();
    expect(getThemeIconsVersion()).toBe(start + 2);
  });

  it("写入的表全被丢弃（等于空表）时按 clear 处理，空表上不通知", () => {
    const start = getThemeIconsVersion();
    setThemeIcons({ byName: { X: { kind: "mask", url: "file:///x.svg" } }, bySlot: {} });
    expect(getThemeIconsVersion()).toBe(start);
    expect(lookupThemeIcon("X")).toBeNull();
  });
});
