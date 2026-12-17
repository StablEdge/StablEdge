import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", () => ({ invokeCommand: invokeMock }));

import { CMD } from "../../platform/commands";
import { CustomTitlebar } from "./CustomTitlebar";
import { WINDOW_RESIZE_SETTLE_MS, WINDOW_RESIZING_CLASS } from "./constants";
import { useWindowResizeSync } from "./useWindowResizeSync";

function Probe({ onMaximized }: { onMaximized?: (next: boolean) => void }) {
  useWindowResizeSync(onMaximized);
  return null;
}

function maximizedQueries(): number {
  return invokeMock.mock.calls.filter(([name]) => name === CMD.WINDOW_IS_MAXIMIZED).length;
}

async function flushFrame() {
  await act(async () => {
    vi.advanceTimersToNextFrame();
    await Promise.resolve();
  });
}

describe("窗口缩放降载", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(false);
  });
  afterEach(() => {
    vi.useRealTimers();
    document.documentElement.classList.remove(WINDOW_RESIZING_CLASS);
  });

  it("缩放期间挂 class，最后一次 resize 后防抖撤掉", () => {
    render(<Probe />);
    const root = document.documentElement;
    expect(root).not.toHaveClass(WINDOW_RESIZING_CLASS);

    window.dispatchEvent(new Event("resize"));
    expect(root).toHaveClass(WINDOW_RESIZING_CLASS);

    vi.advanceTimersByTime(WINDOW_RESIZE_SETTLE_MS - 1);
    window.dispatchEvent(new Event("resize"));
    vi.advanceTimersByTime(WINDOW_RESIZE_SETTLE_MS - 1);
    expect(root).toHaveClass(WINDOW_RESIZING_CLASS);

    vi.advanceTimersByTime(1);
    expect(root).not.toHaveClass(WINDOW_RESIZING_CLASS);
  });

  it("卸载时撤掉 class，不会留在根节点上", () => {
    const { unmount } = render(<Probe />);
    window.dispatchEvent(new Event("resize"));
    unmount();
    expect(document.documentElement).not.toHaveClass(WINDOW_RESIZING_CLASS);
  });

  it("不需要最大化状态时不打 IPC", async () => {
    render(<Probe />);
    window.dispatchEvent(new Event("resize"));
    await flushFrame();
    expect(maximizedQueries()).toBe(0);
  });

  it("同一帧内多次 resize 只回查一次最大化", async () => {
    const onMaximized = vi.fn();
    render(<Probe onMaximized={onMaximized} />);
    await act(async () => Promise.resolve());
    expect(maximizedQueries()).toBe(1);

    invokeMock.mockResolvedValue(true);
    window.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new Event("resize"));
    await flushFrame();
    expect(maximizedQueries()).toBe(2);
    expect(onMaximized).toHaveBeenLastCalledWith(true);
  });

  // AppLayout 不再自挂监听，靠标题栏的 onMaximizedChange 同步；一次 resize 只能有一次 IPC。
  it("标题栏挂载后一次 resize 只触发一次最大化查询", async () => {
    const onMaximizedChange = vi.fn();
    render(<CustomTitlebar variant="solid" onMaximizedChange={onMaximizedChange} />);
    await act(async () => Promise.resolve());
    const before = maximizedQueries();

    window.dispatchEvent(new Event("resize"));
    await flushFrame();
    expect(maximizedQueries() - before).toBe(1);
    expect(document.documentElement).toHaveClass(WINDOW_RESIZING_CLASS);
  });
});
