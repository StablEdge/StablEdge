/**
 * BuilderPanel 浮动模式避让内嵌浏览器（几何细节见 taskBuilderBrowserAvoid.test.ts）。
 * jsdom 不排版：浏览器区域用打桩的 getBoundingClientRect 模拟。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import { FLOATING_WINDOW_DRAG_HANDLE_ATTR } from "../../../../shared/ui/overlay";
import {
  getBrowserOverlaySuspendedSnapshot,
  resetBrowserOverlaySuspend,
} from "../../../../stores/browserOverlaySuspend";
import { TASK_BUILDER_BROWSER_AVOID, TASK_BUILDER_FLOATING } from "../../constants";
import { BuilderPanel } from "./BuilderPanel";

vi.mock("./BuilderChatWorkspace", () => ({
  BuilderChatWorkspace: () => <div data-testid="builder-workspace" />,
}));

type PanelProps = ComponentProps<typeof BuilderPanel>;
type Box = { x: number; y: number; width: number; height: number };

const VIEWPORT = { width: 1440, height: 900 };
const SIZE = { width: 420, height: 560 };
/** 右半边是浏览器（标题栏以下到底）。 */
const RIGHT_BROWSER: Box = { x: 800, y: 36, width: 640, height: 864 };
const FULL_BROWSER: Box = { x: 0, y: 36, width: 1440, height: 864 };
const originalViewport = { width: window.innerWidth, height: window.innerHeight };

function setViewport(width: number, height: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
}

function props(overrides: Partial<PanelProps> = {}): PanelProps {
  const noop = vi.fn();
  return {
    mode: "floating",
    position: null,
    size: SIZE,
    dockedWidth: SIZE.width,
    conversations: [],
    openConversations: [],
    activeThreadId: null,
    segments: [],
    busy: false,
    streaming: false,
    streamingConversationId: null,
    streamingTurnId: null,
    error: null,
    question: null,
    approval: null,
    shellPolicy: "always",
    modelKey: "",
    effortByModel: {},
    enableThinking: false,
    onModeChange: noop,
    onPositionChange: noop,
    onSizeChange: noop,
    onDockedWidthChange: noop,
    onCreateConversation: noop,
    onSwitchConversation: noop,
    onCloseConversation: noop,
    onReorderConversation: noop,
    onSend: noop,
    onAbort: noop,
    onAnswer: noop,
    onApprove: noop,
    onShellPolicyChange: noop,
    onModelChange: noop,
    onModelEffortChange: noop,
    onThinkingChange: noop,
    onClose: noop,
    ...overrides,
  };
}

/** 假的内嵌浏览器区域。 */
function BrowserSurface({ box }: { box: Box }) {
  return (
    <div
      data-browser-native-surface
      ref={(el) => {
        if (!el) return;
        el.getBoundingClientRect = () =>
          ({
            ...box,
            left: box.x,
            top: box.y,
            right: box.x + box.width,
            bottom: box.y + box.height,
            toJSON: () => box,
          }) as DOMRect;
      }}
    />
  );
}

function panel(): HTMLElement {
  return screen.getByRole("dialog", { name: "任务搭建 Agent" });
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("BuilderPanel 浮动模式避让内嵌浏览器", () => {
  afterEach(() => {
    setViewport(originalViewport.width, originalViewport.height);
    resetBrowserOverlaySuspend();
  });

  it("没摆过且右上是浏览器：首次放到不相交的角（左上），不写回", () => {
    setViewport(VIEWPORT.width, VIEWPORT.height);
    const onPositionChange = vi.fn();
    render(
      <>
        <BrowserSurface box={RIGHT_BROWSER} />
        <BuilderPanel {...props({ onPositionChange })} />
      </>,
    );
    expect(panel().style.left).toBe(`${TASK_BUILDER_FLOATING.edgeMargin}px`);
    expect(panel().style.top).toBe(
      `${TASK_BUILDER_FLOATING.titlebarInset + TASK_BUILDER_FLOATING.edgeMargin}px`,
    );
    expect(onPositionChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("摆过的位置压到浏览器：吸附到最近的不重叠位置并写回，带 160ms 缓动过渡", () => {
    setViewport(VIEWPORT.width, VIEWPORT.height);
    const onPositionChange = vi.fn();
    render(
      <>
        <BrowserSurface box={RIGHT_BROWSER} />
        <BuilderPanel {...props({ position: { x: 600, y: 200 }, onPositionChange })} />
      </>,
    );
    const snappedX = RIGHT_BROWSER.x - SIZE.width - TASK_BUILDER_BROWSER_AVOID.browserGap;
    expect(onPositionChange).toHaveBeenCalledWith({ x: snappedX, y: 200 });
    expect(panel().style.left).toBe(`${snappedX}px`);
    expect(panel().style.transition).toContain(`${TASK_BUILDER_BROWSER_AVOID.snapMs}ms`);
    expect(panel().style.transition).toContain(TASK_BUILDER_BROWSER_AVOID.snapEasing);
  });

  it("拖到浏览器上松手：吸附开浏览器，拖动过程中挂起、松手且放得下则恢复", async () => {
    setViewport(VIEWPORT.width, VIEWPORT.height);
    const onPositionChange = vi.fn();
    const view = render(
      <>
        <BrowserSurface box={RIGHT_BROWSER} />
        <BuilderPanel {...props({ position: { x: 100, y: 200 }, onPositionChange })} />
      </>,
    );
    expect(onPositionChange).not.toHaveBeenCalled();
    const handle = panel().querySelector(`[${FLOATING_WINDOW_DRAG_HANDLE_ATTR}]`) as Element;
    fireEvent.pointerDown(handle, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(window, { clientX: 500, clientY: 0 });
    expect(getBrowserOverlaySuspendedSnapshot()).toBe(true);
    fireEvent.pointerUp(window, { clientX: 500, clientY: 0 });
    expect(onPositionChange).toHaveBeenLastCalledWith({ x: 600, y: 200 });

    // 父组件把松手位置写回后，避让把它推到浏览器左侧外沿。
    view.rerender(
      <>
        <BrowserSurface box={RIGHT_BROWSER} />
        <BuilderPanel {...props({ position: { x: 600, y: 200 }, onPositionChange })} />
      </>,
    );
    const snappedX = RIGHT_BROWSER.x - SIZE.width - TASK_BUILDER_BROWSER_AVOID.browserGap;
    expect(onPositionChange).toHaveBeenLastCalledWith({ x: snappedX, y: 200 });
    await waitFor(() => expect(getBrowserOverlaySuspendedSnapshot()).toBe(false));
  });

  it("浏览器占满时才挂起浏览器，并在面板里显示一行说明；收起后恢复", async () => {
    setViewport(VIEWPORT.width, VIEWPORT.height);
    const view = render(
      <>
        <BrowserSurface box={FULL_BROWSER} />
        <BuilderPanel {...props({ position: { x: 600, y: 200 } })} />
      </>,
    );
    expect(screen.getByRole("status")).toHaveTextContent("「AI 搭建」开着时网页暂停显示");
    expect(getBrowserOverlaySuspendedSnapshot()).toBe(true);
    view.unmount();
    await waitFor(() => expect(getBrowserOverlaySuspendedSnapshot()).toBe(false));
  });
});
