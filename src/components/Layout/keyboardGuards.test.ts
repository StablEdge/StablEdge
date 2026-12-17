import { describe, expect, it } from "vitest";

import { isDisabledReloadShortcut } from "./keyboardGuards";

describe("isDisabledReloadShortcut", () => {
  it("命中 F5 的 key 或 code", () => {
    expect(isDisabledReloadShortcut({ key: "F5", code: "" })).toBe(true);
    expect(isDisabledReloadShortcut({ key: "", code: "F5" })).toBe(true);
  });

  it("不拦截其它快捷键", () => {
    expect(isDisabledReloadShortcut({ key: "r", code: "KeyR" })).toBe(false);
    expect(isDisabledReloadShortcut({ key: "Enter", code: "Enter" })).toBe(false);
  });
});
