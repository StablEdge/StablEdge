/**
 * 窗口聚焦触发磁盘同步（根因 C）：防抖结束后核对已打开的标签与预览，面板隐藏时也照做。
 */
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const notifyDiskChanged = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../../features/editor/disk-sync/diskSync", () => ({
  notifyDiskChanged,
  DISK_SYNC_SOURCE: { FOCUS: "focus" },
}));

import { useFocusRefresh } from "./useFocusRefresh";

beforeEach(() => {
  vi.useFakeTimers();
  notifyDiskChanged.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useFocusRefresh", () => {
  it("连续聚焦合并成一次磁盘同步；面板隐藏时不刷新树但仍同步", () => {
    const refresh = vi.fn();
    const ref = { current: document.createElement("div") };
    renderHook(() => useFocusRefresh(ref, refresh));
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
    expect(notifyDiskChanged).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(notifyDiskChanged).toHaveBeenCalledTimes(1);
    expect(notifyDiskChanged).toHaveBeenCalledWith(null, "focus");
    // jsdom 里元素尺寸为 0，视为面板隐藏：文件树不刷新。
    expect(refresh).not.toHaveBeenCalled();
  });
});
