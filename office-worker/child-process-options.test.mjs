// withHiddenWindow：总是带上 windowsHide: true，保留其余选项、不改入参。
import { describe, expect, it } from "vitest";

import { HIDDEN_WINDOW_OPTIONS, withHiddenWindow } from "./child-process-options.mjs";

describe("withHiddenWindow", () => {
  it("adds windowsHide to empty options", () => {
    expect(withHiddenWindow()).toEqual({ windowsHide: true });
  });

  it("keeps the caller's options and does not mutate them", () => {
    const options = Object.freeze({ timeout: 8000, encoding: "utf8" });
    expect(withHiddenWindow(options)).toEqual({ timeout: 8000, encoding: "utf8", windowsHide: true });
    expect(options).toEqual({ timeout: 8000, encoding: "utf8" });
  });

  it("cannot be turned off by the caller", () => {
    expect(withHiddenWindow({ windowsHide: false }).windowsHide).toBe(true);
  });

  it("exposes a frozen hidden-window fragment", () => {
    expect(HIDDEN_WINDOW_OPTIONS).toEqual({ windowsHide: true });
    expect(Object.isFrozen(HIDDEN_WINDOW_OPTIONS)).toBe(true);
  });
});
