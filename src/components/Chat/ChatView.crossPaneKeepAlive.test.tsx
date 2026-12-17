// @vitest-environment jsdom
/**
 * 标签跨栏不重挂（reverse portal 宿主）：真实 chatStore + 真实标签栏拖动，ChatThreadView 换成
 * 带挂载计数、本地 state（草稿 / 已收流式片段）与滚动容器的桩。断言跨栏后挂载计数不变、
 * 草稿 / 流式片段 / 滚动位置都在、按下视图聚焦它现在所在的栏、产物面板归属跟着栏走。
 */
import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";

vi.mock("../../platform/invoke", async () => {
  const actual =
    await vi.importActual<typeof import("../../platform/invoke")>("../../platform/invoke");
  const reply = (cmd: string) => Promise.resolve(cmd === CMD.THREAD_LINK_LIST ? [] : undefined);
  return { ...actual, invokeCmd: reply, invokeCommand: reply };
});
vi.mock("../../platform/listen", async () => {
  const actual =
    await vi.importActual<typeof import("../../platform/listen")>("../../platform/listen");
  return { ...actual, listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)) };
});
vi.mock("@ant-design/x-markdown/es/XMarkdown/index.css", () => ({}));
vi.mock("../../features/media/viewer/MediaViewer", () => ({ MediaViewer: () => null }));
vi.mock("./ChatResourceContextMenu", () => ({ ChatResourceContextMenu: () => null }));
vi.mock("./ChatSelectionToolbar", () => ({ ChatSelectionToolbar: () => null }));
vi.mock("../../features/chat/ChatThreadView", async () => ({
  ChatThreadView: (await import("./ChatThreadViewProbe")).ChatThreadViewProbe,
}));

import { useChatStore } from "../../stores/chatStore";
import { resetThreadViewCounts, threadViewCounts as views } from "./chatThreadViewProbeCounts";
import type { ThreadStreamRuntime } from "../../stores/chatState";
import { CHAT_SCROLL_ROOT_ATTR } from "../../features/chat/system-turn/constants";
import { ChatView } from "./ChatView";
import { TAB_HEIGHT, TAB_PART, dragTabTo, layoutPanes, tabX } from "./chatPaneDragTestLayout";
import { paneState, seedChatPanes } from "./chatPaneTestSeed";

const LEFT = "left";
const RIGHT = "right";
const IDS = ["a", "b", "c", "d"];
const BAR_Y = TAB_HEIGHT / 2;
const SCROLLED_TOP = 640;
const DRAFT = "未发送的草稿";

function scrollable(el: HTMLElement) {
  let top = 0;
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = value;
    },
  });
  return el;
}

function zeroScrollIn(node: Node) {
  if (!(node instanceof HTMLElement)) return;
  node.querySelectorAll<HTMLElement>(`[${CHAT_SCROLL_ROOT_ATTR}]`).forEach((el) => {
    el.scrollTop = 0;
  });
}

/** jsdom 没有 moveBefore；再模拟浏览器节点被摘下 / 重插时滚动归零，验证宿主的快照还原。 */
function resetScrollOnDetach() {
  const insertBefore = Node.prototype.insertBefore;
  const removeChild = Node.prototype.removeChild;
  vi.spyOn(Node.prototype, "insertBefore").mockImplementation(function <T extends Node>(
    this: Node,
    node: T,
    child: Node | null,
  ): T {
    zeroScrollIn(node);
    return insertBefore.call(this, node, child) as T;
  });
  vi.spyOn(Node.prototype, "removeChild").mockImplementation(function <T extends Node>(
    this: Node,
    node: T,
  ): T {
    zeroScrollIn(node);
    return removeChild.call(this, node) as T;
  });
}

function view(container: HTMLElement, id: string) {
  const found = container.querySelector<HTMLElement>(`[data-thread="${id}"]`);
  if (!found) throw new Error(`view ${id} not mounted`);
  return found;
}

