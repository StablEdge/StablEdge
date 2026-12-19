import { afterEach, describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ macOS: false }));

vi.mock("../platform/os", () => ({
  isMacOS: () => platform.macOS,
}));

import {
  FONT_FAMILY_OPTIONS,
  availableFontFamilyOptions,
  getFontFamilyValue,
  resolveFontFamilyKey,
} from "./themeStore";

afterEach(() => {
  platform.macOS = false;
});

describe("font family options per platform", () => {
  it("keeps the full list on Windows", () => {
    expect(availableFontFamilyOptions()).toEqual(FONT_FAMILY_OPTIONS);
    expect(resolveFontFamilyKey("yahei")).toBe("yahei");
  });

  it("hides fonts macOS does not ship", () => {
    platform.macOS = true;
    // 鸿蒙字体随包（public/fonts），两端都可用。
    expect(availableFontFamilyOptions().map((opt) => opt.key)).toEqual([
      "harmony",
      "system",
      "pingfang",
      "simsun",
      "kaiti",
    ]);
  });

  it("falls back to the system stack for a key saved before it was hidden", () => {
    platform.macOS = true;
    expect(resolveFontFamilyKey("yahei")).toBe("system");
    expect(getFontFamilyValue("inter")).toBe(getFontFamilyValue("system"));
  });

  it("names the macOS Songti / Kaiti families behind the Windows ones", () => {
    platform.macOS = true;
    expect(getFontFamilyValue("simsun")).toContain("'Songti SC'");
    expect(getFontFamilyValue("kaiti")).toContain("'Kaiti SC'");
  });
});
