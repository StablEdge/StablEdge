import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEditorStore } from "../../stores/editorStore";
import { newFileTab } from "../../stores/editorTabs";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { ChatPeekLayer } from "./ChatPeekLayer";
import { PEEK_DOCK_GAP_PX, PEEK_DOCK_TRANSITION_MS, PEEK_SETTLE_SLACK_MS } from "./constants";
import { PREF_KEY_CHAT_PEEK_RATIO, PREF_KEY_CHAT_PEEK_SIDE } from "./peekDockPrefs";
import { CHAT_PEEK_KIND, useChatPeekStore } from "./chatPeekStore";

vi.mock("../../platform/invoke", () => ({
  invokeCmd: vi.fn(() => Promise.resolve(undefined)),
  // 偏好的防抖保存（uiPreferencesStore）走 invokeCommand；批量跑时定时器可能在本文件内到点。
  invokeCommand: vi.fn(() => Promise.resolve(undefined)),
  CommandError: { is: () => false },
}));
vi.mock("./ChatPeekPanel", () => ({
  ChatPeekPanel: ({ settled }: { settled: boolean }) => (
    <button type="button" data-settled={String(settled)}>
      inside
    </button>
  ),
}));

const PATH = "/ws/a.ts";

function renderLayer(editorPanelHidden = true) {
  const ui = (hidden: boolean) => (
    <div id="root">
      <div data-conversation-pane>
        <button type="button">chat</button>
        <button
          type="button"
          onClick={() => useChatPeekStore.setState((s) => ({ openSeq: s.openSeq + 1 }))}
        >
          trigger
        </button>
      </div>
      <ChatPeekLayer editorPanelHidden={hidden} suspended={false} />
    </div>
  );
  const result = render(ui(editorPanelHidden));
  return { ...result, setEditorHidden: (hidden: boolean) => result.rerender(ui(hidden)) };
}

function clickOn(element: Element) {
  fireEvent.pointerDown(element);
  fireEvent.click(element);
}

beforeEach(() => {
  useEditorStore.setState({
    tabs: [{ ...newFileTab(PATH), loading: false }],
    documentContentByPath: {},
    activeKey: null,
  });
  useChatPeekStore.setState({
    target: { kind: CHAT_PEEK_KIND.FILE, tabId: PATH, ownsTab: false, previousActiveKey: null },
    openSeq: 1,
    confirmingDiscard: false,
  });
  useUiPreferences.setState((s) => {
    const values = { ...s.values };
    delete values[PREF_KEY_CHAT_PEEK_SIDE];
    delete values[PREF_KEY_CHAT_PEEK_RATIO];
    return { values };
  });
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

/** jsdom 没有布局：给工作区外框和对话区一个假尺寸。 */
function mockRects(conversationWidth: number) {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const width = this.hasAttribute("data-conversation-pane") ? conversationWidth : 2000;
    return {
      left: 0,
      top: 0,
      width,
      height: 800,
      right: width,
      bottom: 800,
      x: 0,
      y: 0,
    } as DOMRect;
  });
}

describe("ChatPeekLayer", () => {
  it("renders the peek region and closes on Escape", () => {
    renderLayer();
    expect(screen.getByRole("region")).toBeTruthy();
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(useChatPeekStore.getState().target).toBeNull();
  });

  it("ignores an Escape that something else already handled", () => {
    renderLayer();
    const event = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    event.preventDefault();
    act(() => {
      window.dispatchEvent(event);
    });
    expect(useChatPeekStore.getState().target).not.toBeNull();
  });

  it("closes on a click outside, but not on clicks inside the peek", () => {
    renderLayer();
    act(() => clickOn(screen.getByText("inside")));
    expect(useChatPeekStore.getState().target).not.toBeNull();
    act(() => clickOn(screen.getByText("chat")));
    expect(useChatPeekStore.getState().target).toBeNull();
  });

  it("keeps the peek when the same click opened new content", () => {
    renderLayer();
    act(() => clickOn(screen.getByText("trigger")));
    expect(useChatPeekStore.getState().target).not.toBeNull();
  });

  it("docks on the configured side and only squeezes the conversation pane", () => {
    mockRects(2000);
    useUiPreferences.setState((s) => ({
      values: {
        ...s.values,
        [PREF_KEY_CHAT_PEEK_SIDE]: "right",
        [PREF_KEY_CHAT_PEEK_RATIO]: "0.4",
      },
    }));
    const { container } = renderLayer();
    const region = screen.getByRole("region");
    expect(region.getAttribute("data-peek-side")).toBe("right");
    expect(region.hasAttribute("data-peek-overlay")).toBe(false);
    const pane = container.querySelector<HTMLElement>("[data-conversation-pane]")!;
    expect(pane.style.paddingRight).toBe(`${800 + PEEK_DOCK_GAP_PX}px`);
    expect(pane.style.paddingLeft).toBe("");
  });

  it("snaps the conversation padding in one step instead of animating it", () => {
    mockRects(2000);
    const { container } = renderLayer();
    const pane = container.querySelector<HTMLElement>("[data-conversation-pane]")!;
    expect(pane.style.paddingLeft || pane.style.paddingRight).not.toBe("");
    expect(pane.style.transition).toBe("");
  });

  it("tells the panel it has settled only after the slide-in finishes", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    renderLayer();
    const settledAttr = () => screen.getByText("inside").getAttribute("data-settled");
    expect(settledAttr()).toBe("false");
    act(() => {
      vi.advanceTimersByTime(PEEK_DOCK_TRANSITION_MS + PEEK_SETTLE_SLACK_MS - 1);
    });
    expect(settledAttr()).toBe("false");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(settledAttr()).toBe("true");
  });

  it("floats over a conversation too narrow to share", () => {
    mockRects(700);
    const { container } = renderLayer();
    expect(screen.getByRole("region").hasAttribute("data-peek-overlay")).toBe(true);
    const pane = container.querySelector<HTMLElement>("[data-conversation-pane]")!;
    expect(pane.style.paddingLeft).toBe("");
  });

  it("pins into the editor once the editor pane becomes visible", () => {
    const { setEditorHidden } = renderLayer();
    act(() => setEditorHidden(false));
    expect(useChatPeekStore.getState().target).toBeNull();
    expect(useEditorStore.getState().activeKey).toBe(PATH);
    expect(screen.queryByRole("region")).toBeNull();
  });
});
