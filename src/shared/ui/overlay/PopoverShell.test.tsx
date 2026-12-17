import { act, render, screen } from "@testing-library/react";
import type { CSSProperties, ReactNode, Ref } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BROWSER_NATIVE_SURFACE_SELECTOR } from "./browserAvoidance";
import { overlayPanelProps } from "./panelBoundary";
import { PopoverShell } from "./PopoverShell";

const browser = vi.hoisted(() => ({
  hook: vi.fn<(active: boolean) => void>(),
  suspend: vi.fn<() => void>(),
  resume: vi.fn<() => void>(),
}));

vi.mock("../../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: browser.hook,
  suspendBrowserViewsForOverlay: browser.suspend,
  resumeBrowserViewsForOverlay: browser.resume,
}));

interface CapturedPopover {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  afterOpenChange?: (open: boolean) => void;
  styles?: { root?: CSSProperties };
}

const popover = vi.hoisted(() => ({ last: null as CapturedPopover | null }));

/** 照 antd 的 TooltipRef：nativeElement 是触发元素，popupElement 是弹出层。 */
vi.mock("antd", async () => {
  const { useImperativeHandle, useRef } = await import("react");
  interface Handle {
    nativeElement: HTMLElement | null;
    popupElement: HTMLElement | null;
  }
  function Popover({
    ref,
    children,
    ...props
  }: CapturedPopover & { children?: ReactNode; ref?: Ref<Handle> }) {
    popover.last = props;
    const trigger = useRef<HTMLDivElement>(null);
    const popup = useRef<HTMLDivElement>(null);
    useImperativeHandle(ref, () => ({
      get nativeElement() {
        return trigger.current;
      },
      get popupElement() {
        return popup.current;
      },
    }));
    return (
      <>
        <div data-testid="trigger" ref={trigger}>
          {children}
        </div>
        {props.open && <div data-testid="popup" ref={popup} style={props.styles?.root} />}
      </>
    );
  }
  return { Popover };
});

function placeAt(element: Element, left: number, top: number, width: number, height: number) {
  element.getBoundingClientRect = () => new DOMRect(left, top, width, height);
}

/** 当前还挂着几次（挂起次数减恢复次数）。 */
const held = () => browser.suspend.mock.calls.length - browser.resume.mock.calls.length;

/** 页面上有一块显示中的浏览器；jsdom 里弹出层量不出尺寸，按压到处理（兜底让位）。 */
function mountBrowserSurface() {
  const surface = document.createElement("div");
  surface.setAttribute(BROWSER_NATIVE_SURFACE_SELECTOR.slice(1, -1), "");
  placeAt(surface, 0, 0, 600, 600);
  document.body.appendChild(surface);
}

describe("PopoverShell", () => {
  beforeEach(() => {
    browser.hook.mockClear();
    browser.suspend.mockClear();
    browser.resume.mockClear();
    popover.last = null;
  });
  afterEach(() => {
    vi.useRealTimers();
    document.querySelector(BROWSER_NATIVE_SURFACE_SELECTOR)?.remove();
  });

  it("没有显示中的浏览器：打开也不动浏览器（重叠才让位是默认）", () => {
    render(
      <PopoverShell content="x">
        <button type="button">trigger</button>
      </PopoverShell>,
    );
    act(() => popover.last?.onOpenChange?.(true));
    expect(popover.last?.open).toBe(true);
    expect(browser.suspend).not.toHaveBeenCalled();
    expect(browser.hook).not.toHaveBeenCalledWith(true);
  });

  it("非受控：压到浏览器就让位，收起动画播完才恢复", () => {
    mountBrowserSurface();
    render(
      <PopoverShell content="x">
        <button type="button">trigger</button>
      </PopoverShell>,
    );
    expect(held()).toBe(0);

    act(() => popover.last?.onOpenChange?.(true));
    expect(held()).toBe(1);

    act(() => popover.last?.onOpenChange?.(false));
    expect(popover.last?.open).toBe(false);
    expect(held()).toBe(1);

    act(() => popover.last?.afterOpenChange?.(false));
    expect(held()).toBe(0);
  });

  it("受控：调用方直接关上也保持到动画结束；没有 afterOpenChange 时兜底放开", () => {
    vi.useFakeTimers();
    mountBrowserSurface();
    const { rerender } = render(
      <PopoverShell open content="x">
        <button type="button">trigger</button>
      </PopoverShell>,
    );
    expect(held()).toBe(1);

    rerender(
      <PopoverShell open={false} content="x">
        <button type="button">trigger</button>
      </PopoverShell>,
    );
    expect(held()).toBe(1);

    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(held()).toBe(0);
  });

  it('within="panel"：宽度不超出所属面板在对齐方向上的空间', () => {
    render(
      <div data-testid="panel" {...overlayPanelProps}>
        <PopoverShell
          within="panel"
          placement="topRight"
          content="x"
          styles={{ root: { zIndex: 5 } }}
        >
          <button type="button">trigger</button>
        </PopoverShell>
      </div>,
    );
    placeAt(screen.getByTestId("panel"), 600, 0, 400, 700);
    placeAt(screen.getByTestId("trigger"), 940, 650, 30, 24);

    act(() => popover.last?.onOpenChange?.(true));
    // 右对齐往左伸，最多到面板左边留白处：970 - (600 + 8)。
    expect(popover.last?.styles?.root).toEqual({ zIndex: 5, maxWidth: 362 });
    expect(screen.getByTestId("popup").style.maxWidth).toBe("362px");
  });

  it("调用方的 onOpenChange / afterOpenChange 照常收到", () => {
    const onOpenChange = vi.fn<(open: boolean) => void>();
    const afterOpenChange = vi.fn<(open: boolean) => void>();
    render(
      <PopoverShell
        open={false}
        onOpenChange={onOpenChange}
        afterOpenChange={afterOpenChange}
        content="x"
      >
        <button type="button">trigger</button>
      </PopoverShell>,
    );
    act(() => popover.last?.onOpenChange?.(true));
    act(() => popover.last?.afterOpenChange?.(true));
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(afterOpenChange).toHaveBeenCalledWith(true);
    // 受控且调用方没改 open：外观不变。
    expect(popover.last?.open).toBe(false);
  });
});
