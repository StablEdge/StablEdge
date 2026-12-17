// @vitest-environment jsdom
// 占位高度按 content-box 回填，离屏轮次不会每帧长一个内边距（12-09 Windows 抖动，mac §72 同因）。
import { useRef } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { measuredRoundHeight, useRoundVisibility } from "./useRoundVisibility";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

/** 带 24px 上内边距的轮次：border-box 比 content-box 高 24。 */
function entry(target: Element, content: number): ResizeObserverEntry {
  return {
    target,
    contentRect: { width: 800, height: content },
    contentBoxSize: [{ blockSize: content, inlineSize: 800 }],
    borderBoxSize: [{ blockSize: content + 24, inlineSize: 800 }],
  } as unknown as ResizeObserverEntry;
}

describe("useRoundVisibility placeholder height", () => {
  it("measures the content box", () => {
    expect(measuredRoundHeight(entry(document.createElement("div"), 320))).toBe(320);
  });

  it("keeps the placeholder stable when the skipped round reports its size again", () => {
    let callback: ResizeObserverCallback = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: ResizeObserverCallback) {
          callback = cb;
        }
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      },
    );
    function List() {
      const ref = useRef<HTMLDivElement>(null);
      useRoundVisibility(ref, "b", "a|b");
      return (
        <div ref={ref}>
          <div data-round-id="a" />
          <div data-round-id="b" />
        </div>
      );
    }
    const view = render(<List />);
    const a = view.container.querySelector<HTMLElement>('[data-round-id="a"]')!;
    act(() => callback([entry(a, 320)], {} as ResizeObserver));
    expect(a.style.containIntrinsicSize).toBe("auto 320px");
    // 跳过后按 320 + 内边距排版，再报一次同样的 content-box：占位不变，不会越长越高。
    act(() => callback([entry(a, 320)], {} as ResizeObserver));
    expect(a.style.containIntrinsicSize).toBe("auto 320px");
  });
});
