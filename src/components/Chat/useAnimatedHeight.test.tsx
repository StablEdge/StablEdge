import { act, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAnimatedHeight } from "./useAnimatedHeight";

let roCallback: (() => void) | null = null;
const metrics = { height: 44, visible: true };

class FakeResizeObserver {
  constructor(cb: () => void) {
    roCallback = cb;
  }
  observe() {}
  disconnect() {}
}

function Harness() {
  const contentRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useAnimatedHeight(contentRef);
  return (
    <div ref={frameRef} data-testid="frame" style={{ transition: "height 150ms" }}>
      <div ref={contentRef} data-testid="content" />
    </div>
  );
}

describe("useAnimatedHeight", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() =>
      metrics.visible ? metrics.height : 0,
    );
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(
      () => (metrics.visible ? [{}] : []) as unknown as DOMRectList,
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    roCallback = null;
    metrics.height = 44;
    metrics.visible = true;
  });

  it("隐藏（display:none）时保留高度，重新可见时不从 0 动画", () => {
    const { getByTestId } = render(<Harness />);
    const frame = getByTestId("frame");
    expect(frame.style.height).toBe("44px");

    metrics.visible = false;
    act(() => roCallback?.());
    expect(frame.style.height).toBe("44px");

    // 隐藏期间内容变高，重新可见时直接定高（transition 被临时关掉）
    metrics.visible = true;
    metrics.height = 88;
    const setTransition = vi.spyOn(frame.style, "transition", "set");
    act(() => roCallback?.());
    expect(frame.style.height).toBe("88px");
    expect(setTransition.mock.calls[0]?.[0]).toBe("none");
  });

  it("可见时的高度变化照常走动画", () => {
    const { getByTestId } = render(<Harness />);
    const frame = getByTestId("frame");
    const setTransition = vi.spyOn(frame.style, "transition", "set");
    metrics.height = 66;
    act(() => roCallback?.());
    expect(frame.style.height).toBe("66px");
    expect(setTransition).not.toHaveBeenCalled();
  });
});
