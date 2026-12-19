import { describe, expect, it } from "vitest";

import { isContextPress } from "./gridPointer";

describe("isContextPress", () => {
  it("右键在两个平台都算", () => {
    expect(isContextPress({ button: 2, ctrlKey: false }, false)).toBe(true);
    expect(isContextPress({ button: 2, ctrlKey: false }, true)).toBe(true);
  });

  it("Windows：Ctrl+左键仍是左键（归 Ctrl 多选）", () => {
    expect(isContextPress({ button: 0, ctrlKey: true }, false)).toBe(false);
    expect(isContextPress({ button: 0, ctrlKey: false }, false)).toBe(false);
  });

  it("macOS：⌃+左键当右键，不改选区", () => {
    expect(isContextPress({ button: 0, ctrlKey: true }, true)).toBe(true);
    expect(isContextPress({ button: 0, ctrlKey: false }, true)).toBe(false);
    expect(isContextPress({ button: 1, ctrlKey: true }, true)).toBe(false);
  });
});
