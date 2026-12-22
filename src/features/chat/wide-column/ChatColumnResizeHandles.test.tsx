import { useRef } from "react";
import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const os = vi.hoisted(() => ({ mac: false }));
vi.mock("../../../platform/os", () => ({ isMacOS: () => os.mac }));
import { useThemeStore } from "../../../stores/themeStore";
import { setChatColumnCustomWidth } from "../../../stores/chatColumnWidthActions";
import { CHAT_SCROLL_ROOT_ATTR } from "../system-turn/constants";
import {
  CHAT_COLUMN_CUSTOM_MIN_PX,
  DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX,
} from "../../../shared/theme/chatLayout";
import { THREAD_VIEW_ACTIVE_ATTR } from "../useFloatingComposer";
import { ChatColumnResizeHandles } from "./ChatColumnResizeHandles";
import {
  CHAT_COLUMN_RESIZE_KEY_STEP_PX,
  FALLBACK_ROOT_FONT_PX,
  WHEEL_LINE_PX,
} from "./columnResize";
import {
  CHAT_COLUMN_CONTAINER_CLASS,
  CHAT_COLUMN_CUSTOM_VAR,
  CHAT_COLUMN_INLINE_PAD_REM,
  CHAT_TIER_ATTR,
} from "./constants";
import { useChatColumn, type ChatColumnLayout } from "./useChatColumnTier";

const COLUMN_PX = 768;
const CONTAINER_PX = 1600;
/** jsdom 读不到根字号，按 16px 算两侧内边距。 */
const AVAIL_PX = CONTAINER_PX - 2 * CHAT_COLUMN_INLINE_PAD_REM * FALLBACK_ROOT_FONT_PX;

function rect(width: number): DOMRect {
  return { width, left: 0, right: width, top: 0, bottom: 0, height: 0 } as DOMRect;
}

function renderHandles() {
  const view = render(
    <div data-testid="root" {...{ [THREAD_VIEW_ACTIVE_ATTR]: "true" }}>
      <div data-testid="container" className={CHAT_COLUMN_CONTAINER_CLASS}>
        <ChatColumnResizeHandles />
      </div>
    </div>,
  );
  view.getByTestId("container").getBoundingClientRect = () => rect(CONTAINER_PX);
  view.getByTestId("chat-column-resize-overlay").getBoundingClientRect = () => rect(COLUMN_PX);
  return {
    root: view.getByTestId("root"),
    left: view.getByTestId("chat-column-resize-left"),
    right: view.getByTestId("chat-column-resize-right"),
    view,
  };
}

function drag(handle: HTMLElement, fromX: number, toXs: number[]) {
  fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: fromX });
  for (const clientX of toXs) fireEvent.pointerMove(handle, { pointerId: 1, clientX });
}

