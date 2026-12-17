import { act, render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClampedUserBubbleContent } from "../../components/Chat/ClampedUserBubbleContent";
import { TurnProcessFold } from "../chat/turn-fold/TurnProcessFold";
import { JUMP_HIGHLIGHT_ATTR, JUMP_HIGHLIGHT_KIND } from "../jump-highlight/constants";
import { FIND_ACTIVE_ATTR, FIND_SEGMENT_ATTR } from "./constants";
import { useConversationFindStore } from "./conversationFindStore";
import { useConversationFindReveal } from "./useConversationFindReveal";
import { ConversationFindTabLayer } from "./ConversationFindTabLayer";
import {
  flushFrames,
  installFakeHighlights,
  type InstalledHighlights,
} from "./__tests__/fakeHighlights";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("../../stores/chatStore", () => ({
  useChatStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ segmentsByThread: {}, ensureThreadHydrated: async () => {} }),
}));

const THREAD = "t1";
let fake: InstalledHighlights;
const scrollTo = vi.fn();

function Harness({ children, version = 0 }: { children: React.ReactNode; version?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useConversationFindReveal(true, THREAD, ref, version);
  return (
    <div ref={ref} data-testid="scroll-box">
      {children}
    </div>
  );
}

function Segment({ id, text }: { id: string; text: string }) {
  return (
    <div {...{ [FIND_SEGMENT_ATTR]: id }}>
      <p>{text}</p>
    </div>
  );
}

function search(query: string, segmentId: string, ordinal = 0) {
  act(() => {
    const store = useConversationFindStore.getState();
    store.open(THREAD);
    store.setQuery(THREAD, query);
    store.requestReveal(THREAD, segmentId, ordinal);
  });
}

beforeEach(() => {
  fake = installFakeHighlights();
  scrollTo.mockReset();
  HTMLElement.prototype.scrollTo = scrollTo as unknown as HTMLElement["scrollTo"];
  useConversationFindStore.setState({ byThread: {}, revealByThread: {} });
});

afterEach(() => {
  fake.uninstall();
});

describe("useConversationFindReveal", () => {
  it("只高亮关键词而不是整条消息，并滚到关键词所在位置", async () => {
    render(
      <Harness>
        <Segment id="s1" text="first needle" />
        <Segment id="s2" text="second needle and needle" />
      </Harness>,
    );
    // jsdom 不做布局：给命中的 Range 一个在视口下方的位置。
    const rangeProto = Range.prototype as unknown as { getBoundingClientRect?: () => DOMRect };
    const original = rangeProto.getBoundingClientRect;
    const BELOW_VIEWPORT_TOP = 1000;
    rangeProto.getBoundingClientRect = () =>
      ({
        top: BELOW_VIEWPORT_TOP,
        bottom: BELOW_VIEWPORT_TOP + 10,
        left: 0,
        right: 10,
        height: 10,
        width: 10,
      }) as DOMRect;
    search("needle", "s2", 1);
    await waitFor(() => expect(fake.currentText()).toBe("needle"));
    expect(fake.matchTexts()).toHaveLength(2);
    const root = document.querySelector(`[${FIND_SEGMENT_ATTR}="s2"]`)!;
    // 支持 Highlight API 时不再给整段闪现底色。
    await waitFor(() => expect(root.getAttribute(FIND_ACTIVE_ATTR)).toBe("true"));
    expect(root.hasAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(false);
    await waitFor(() => expect(scrollTo).toHaveBeenCalled());
    // 滚到关键词本身（而不是段落顶部 0）。
    expect(scrollTo.mock.calls[0][0]).toMatchObject({ top: expect.any(Number) });
    expect((scrollTo.mock.calls[0][0] as { top: number }).top).toBeGreaterThan(0);
    rangeProto.getBoundingClientRect = original;
  });

  it("命中在折叠的执行过程里：先展开再定位", async () => {
    render(
      <Harness>
        <TurnProcessFold
          toolCount={1}
          collapseOnMount={false}
          findSegmentIds={["s-fold"]}
          renderBody={() => <Segment id="s-fold" text="hidden keyword inside" />}
        />
      </Harness>,
    );
    expect(screen.getByRole("button")).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(/hidden keyword/)).toBeNull();
    search("keyword", "s-fold");
    await waitFor(() =>
      expect(screen.getByRole("button")).toHaveAttribute("aria-expanded", "true"),
    );
    await waitFor(() => expect(fake.currentText()).toBe("keyword"));
  });

  it("命中在折叠的用户长气泡里：自动展开", async () => {
    const heights = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(500);
    render(
      <Harness>
        <div {...{ [FIND_SEGMENT_ATTR]: "u1" }}>
          <ClampedUserBubbleContent findSegmentId="u1">
            long text with target
          </ClampedUserBubbleContent>
        </div>
      </Harness>,
    );
    const toggle = screen.getByTestId("user-bubble-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    search("target", "u1");
    await waitFor(() =>
      expect(screen.getByTestId("user-bubble-toggle")).toHaveAttribute("aria-expanded", "true"),
    );
    heights.mockRestore();
  });

  it("手动展开 A 后查找命中 B：A 收起，只留 B 一条展开", async () => {
    const heights = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(500);
    render(
      <Harness>
        {["a", "b"].map((id) => (
          <div key={id} data-testid={`bubble-${id}`} {...{ [FIND_SEGMENT_ATTR]: id }}>
            <ClampedUserBubbleContent findSegmentId={id}>
              long text {id} target
            </ClampedUserBubbleContent>
          </div>
        ))}
      </Harness>,
    );
    const toggleOf = (id: string) =>
      screen.getByTestId(`bubble-${id}`).querySelector('[data-testid="user-bubble-toggle"]')!;
    act(() => (toggleOf("a") as HTMLButtonElement).click());
    expect(toggleOf("a")).toHaveAttribute("aria-expanded", "true");
    search("target", "b");
    await waitFor(() => expect(toggleOf("b")).toHaveAttribute("aria-expanded", "true"));
    expect(toggleOf("a")).toHaveAttribute("aria-expanded", "false");
    expect(document.querySelectorAll(".sd-bubblePanel")).toHaveLength(1);
    heights.mockRestore();
  });

  it("目标段落尚未挂载（渲染窗口外）：挂载后再定位", async () => {
    const view = render(
      <Harness version={0}>
        <Segment id="s1" text="nothing" />
      </Harness>,
    );
    search("later", "s9");
    await flushFrames(3);
    expect(fake.currentText()).toBeNull();
    view.rerender(
      <Harness version={1}>
        <Segment id="s1" text="nothing" />
        <Segment id="s9" text="loaded later" />
      </Harness>,
    );
    await waitFor(() => expect(fake.currentText()).toBe("later"));
  });

  it("没有关键词的跳转（全局搜索）退回整段闪现底色", async () => {
    render(
      <Harness>
        <Segment id="s1" text="abc" />
      </Harness>,
    );
    act(() => useConversationFindStore.getState().requestReveal(THREAD, "s1"));
    const root = document.querySelector(`[${FIND_SEGMENT_ATTR}="s1"]`)!;
    await waitFor(() =>
      expect(root.getAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(JUMP_HIGHLIGHT_KIND.BLOCK),
    );
  });

  it("胶囊叠在标签栏这一行：打开前后对话区的布局行不变", () => {
    const view = render(
      <div data-testid="pane" className="flex flex-col">
        <ConversationFindTabLayer threadId={THREAD}>
          <div data-testid="tabs">tabs</div>
        </ConversationFindTabLayer>
        <div data-testid="thread">thread</div>
      </div>,
    );
    const pane = screen.getByTestId("pane");
    const rowsBefore = Array.from(pane.children);
    const tabRow = screen.getByTestId("conversation-tab-row");
    const tabRowChildren = tabRow.children.length;
    act(() => useConversationFindStore.getState().open(THREAD));
    const capsule = screen.getByTestId("conversation-find-capsule");
    // 对话区的直接子节点（布局行）不增不减；胶囊在标签行内部、绝对定位。
    expect(Array.from(pane.children)).toEqual(rowsBefore);
    expect(tabRow.contains(capsule)).toBe(true);
    expect(tabRow.children.length).toBe(tabRowChildren + 1);
    expect(capsule.className).toContain("absolute");
    expect(capsule.parentElement?.className).toContain("absolute");
    expect(screen.getByTestId("tabs").parentElement).toBe(tabRow);
    view.unmount();
  });

  it("关闭查找时清除所有高亮与标记", async () => {
    render(
      <Harness>
        <Segment id="s1" text="foo foo" />
      </Harness>,
    );
    search("foo", "s1");
    await waitFor(() => expect(fake.currentText()).toBe("foo"));
    act(() => useConversationFindStore.getState().close(THREAD));
    await flushFrames();
    expect(fake.registry.size).toBe(0);
    expect(document.querySelector(`[${FIND_ACTIVE_ATTR}]`)).toBeNull();
  });
});
