import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Collapse, COLLAPSE_DURATION_MS } from "./Collapse";

afterEach(() => {
  vi.useRealTimers();
});

describe("Collapse", () => {
  it("收起状态不挂载内容，展开后先以收起态挂载、下一帧切到展开态", () => {
    vi.useFakeTimers();
    const { rerender } = render(<Collapse open={false}>内容</Collapse>);
    expect(screen.queryByText("内容")).toBeNull();
    rerender(<Collapse open>内容</Collapse>);
    const host = screen.getByText("内容").parentElement!;
    expect(host).toHaveAttribute("data-state", "closed");
    act(() => {
      vi.advanceTimersToNextFrame();
    });
    expect(host).toHaveAttribute("data-state", "open");
    expect(host).toHaveClass("grid-rows-[1fr]");
  });

  it("收起时先播放过渡，结束后才卸载", () => {
    vi.useFakeTimers();
    const { rerender } = render(<Collapse open>内容</Collapse>);
    rerender(<Collapse open={false}>内容</Collapse>);
    const host = screen.getByText("内容").parentElement!;
    expect(host).toHaveAttribute("data-state", "closed");
    expect(host).toHaveAttribute("aria-hidden", "true");
    act(() => {
      vi.advanceTimersByTime(COLLAPSE_DURATION_MS);
    });
    expect(screen.queryByText("内容")).toBeNull();
  });

  it("收起途中重新展开不会被卸载", () => {
    vi.useFakeTimers();
    const { rerender } = render(<Collapse open>内容</Collapse>);
    rerender(<Collapse open={false}>内容</Collapse>);
    rerender(<Collapse open>内容</Collapse>);
    act(() => {
      vi.advanceTimersByTime(COLLAPSE_DURATION_MS * 2);
      vi.advanceTimersToNextFrame();
    });
    expect(screen.getByText("内容").parentElement).toHaveAttribute("data-state", "open");
  });
});