beforeEach(() => {
  useThemeStore.setState({
    chatColumnWidth: "auto",
    chatColumnCustomWidthPx: DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ChatColumnResizeHandles", () => {
  it("左右各一个可聚焦的竖向分隔条，平时竖条透明", () => {
    const { left, right } = renderHandles();
    for (const handle of [left, right]) {
      expect(handle).toHaveAttribute("role", "separator");
      expect(handle).toHaveAttribute("aria-orientation", "vertical");
      expect(handle).toHaveAttribute("tabindex", "0");
      expect(handle.className).toContain("cursor-ew-resize");
      expect(handle.firstElementChild?.classList.contains("opacity-0")).toBe(true);
      expect(handle.firstElementChild?.classList.contains("opacity-100")).toBe(false);
    }
  });

  it("拖动中只改根节点上的档位属性与列宽变量，不写 store；松手写一次", () => {
    const { root, right } = renderHandles();
    const seen: number[] = [];
    const unsubscribe = useThemeStore.subscribe((s) => seen.push(s.chatColumnCustomWidthPx));
    drag(right, 1000, [1020, 1060, 1100]);
    expect(root.getAttribute(CHAT_TIER_ATTR)).toBe("custom");
    expect(root.style.getPropertyValue(CHAT_COLUMN_CUSTOM_VAR)).toBe(`${COLUMN_PX + 200}px`);
    expect(right.firstElementChild?.classList.contains("opacity-100")).toBe(true);
    expect(seen).toEqual([]);
    expect(useThemeStore.getState().chatColumnWidth).toBe("auto");
    fireEvent.pointerUp(right, { pointerId: 1 });
    expect(useThemeStore.getState().chatColumnWidth).toBe("custom");
    expect(useThemeStore.getState().chatColumnCustomWidthPx).toBe(COLUMN_PX + 200);
    expect(seen).toEqual([COLUMN_PX + 200]);
    unsubscribe();
  });

  it("左手柄往左拖同样两侧对称变宽", () => {
    const { left } = renderHandles();
    drag(left, 400, [350]);
    fireEvent.pointerUp(left, { pointerId: 1 });
    expect(useThemeStore.getState().chatColumnCustomWidthPx).toBe(COLUMN_PX + 100);
  });

  it("上限是对话栏可用宽度，下限是自定义下限", () => {
    const { right } = renderHandles();
    drag(right, 1000, [9000]);
    fireEvent.pointerUp(right, { pointerId: 1 });
    expect(useThemeStore.getState().chatColumnCustomWidthPx).toBe(AVAIL_PX);
    drag(right, 1000, [-9000]);
    fireEvent.pointerCancel(right, { pointerId: 1 });
    expect(useThemeStore.getState().chatColumnCustomWidthPx).toBe(CHAT_COLUMN_CUSTOM_MIN_PX);
  });

  it("按下不动就松手不改设置", () => {
    const { root, right } = renderHandles();
    fireEvent.pointerDown(right, { button: 0, pointerId: 1, clientX: 1000 });
    fireEvent.pointerUp(right, { pointerId: 1 });
    expect(useThemeStore.getState().chatColumnWidth).toBe("auto");
    expect(root.hasAttribute(CHAT_TIER_ATTR)).toBe(false);
  });

  it("双击恢复默认（自动 + 默认像素）", () => {
    useThemeStore.setState({ chatColumnWidth: "custom", chatColumnCustomWidthPx: 1200 });
    const { left } = renderHandles();
    fireEvent.doubleClick(left);
    expect(useThemeStore.getState().chatColumnWidth).toBe("auto");
    expect(useThemeStore.getState().chatColumnCustomWidthPx).toBe(
      DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX,
    );
  });

  it("键盘 →（右手柄）加宽一步并保存", () => {
    const { right } = renderHandles();
    fireEvent.keyDown(right, { key: "ArrowRight" });
    expect(useThemeStore.getState().chatColumnWidth).toBe("custom");
    expect(useThemeStore.getState().chatColumnCustomWidthPx).toBe(
      COLUMN_PX + CHAT_COLUMN_RESIZE_KEY_STEP_PX,
    );
  });

  it("不在对话视图里（找不到根节点）时拖动什么都不做", () => {
    const view = render(<ChatColumnResizeHandles />);
    const handle = view.getByTestId("chat-column-resize-right");
    drag(handle, 1000, [1200]);
    fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(useThemeStore.getState().chatColumnWidth).toBe("auto");
  });
});

/** 手柄与滚动容器同在对话列容器里（与 ChatMessageList 的结构一致）。 */
function renderWithScroller() {
  const view = render(
    <div className={CHAT_COLUMN_CONTAINER_CLASS}>
      <div data-testid="scroller" {...{ [CHAT_SCROLL_ROOT_ATTR]: "" }} />
      <ChatColumnResizeHandles />
    </div>,
  );
  const scroller = view.getByTestId("scroller");
  const wheels: WheelEvent[] = [];
  scroller.addEventListener("wheel", (event) => wheels.push(event));
  return { scroller, wheels, handle: view.getByTestId("chat-column-resize-left") };
}

describe("ChatColumnResizeHandles：手柄条上的滚轮转给消息列表", () => {
  it("像素增量：列表滚动同样的距离，并在列表上派发一份 wheel（记用户滚动）", () => {
    const { scroller, wheels, handle } = renderWithScroller();
    fireEvent.wheel(handle, { deltaY: 120 });
    expect(scroller.scrollTop).toBe(120);
    expect(wheels).toHaveLength(1);
    expect(wheels[0].deltaY).toBe(120);
  });

  it("按行计量时每行折 WHEEL_LINE_PX，按页时取列表可视高度", () => {
    const { scroller, handle } = renderWithScroller();
    fireEvent.wheel(handle, { deltaY: 3, deltaMode: 1 });
    expect(scroller.scrollTop).toBe(3 * WHEEL_LINE_PX);
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 500 });
    scroller.scrollTop = 0;
    fireEvent.wheel(handle, { deltaY: 1, deltaMode: 2 });
    expect(scroller.scrollTop).toBe(500);
  });

  it("Ctrl + 滚轮（缩放）不转", () => {
    const { scroller, wheels, handle } = renderWithScroller();
    fireEvent.wheel(handle, { deltaY: 120, ctrlKey: true });
    expect(scroller.scrollTop).toBe(0);
    expect(wheels).toHaveLength(0);
  });

  it("Windows 上 Win(meta) + 滚轮照常转", () => {
    const { scroller, handle } = renderWithScroller();
    fireEvent.wheel(handle, { deltaY: 120, metaKey: true });
    expect(scroller.scrollTop).toBe(120);
  });

  it("macOS 上 ⌘ + 滚轮（缩放）不转", () => {
    os.mac = true;
    try {
      const { scroller, wheels, handle } = renderWithScroller();
      fireEvent.wheel(handle, { deltaY: 120, metaKey: true });
      expect(scroller.scrollTop).toBe(0);
      expect(wheels).toHaveLength(0);
    } finally {
      os.mac = false;
    }
  });
});

