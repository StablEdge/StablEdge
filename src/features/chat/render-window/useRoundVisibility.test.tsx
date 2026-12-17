// @vitest-environment jsdom
import { useRef } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useRoundVisibility } from "./useRoundVisibility";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("useRoundVisibility", () => {
  it("skips measured historical rounds but never the latest round", () => {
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
    function List({ latest }: { latest: string }) {
      const ref = useRef<HTMLDivElement>(null);
      useRoundVisibility(ref, latest, "a|b");
      return (
        <div ref={ref}>
          <div data-round-id="a" />
          <div data-round-id="b" />
        </div>
      );
    }
    const view = render(<List latest="b" />);
    const [a, b] = [...view.container.querySelectorAll<HTMLElement>("[data-round-id]")];
    act(() =>
      callback(
        [
          { target: a, contentRect: { height: 320 } },
          { target: b, contentRect: { height: 500 } },
        ] as unknown as ResizeObserverEntry[],
        {} as ResizeObserver,
      ),
    );
    expect(a.style.contentVisibility).toBe("auto");
    expect(a.style.containIntrinsicSize).toBe("auto 320px");
    expect(b.style.contentVisibility).toBe("");
  });

  function stubObserver() {
    const state = {
      callback: (() => {}) as ResizeObserverCallback,
      observe: vi.fn(),
      unobserve: vi.fn(),
    };
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: ResizeObserverCallback) {
          state.callback = cb;
        }
        observe = state.observe;
        unobserve = state.unobserve;
        disconnect = vi.fn();
      },
    );
    const fire = (entries: { target: Element; width?: number; height: number }[]) =>
      act(() =>
        state.callback(
          entries.map(({ target, width = 800, height }) => ({
            target,
            contentRect: { width, height },
          })) as unknown as ResizeObserverEntry[],
          {} as ResizeObserver,
        ),
      );
    return { state, fire };
  }

  function TabList() {
    const ref = useRef<HTMLDivElement>(null);
    useRoundVisibility(ref, "b", "a|b");
    return (
      <div ref={ref} data-testid="content">
        <div data-round-id="a" />
        <div data-round-id="b" />
      </div>
    );
  }

  it("clears skips and re-registers rounds when the hidden tab becomes visible again", () => {
    const { state, fire } = stubObserver();
    const view = render(<TabList />);
    const content = view.getByTestId("content");
    const [a, b] = [...view.container.querySelectorAll<HTMLElement>("[data-round-id]")];
    expect(state.observe).toHaveBeenCalledWith(content);
    fire([
      { target: content, height: 1000 },
      { target: a, height: 320 },
    ]);
    expect(a.style.contentVisibility).toBe("auto");

    // display:none：容器和轮次都量出 0，跳过与缓存都不动。
    fire([
      { target: content, width: 0, height: 0 },
      { target: a, height: 0 },
    ]);
    expect(a.style.containIntrinsicSize).toBe("auto 320px");
    state.unobserve.mockClear();
    state.observe.mockClear();

    fire([{ target: content, height: 1000 }]);
    expect(a.style.contentVisibility).toBe("");
    expect(a.style.containIntrinsicSize).toBe("");
    expect(state.unobserve).toHaveBeenCalledWith(a);
    expect(state.observe).toHaveBeenCalledWith(a);
    expect(state.observe).not.toHaveBeenCalledWith(b);

    fire([{ target: a, height: 320 }]);
    expect(a.style.contentVisibility).toBe("auto");
    expect(a.style.containIntrinsicSize).toBe("auto 320px");
  });

  it("does not reveal on the first visible measurement or on plain resizes", () => {
    const { state, fire } = stubObserver();
    const view = render(<TabList />);
    const content = view.getByTestId("content");
    const [a] = [...view.container.querySelectorAll<HTMLElement>("[data-round-id]")];
    fire([{ target: a, height: 320 }]);
    state.unobserve.mockClear();
    fire([{ target: content, height: 1000 }]);
    fire([{ target: content, height: 1200 }]);
    expect(a.style.contentVisibility).toBe("auto");
    expect(state.unobserve).not.toHaveBeenCalled();
  });

  function TierList({ layoutKey }: { layoutKey: string | null }) {
    const ref = useRef<HTMLDivElement>(null);
    useRoundVisibility(ref, "b", "a|b", layoutKey);
    return (
      <div ref={ref} data-testid="content">
        <div data-round-id="a" />
        <div data-round-id="b" />
      </div>
    );
  }

  it("宽屏换档时清掉实测高度缓存并重新登记，旧占位不会留到新档", () => {
    const { state, fire } = stubObserver();
    const view = render(<TierList layoutKey={null} />);
    const [a, b] = [...view.container.querySelectorAll<HTMLElement>("[data-round-id]")];
    fire([{ target: a, height: 320 }]);
    expect(a.style.containIntrinsicSize).toBe("auto 320px");
    state.unobserve.mockClear();
    state.observe.mockClear();

    view.rerender(<TierList layoutKey="wide" />);
    expect(a.style.containIntrinsicSize).toBe("");
    expect(a.style.contentVisibility).toBe("");
    expect(state.unobserve).toHaveBeenCalledWith(a);
    expect(state.observe).toHaveBeenCalledWith(a);
    expect(state.observe).not.toHaveBeenCalledWith(b);

    fire([{ target: a, height: 280 }]);
    expect(a.style.containIntrinsicSize).toBe("auto 280px");
  });

  it("档位不变的重渲不动缓存", () => {
    const { state, fire } = stubObserver();
    const view = render(<TierList layoutKey="wide" />);
    const [a] = [...view.container.querySelectorAll<HTMLElement>("[data-round-id]")];
    fire([{ target: a, height: 320 }]);
    state.unobserve.mockClear();
    view.rerender(<TierList layoutKey="wide" />);
    expect(a.style.containIntrinsicSize).toBe("auto 320px");
    expect(state.unobserve).not.toHaveBeenCalled();
  });

  it("靠近视口的历史轮不加跳过，远离后按实测高度加回", () => {
    const { fire } = stubObserver();
    let nearCallback: IntersectionObserverCallback = () => {};
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(cb: IntersectionObserverCallback) {
          nearCallback = cb;
        }
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      },
    );
    const view = render(<TabList />);
    const [a] = [...view.container.querySelectorAll<HTMLElement>("[data-round-id]")];
    const cross = (isIntersecting: boolean) =>
      act(() =>
        nearCallback(
          [{ target: a, isIntersecting }] as unknown as IntersectionObserverEntry[],
          {} as IntersectionObserver,
        ),
      );

    cross(true);
    fire([{ target: a, height: 320 }]);
    expect(a.style.contentVisibility).toBe("");

    cross(false);
    expect(a.style.contentVisibility).toBe("auto");
    expect(a.style.containIntrinsicSize).toBe("auto 320px");

    cross(true);
    expect(a.style.contentVisibility).toBe("");
    expect(a.style.containIntrinsicSize).toBe("");
  });
});