function paneOfView(container: HTMLElement, id: string) {
  return view(container, id).closest<HTMLElement>("[data-chat-group]")?.dataset.chatGroup;
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  resetThreadViewCounts();
  seedChatPanes(
    [
      { id: LEFT, tabIds: ["a", "b"], activeId: "a" },
      { id: RIGHT, tabIds: ["c", "d"], activeId: "c" },
    ],
    IDS,
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("标签跨栏不重挂", () => {
  it("流式中的对话拖到另一栏：不重挂，草稿、已收片段、滚动位置都在，产物归属换成新栏", () => {
    useChatStore.setState({
      streamingByThread: { a: { turnId: "turn-a" } as ThreadStreamRuntime },
    });
    const { container, getByTestId } = render(<ChatView />);
    const layout = layoutPanes(container);
    fireEvent.change(getByTestId("draft-a"), { target: { value: DRAFT } });
    fireEvent.click(getByTestId("chunk-a"));
    fireEvent.click(getByTestId("chunk-a"));
    scrollable(getByTestId("scroll-a")).scrollTop = SCROLLED_TOP;
    expect(view(container, "a").dataset.owner).toBe(LEFT);
    resetScrollOnDetach();

    dragTabTo(layout.tab(LEFT, "a"), tabX(1, 1, TAB_PART.BEFORE), BAR_Y);

    expect(paneState(RIGHT).tabIds).toEqual(["c", "a", "d"]);
    expect(paneOfView(container, "a")).toBe(RIGHT);
    expect(views.mounts.a).toBe(1);
    expect(views.unmounts.a).toBeUndefined();
    expect(getByTestId("draft-a")).toHaveValue(DRAFT);
    expect(view(container, "a").dataset.chunks).toBe("2");
    expect(view(container, "a").dataset.streaming).toBe("true");
    expect(view(container, "a").dataset.active).toBe("true");
    expect(getByTestId("scroll-a").scrollTop).toBe(SCROLLED_TOP);
    expect(view(container, "a").dataset.owner).toBe(RIGHT);
  });

  it("原栏被移空而关闭：视图停车后摆进新栏，仍不重挂、滚动位置还原", () => {
    seedChatPanes(
      [
        { id: LEFT, tabIds: ["c", "d"], activeId: "c" },
        { id: RIGHT, tabIds: ["a"], activeId: "a" },
      ],
      IDS,
    );
    const { container, getByTestId } = render(<ChatView />);
    const layout = layoutPanes(container);
    fireEvent.change(getByTestId("draft-a"), { target: { value: DRAFT } });
    scrollable(getByTestId("scroll-a")).scrollTop = SCROLLED_TOP;
    resetScrollOnDetach();

    dragTabTo(layout.tab(RIGHT, "a"), tabX(0, 0, TAB_PART.BEFORE), BAR_Y);

    expect(useChatStore.getState().chatGroups.map((g) => g.id)).toEqual([LEFT]);
    expect(paneOfView(container, "a")).toBe(LEFT);
    expect(views.mounts.a).toBe(1);
    expect(views.unmounts.a).toBeUndefined();
    expect(getByTestId("draft-a")).toHaveValue(DRAFT);
    expect(getByTestId("scroll-a").scrollTop).toBe(SCROLLED_TOP);
    expect(view(container, "a").dataset.owner).toBe(LEFT);
  });

  it("挪过去的视图里按下：聚焦它现在所在的栏", () => {
    const { container } = render(<ChatView />);
    const layout = layoutPanes(container);
    dragTabTo(layout.tab(LEFT, "a"), tabX(1, 0, TAB_PART.BEFORE), BAR_Y);
    act(() => useChatStore.getState().focusChatGroup(LEFT));
    expect(useChatStore.getState().focusedChatGroupId).toBe(LEFT);
    fireEvent.pointerDown(view(container, "a"));
    expect(useChatStore.getState().focusedChatGroupId).toBe(RIGHT);
  });

  it("别的栏的视图没有被波及：c、b 各只挂载一次", () => {
    const { container } = render(<ChatView />);
    const layout = layoutPanes(container);
    dragTabTo(layout.tab(LEFT, "a"), tabX(1, 2, TAB_PART.BEFORE), BAR_Y);
    expect(views.mounts.c).toBe(1);
    expect(views.mounts.b).toBe(1);
    expect(views.unmounts.c).toBeUndefined();
    expect(paneOfView(container, "b")).toBe(LEFT);
  });
});
