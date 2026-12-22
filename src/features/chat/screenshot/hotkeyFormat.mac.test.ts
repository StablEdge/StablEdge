/** 保护清单 §70：mac 上快捷键按系统习惯显示修饰键（存储写法不变）。 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../platform/os", () => ({ isMacOS: () => true }));

import { captureHotkey, formatHotkey, formatPendingHotkey } from "./hotkeyFormat";

describe("mac 快捷键显示", () => {
  it("Win 显示为 ⌘、Alt 显示为 ⌥，存储写法仍是规范名", () => {
    expect(formatHotkey("Alt+A")).toBe("⌥ + A");
    expect(formatHotkey("Ctrl+Shift+Win+F5")).toBe("⌃ + ⇧ + ⌘ + F5");
    expect(formatHotkey("")).toBe("");
    expect(formatPendingHotkey(["Alt", "Win"])).toBe("⌥ + ⌘ + …");
    expect(
      captureHotkey({ code: "KeyA", ctrlKey: false, altKey: false, shiftKey: true, metaKey: true }),
    ).toEqual({ kind: "complete", hotkey: "Shift+Win+A" });
  });
});
