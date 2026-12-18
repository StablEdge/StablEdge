import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat";
import { LOW_GRAPHICS_ATTR } from "../../shared/theme/constants";
import {
  FIND_CAPSULE_ENTER_CLASS,
  FIND_CAPSULE_ENTER_MS,
  FIND_CAPSULE_EXIT_CLASS,
  FIND_CAPSULE_EXIT_MS,
} from "./constants";
import { useConversationFindStore } from "./conversationFindStore";
import { measureFindCapsule } from "./useFindCapsuleLayout";

const THREAD = "t1";

const chatState = {
  segmentsByThread: {} as Record<string, ChatSegment[]>,
  hydratedRevisionByThread: { [THREAD]: 1 },
  ensureThreadHydrated: vi.fn(async () => {}),
};

vi.mock("../../stores/chatStore", () => ({
  useChatStore: (selector: (state: typeof chatState) => unknown) => selector(chatState),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key,
  }),
}));

const { ConversationFindCapsule } = await import("./ConversationFindCapsule");

function seg(id: string, content: string): ChatSegment {
  return {
    id,
    threadId: THREAD,
    turnId: "turn-1",
    seqNo: 1,
    createdAt: 1,
    role: "assistant",
    segType: "assistant_final",
    content,
  };
}

function mockReducedMotion(matches: boolean) {
  window.matchMedia = ((query: string) => ({
    matches,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

function capsule() {
  return screen.getByTestId("conversation-find-capsule");
}

function input(): HTMLInputElement {
  return screen.getByLabelText("find.inputLabel") as HTMLInputElement;
}

function openFind() {
  act(() => useConversationFindStore.getState().open(THREAD));
}

beforeEach(() => {
  vi.useFakeTimers();
  mockReducedMotion(false);
  document.documentElement.removeAttribute(LOW_GRAPHICS_ATTR);
  chatState.segmentsByThread = { [THREAD]: [seg("a1", "foo bar foo"), seg("a2", "FOO")] };
  useConversationFindStore.setState({ byThread: {}, revealByThread: {} });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ConversationFindCapsule", () => {
  it("关闭时不渲染；打开后聚焦输入框", () => {
    render(<ConversationFindCapsule threadId={THREAD} />);
    expect(screen.queryByTestId("conversation-find-capsule")).toBeNull();
    openFind();
    expect(document.activeElement).toBe(input());
  });

  it("已打开时再次 Ctrl/Cmd+F（store.open）全选输入", () => {
    render(<ConversationFindCapsule threadId={THREAD} />);
    openFind();
    fireEvent.change(input(), { target: { value: "foo" } });
    input().setSelectionRange(3, 3);
    openFind();
    expect(input().selectionStart).toBe(0);
    expect(input().selectionEnd).toBe(3);
  });

  it("计数 N/M、aria-live、按钮 aria-label 与 tooltip", () => {
    render(<ConversationFindCapsule threadId={THREAD} />);
    openFind();
    fireEvent.change(input(), { target: { value: "foo" } });
    expect(screen.getByTestId("conversation-find-count").textContent).toBe(
      'find.matchCount:{"current":1,"total":3}',
    );
    const live = screen.getByRole("status");
    expect(live).toHaveAttribute("aria-live", "polite");
    expect(live.textContent).toBe('find.matchCountLive:{"current":1,"total":3}');
    for (const label of ["find.prev", "find.next", "find.close"]) {
      const button = screen.getByRole("button", { name: label });
      expect(button.getAttribute("title")).toContain(label);
    }
  });

  it("0 命中时显示明确的空状态并禁用上下按钮", () => {
    render(<ConversationFindCapsule threadId={THREAD} />);
    openFind();
    fireEvent.change(input(), { target: { value: "不存在" } });
    expect(screen.getByTestId("conversation-find-count").textContent).toBe("find.noMatches");
    expect(screen.getByRole("status").textContent).toBe("find.noMatchesLive");
    expect(input()).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: "find.next" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "find.prev" })).toBeDisabled();
  });

  it("Enter 下一个、Shift+Enter 上一个，并发出带段内序号的定位请求", () => {
    render(<ConversationFindCapsule threadId={THREAD} />);
    openFind();
    fireEvent.change(input(), { target: { value: "foo" } });
    const reveal = () => useConversationFindStore.getState().revealByThread[THREAD];
    expect(reveal()).toMatchObject({ segmentId: "a1", ordinal: 0 });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(reveal()).toMatchObject({ segmentId: "a1", ordinal: 1 });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(reveal()).toMatchObject({ segmentId: "a2", ordinal: 0 });
    fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
    expect(reveal()).toMatchObject({ segmentId: "a1", ordinal: 1 });
  });

  it("流式追加内容：计数增量更新，当前命中不跳", () => {
    const view = render(<ConversationFindCapsule threadId={THREAD} />);
    openFind();
    fireEvent.change(input(), { target: { value: "foo" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    fireEvent.keyDown(input(), { key: "Enter" });
    const nonce = useConversationFindStore.getState().revealByThread[THREAD].nonce;
    // a1 里又流出两处 foo：当前命中仍是 a2 的第 0 处，序号变为 5 中的第 5 个。
    chatState.segmentsByThread = {
      [THREAD]: [seg("a1", "foo bar foo foo foo"), seg("a2", "FOO")],
    };
    view.rerender(<ConversationFindCapsule threadId={THREAD} />);
    expect(screen.getByTestId("conversation-find-count").textContent).toBe(
      'find.matchCount:{"current":5,"total":5}',
    );
    const reveal = useConversationFindStore.getState().revealByThread[THREAD];
    expect(reveal).toMatchObject({ segmentId: "a2", ordinal: 0, nonce });
  });

  it("Esc 关闭并清除定位请求；关闭按钮同样生效", () => {
    render(<ConversationFindCapsule threadId={THREAD} />);
    openFind();
    fireEvent.change(input(), { target: { value: "foo" } });
    fireEvent.keyDown(input(), { key: "Escape" });
    const state = useConversationFindStore.getState();
    expect(state.byThread[THREAD].open).toBe(false);
    expect(state.revealByThread[THREAD]).toBeUndefined();
    openFind();
    fireEvent.click(screen.getByRole("button", { name: "find.close" }));
    expect(useConversationFindStore.getState().byThread[THREAD].open).toBe(false);
  });

  it("进入 / 退出动画类名，播完后移除并卸载", () => {
    render(<ConversationFindCapsule threadId={THREAD} />);
    openFind();
    expect(capsule()).toHaveClass(FIND_CAPSULE_ENTER_CLASS);
    act(() => vi.advanceTimersByTime(FIND_CAPSULE_ENTER_MS));
    expect(capsule()).not.toHaveClass(FIND_CAPSULE_ENTER_CLASS);
    act(() => useConversationFindStore.getState().close(THREAD));
    expect(capsule()).toHaveClass(FIND_CAPSULE_EXIT_CLASS);
    act(() => vi.advanceTimersByTime(FIND_CAPSULE_EXIT_MS));
    expect(screen.queryByTestId("conversation-find-capsule")).toBeNull();
  });

  it("prefers-reduced-motion 下不加动画类，关闭立即卸载", () => {
    mockReducedMotion(true);
    render(<ConversationFindCapsule threadId={THREAD} />);
    openFind();
    expect(capsule()).not.toHaveClass(FIND_CAPSULE_ENTER_CLASS);
    act(() => useConversationFindStore.getState().close(THREAD));
    expect(screen.queryByTestId("conversation-find-capsule")).toBeNull();
  });

  it("低图形模式下不加动画类", () => {
    document.documentElement.setAttribute(LOW_GRAPHICS_ATTR, "");
    render(<ConversationFindCapsule threadId={THREAD} />);
    openFind();
    expect(capsule()).not.toHaveClass(FIND_CAPSULE_ENTER_CLASS);
    expect(capsule()).not.toHaveClass(FIND_CAPSULE_EXIT_CLASS);
  });
});

describe("measureFindCapsule", () => {
  it("空白够时贴在右侧操作区左边", () => {
    const layout = measureFindCapsule({ left: 0, right: 1000 }, 800);
    expect(layout.compact).toBe(false);
    expect(layout.style.right).toBeGreaterThan(200);
    expect(layout.style.width).toBeGreaterThan(0);
  });

  it("很窄时进入紧凑形态，盖住整条标签栏", () => {
    const layout = measureFindCapsule({ left: 0, right: 300 }, 120);
    expect(layout.compact).toBe(true);
    expect(layout.style.left).toBeDefined();
    expect(layout.style.right).toBeDefined();
  });
});
