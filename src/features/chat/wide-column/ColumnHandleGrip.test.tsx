/**
 * 宽度手柄样式（uiux-1117/column-handle）：去掉整列高的蓝线，改成跟手的小抓手 + 渐隐细线；
 * 拖动时本侧品牌色、对侧镜像、内侧宽度标签（到上下限加「最大 / 最小」）；键盘聚焦带操作提示。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { useThemeStore } from "../../../stores/themeStore";
import {
  CHAT_COLUMN_CUSTOM_MIN_PX,
  DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX,
} from "../../../shared/theme/chatLayout";
import { THREAD_VIEW_ACTIVE_ATTR } from "../useFloatingComposer";
import { ChatColumnResizeHandles } from "./ChatColumnResizeHandles";
import { CHAT_COLUMN_GRIP_Y_VAR } from "./columnGrip";
import { chatColumnWidthLimit, FALLBACK_ROOT_FONT_PX } from "./columnResize";
import { CHAT_COLUMN_CONTAINER_CLASS, CHAT_COLUMN_INLINE_PAD_REM } from "./constants";

const COLUMN_PX = 768;
const COLUMN_TOP = 100;
const COLUMN_HEIGHT = 800;
const CONTAINER_PX = 1600;
const AVAIL_PX = CONTAINER_PX - 2 * CHAT_COLUMN_INLINE_PAD_REM * FALLBACK_ROOT_FONT_PX;

function rect(width: number, top = 0, height = 0): DOMRect {
  return { width, left: 0, right: width, top, bottom: top + height, height } as DOMRect;
}

function renderHandles() {
  render(
    <div {...{ [THREAD_VIEW_ACTIVE_ATTR]: "true" }}>
      <div data-testid="container" className={CHAT_COLUMN_CONTAINER_CLASS}>
        <ChatColumnResizeHandles />
      </div>
    </div>,
  );
  screen.getByTestId("container").getBoundingClientRect = () => rect(CONTAINER_PX);
  const overlay = screen.getByTestId("chat-column-resize-overlay");
  overlay.getBoundingClientRect = () => rect(COLUMN_PX, COLUMN_TOP, COLUMN_HEIGHT);
  return {
    overlay,
    left: screen.getByTestId("chat-column-resize-left"),
    right: screen.getByTestId("chat-column-resize-right"),
  };
}

const grip = (edge: string) => screen.getByTestId(`chat-column-grip-${edge}`);
const label = (edge: string) => screen.queryByTestId(`chat-column-width-label-${edge}`);

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useThemeStore.setState({
    chatColumnWidth: "auto",
    chatColumnCustomWidthPx: DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("宽度手柄样式", () => {
  it("平时：没有整列高的蓝线，抓手和细线都透明，悬停延迟 120ms 淡入，没有宽度标签", () => {
    const { overlay } = renderHandles();
    expect(overlay.innerHTML).not.toContain("bg-brand-500/70");
    expect(overlay.innerHTML).not.toContain("h-full w-0.5");
    for (const edge of ["left", "right"]) {
      const el = grip(edge);
      expect(el).toHaveAttribute("data-visual", "idle");
      expect(el.classList.contains("opacity-0")).toBe(true);
      expect(el.className).toContain("group-hover:delay-[120ms]");
      expect(el.className).toContain("duration-150");
      expect(el.className).toContain("h-9 w-1");
      expect(label(edge)).toBeNull();
    }
  });

  it("悬停移动：抓手高度跟着鼠标走，夹在列高 10%～90%", () => {
    const { overlay, right } = renderHandles();
    fireEvent.pointerMove(right, { clientY: COLUMN_TOP + COLUMN_HEIGHT / 2 });
    expect(overlay.style.getPropertyValue(CHAT_COLUMN_GRIP_Y_VAR)).toBe("50.00%");
    fireEvent.pointerMove(right, { clientY: COLUMN_TOP });
    expect(overlay.style.getPropertyValue(CHAT_COLUMN_GRIP_Y_VAR)).toBe("10.00%");
    fireEvent.pointerMove(right, { clientY: COLUMN_TOP + COLUMN_HEIGHT * 2 });
    expect(overlay.style.getPropertyValue(CHAT_COLUMN_GRIP_Y_VAR)).toBe("90.00%");
    expect(label("right")).toBeNull();
  });

  it("拖动中：本侧品牌色、对侧镜像，内侧标签显示宽度；松手撤回", () => {
    const { right } = renderHandles();
    fireEvent.pointerDown(right, { button: 0, pointerId: 1, clientX: 1000, clientY: 500 });
    expect(grip("right")).toHaveAttribute("data-visual", "active");
    expect(grip("right").classList.contains("bg-brand-500")).toBe(true);
    expect(grip("right").classList.contains("transition-none")).toBe(true);
    expect(grip("left")).toHaveAttribute("data-visual", "mirror");
    expect(grip("left").classList.contains("bg-brand-500/35")).toBe(true);
    expect(label("right")).toHaveTextContent(`${COLUMN_PX} px`);
    expect(label("left")).toBeNull();
    fireEvent.pointerMove(right, { pointerId: 1, clientX: 1050, clientY: 500 });
    expect(label("right")?.textContent).toBe(`${COLUMN_PX + 100} px`);
    fireEvent.pointerUp(right, { pointerId: 1 });
    expect(grip("right")).toHaveAttribute("data-visual", "idle");
    expect(grip("left")).toHaveAttribute("data-visual", "idle");
    expect(label("right")).toBeNull();
  });

  it("拖到上限 / 下限：标签加「最大」「最小」", () => {
    const { left } = renderHandles();
    fireEvent.pointerDown(left, { button: 0, pointerId: 1, clientX: 400 });
    fireEvent.pointerMove(left, { pointerId: 1, clientX: -9000 });
    expect(label("left")?.textContent).toBe(`${AVAIL_PX} px · 最大`);
    fireEvent.pointerMove(left, { pointerId: 1, clientX: 9000 });
    expect(label("left")?.textContent).toBe(`${CHAT_COLUMN_CUSTOM_MIN_PX} px · 最小`);
    fireEvent.pointerUp(left, { pointerId: 1 });
  });

  it("键盘聚焦：抓手居中带焦点环，标签带操作提示并随 ←/→ 更新；失焦撤回", () => {
    const { right } = renderHandles();
    fireEvent.focus(right);
    expect(grip("right").className).toContain("group-focus-visible:top-1/2");
    expect(grip("right").className).toContain("group-focus-visible:outline-focus");
    const shown = label("right");
    expect(shown?.className).toContain("group-focus-visible:opacity-100");
    expect(shown?.textContent).toBe(`${COLUMN_PX} px · ←/→ 调宽 · 双击恢复默认`);
    fireEvent.keyDown(right, { key: "ArrowRight" });
    expect(label("right")?.textContent).toBe(
      `${useThemeStore.getState().chatColumnCustomWidthPx} px · ←/→ 调宽 · 双击恢复默认`,
    );
    fireEvent.blur(right);
    expect(label("right")).toBeNull();
  });
});

describe("chatColumnWidthLimit", () => {
  it("上限取 min(自定义上限, 可用宽度)，下限是自定义下限", () => {
    expect(chatColumnWidthLimit(AVAIL_PX, AVAIL_PX)).toBe("max");
    expect(chatColumnWidthLimit(CHAT_COLUMN_CUSTOM_MIN_PX, AVAIL_PX)).toBe("min");
    expect(chatColumnWidthLimit(COLUMN_PX, AVAIL_PX)).toBeNull();
  });
});