let lastLayout: ChatColumnLayout | null = null;

function ColumnProbe() {
  const ref = useRef<HTMLDivElement>(null);
  lastLayout = useChatColumn(ref, false, false, false);
  return <div ref={ref} />;
}

describe("useChatColumn：自定义档", () => {
  it("把像素值写到根节点变量上、挂 custom 档；改值换 key，切走后移除", () => {
    useThemeStore.setState({ chatColumnWidth: "custom", chatColumnCustomWidthPx: 900 });
    const view = render(
      <div data-testid="root" {...{ [THREAD_VIEW_ACTIVE_ATTR]: "true" }}>
        <ColumnProbe />
      </div>,
    );
    const root = view.getByTestId("root");
    expect(root.getAttribute(CHAT_TIER_ATTR)).toBe("custom");
    expect(root.style.getPropertyValue(CHAT_COLUMN_CUSTOM_VAR)).toBe("900px");
    const key = lastLayout!.layoutKey;
    expect(key).toContain("custom");
    act(() => setChatColumnCustomWidth(1000));
    expect(root.style.getPropertyValue(CHAT_COLUMN_CUSTOM_VAR)).toBe("1000px");
    expect(lastLayout!.layoutKey).not.toBe(key);
    act(() => useThemeStore.getState().setChatColumnWidth("standard"));
    expect(root.hasAttribute(CHAT_TIER_ATTR)).toBe(false);
    expect(root.style.getPropertyValue(CHAT_COLUMN_CUSTOM_VAR)).toBe("");
  });

  it("紧凑模式不写自定义变量", () => {
    useThemeStore.setState({ chatColumnWidth: "custom", chatColumnCustomWidthPx: 900 });
    function CompactProbe() {
      const ref = useRef<HTMLDivElement>(null);
      useChatColumn(ref, true, false, false);
      return <div ref={ref} />;
    }
    const view = render(
      <div data-testid="root" {...{ [THREAD_VIEW_ACTIVE_ATTR]: "true" }}>
        <CompactProbe />
      </div>,
    );
    const root = view.getByTestId("root");
    expect(root.hasAttribute(CHAT_TIER_ATTR)).toBe(false);
    expect(root.style.getPropertyValue(CHAT_COLUMN_CUSTOM_VAR)).toBe("");
  });
});
