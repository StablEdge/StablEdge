// @vitest-environment jsdom
import { render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePartRenderWindow } from "./usePartRenderWindow";
import { PrependScrollAnchor } from "./PrependScrollAnchor";

class ResizeObserverMock {
  observe = vi.fn();
  disconnect = vi.fn();
  unobserve = vi.fn();
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("usePartRenderWindow", () => {
  it("windows a 200-part assistant turn only while it streams", () => {
    const historical = renderHook(() => usePartRenderWindow("large-turn", 200, false));
    expect(historical.result.current.start).toBe(0);
    expect(historical.result.current.hasEarlier).toBe(false);

    const { result, rerender } = renderHook(
      ({ streaming }: { streaming: boolean }) =>
        usePartRenderWindow("streaming-turn", 200, streaming),
      { initialProps: { streaming: true } },
    );
    expect(result.current.start).toBe(168);
    expect(result.current.hasEarlier).toBe(true);

    // 流式结束后在卸载前保持窗口，避免结束瞬间整轮重排。
    rerender({ streaming: false });
    expect(result.current.start).toBe(168);
  });
});

describe("PrependScrollAnchor", () => {
  /**
   * 每个轮次 100px 高、按当前 DOM 顺序即时排布的滚动容器：getBoundingClientRect 在调用时
   * 按兄弟顺序计算，因此 getSnapshotBeforeUpdate 读到旧布局、componentDidUpdate 读到新布局。
   */
  function mountList(ids: string[], scrollTop: number) {
    const container = document.createElement("div");
    const content = document.createElement("div");
    container.appendChild(content);
    document.body.appendChild(container);
    let currentScrollTop = scrollTop;
    Object.defineProperty(container, "scrollTop", {
      configurable: true,
      get: () => currentScrollTop,
      set: (value: number) => {
        currentScrollTop = value;
      },
    });
    container.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this === container) return { top: 0 } as DOMRect;
      const rows = [...content.querySelectorAll<HTMLElement>("[data-round-id]")];
      const top = rows.indexOf(this) * 100 - currentScrollTop;
      return { top, bottom: top + 100 } as DOMRect;
    });
    const refs = {
      scrollContainerRef: { current: container },
      contentWrapRef: { current: content },
    };
    const tree = (list: string[]) => (
      <PrependScrollAnchor firstRoundId={list[0] ?? null} {...refs}>
        {list.map((id) => (
          <div key={id} data-round-id={id} />
        ))}
      </PrependScrollAnchor>
    );
    const view = render(tree(ids), { container: content });
    return {
      container,
      update: (list: string[]) => view.rerender(tree(list)),
    };
  }

  it("keeps the previous first round where it was when history is prepended at scrollTop 0", () => {
    const list = mountList(["r5", "r6", "r7"], 0);
    list.update(["r1", "r2", "r3", "r4", "r5", "r6", "r7"]);
    // 前插 4 轮共 400px：旧首轮 r5 的视口位置要保持在 0。
    expect(list.container.scrollTop).toBe(400);
  });

  it("keeps the first visible round in place when the window trims rounds above it", () => {
    const list = mountList(["r1", "r2", "r3", "r4", "r5", "r6", "r7"], 400);
    list.update(["r4", "r5", "r6", "r7"]);
    // r5 原本贴视口顶部（top 0）；裁掉 r1~r3 共 300px 后 scrollTop 要同步减 300。
    expect(list.container.scrollTop).toBe(100);
  });

  it("does nothing when the first round is unchanged (append / streaming)", () => {
    const list = mountList(["r5", "r6"], 120);
    list.update(["r5", "r6", "r7"]);
    expect(list.container.scrollTop).toBe(120);
  });
});
