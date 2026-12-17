// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useChatStore } from "../../stores/chatStore";
import type { ChatSegment } from "../../entities/chat";
import { captureExcerpt } from "./captureExcerpt";
import { locateExcerpt } from "./revealExcerpt";
import {
  askContentInSidePane,
  askInSidePane,
  resetSideAskForTests,
  useSideAskStore,
} from "./sideAsk";

const THREAD = "thread-src";

function segment(id: string, turnId: string, segType: ChatSegment["segType"]): ChatSegment {
  return {
    id,
    threadId: THREAD,
    turnId,
    seqNo: 0,
    createdAt: 0,
    role: segType === "user" ? "user" : "assistant",
    segType,
    content: "",
  } as ChatSegment;
}

function mountView(): HTMLElement {
  const view = document.createElement("div");
  view.setAttribute("data-thread-view-id", THREAD);
  view.innerHTML = [
    '<div data-turn-id="t1" data-anchor-role="user"><p>桌面端怎么分层？</p></div>',
    '<div data-turn-id="t1"><p id="a1">建议分三层：主进程只负责窗口。</p></div>',
    '<div data-turn-id="t2" data-anchor-role="user"><p id="u2">插件放哪层？</p></div>',
  ].join("");
  document.body.appendChild(view);
  return view;
}

function select(startNode: Node, start: number, endNode: Node, end: number): Selection {
  const range = document.createRange();
  range.setStart(startNode, start);
  range.setEnd(endNode, end);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  return selection;
}

describe("side ask", () => {
  beforeEach(() => {
    resetSideAskForTests();
    useChatStore.setState({
      threads: [{ id: THREAD, title: "架构讨论", createdAt: 0, updatedAt: 0 }],
      segmentsByThread: {
        [THREAD]: [
          segment("u1", "t1", "user"),
          segment("tool", "t1", "tool_result"),
          segment("a1", "t1", "assistant_final"),
          segment("u2", "t2", "user"),
        ],
      },
    });
  });
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("captures segments and surrounding context across turns", () => {
    const view = mountView();
    const answer = view.querySelector("#a1")!.firstChild!;
    const followUp = view.querySelector("#u2")!.firstChild!;
    const captured = captureExcerpt(select(answer, 6, followUp, 2));
    expect(captured?.ref).toMatchObject({
      title: "架构讨论",
      threadId: THREAD,
      segmentIds: ["a1", "u2"],
      turnCount: 2,
      before: "建议分三层：",
      after: "放哪层？",
    });
  });

  it("locates the captured passage again from its context", () => {
    const view = mountView();
    const answer = view.querySelector("#a1")!.firstChild!;
    const followUp = view.querySelector("#u2")!.firstChild!;
    const captured = captureExcerpt(select(answer, 6, followUp, 2))!;
    window.getSelection()!.removeAllRanges();
    const turns = Array.from(view.querySelectorAll("[data-turn-id]")).slice(1);
    expect(locateExcerpt(turns, captured.ref)?.toString()).toBe(captured.text);
    const stale = { ...captured.ref, before: "对不上的前文", after: "" };
    expect(locateExcerpt(turns, stale)?.toString()).toBe(
      "建议分三层：主进程只负责窗口。插件放哪层？",
    );
  });

  function fullPanes() {
    const focused: string[] = [];
    const created: (string | null)[] = [];
    let split = false;
    useChatStore.setState({
      chatGroups: [
        { id: "g1", tabIds: ["t1"], activeId: "t1" },
        { id: "g2", tabIds: [THREAD], activeId: THREAD },
        { id: "g3", tabIds: ["t3"], activeId: "t3" },
      ],
      focusedChatGroupId: "g1",
      activeThreadId: "t1",
      focusChatGroup: (id: string) => {
        focused.push(id);
        useChatStore.setState({ focusedChatGroupId: id });
      },
      createThread: (workspace: string | null) => {
        created.push(workspace);
        useChatStore.setState({ activeThreadId: "thread-new" });
        return "thread-new";
      },
      splitChatGroup: () => {
        split = true;
        return null;
      },
    } as never);
    return { focused, created, wasSplit: () => split };
  }

  it("opens a new tab in the pane next to the source when panes are full", () => {
    const panes = fullPanes();
    const view = mountView();
    const text = view.querySelector("#a1")!.firstChild!;
    const captured = captureExcerpt(select(text, 0, text, 4))!;
    expect(askInSidePane(captured, { threadId: THREAD })).toBe(true);
    expect(panes.focused).toEqual(["g3"]);
    expect(panes.created).toHaveLength(1);
    expect(panes.wasSplit()).toBe(false);
    expect(useSideAskStore.getState().pending["thread-new"]).toMatchObject({ kind: "excerpt" });
  });

  it("opens into the chosen pane when asked to", () => {
    const panes = fullPanes();
    expect(askContentInSidePane("quote", { threadId: "t1", mode: "into" })).toBe(true);
    expect(panes.focused).toEqual(["g1"]);
    expect(panes.created).toHaveLength(1);
  });

  it("splits beside the pane that holds the source conversation", () => {
    const focused: string[] = [];
    useChatStore.setState({
      chatGroups: [
        { id: "g1", tabIds: ["t1"], activeId: "t1" },
        { id: "g2", tabIds: [THREAD], activeId: THREAD },
      ],
      focusedChatGroupId: "g1",
      activeThreadId: "t1",
      focusChatGroup: (id: string) => focused.push(id),
      splitChatGroup: () => {
        useChatStore.setState({ activeThreadId: "thread-new" });
        return "g-new";
      },
    } as never);
    expect(askContentInSidePane("quote", { threadId: THREAD })).toBe(true);
    expect(focused).toEqual(["g2"]);
    expect(useSideAskStore.getState().threadIds["thread-new"]).toBe(true);
  });

  it("seeds plain text for non-conversation sources such as file previews", () => {
    useChatStore.setState({
      chatGroups: [{ id: "g1", tabIds: [], activeId: null }],
      splitChatGroup: () => {
        useChatStore.setState({ activeThreadId: "thread-new" });
        return true;
      },
    } as never);
    expect(askContentInSidePane("   ")).toBe(false);
    expect(askContentInSidePane([])).toBe(false);
    expect(askContentInSidePane("From a.md:\n> quote")).toBe(true);
    expect(useSideAskStore.getState()).toMatchObject({
      threadIds: { "thread-new": true },
      pending: { "thread-new": { kind: "content", content: "From a.md:\n> quote" } },
    });
  });
});
