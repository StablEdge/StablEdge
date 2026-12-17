import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PeerMessageView } from "../../generated/commands";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key}|${Object.values(options).join("|")}` : key,
  }),
}));
vi.mock("../../components/Chat/ChatMarkdown", () => ({
  ChatMarkdown: ({ content }: { content: string }) => <div>{content}</div>,
}));

import { useChatStore } from "../../stores/chatStore";
import { PeerMessageBubble } from "./PeerMessageBubble";
import { openPeerThread, peerPreview, readPeerMessages } from "./peerMessages";
import { PEER_RESERVED_SENDER_ISSUE_INTAKE } from "./constants";

const thread = (id: string, title: string) => ({
  id,
  title,
  createdAt: 1,
  updatedAt: 1,
  cacheEpoch: 1,
});

const message = (over: Partial<PeerMessageView> = {}): PeerMessageView => ({
  id: "pm_1",
  chain_id: "c1",
  from_thread_id: "thread-a",
  from_title: "旧标题",
  from_workspace_uuid: null,
  to_thread_id: "thread-b",
  in_reply_to: null,
  hop: 1,
  body: "请帮我看一下",
  created_at_ms: 1,
  ...over,
});

describe("PeerMessageBubble", () => {
  const switchThread = vi.fn();
  const refreshThreadList = vi.fn(async () => undefined);

  beforeEach(() => {
    switchThread.mockReset();
    refreshThreadList.mockReset();
    useChatStore.setState({
      threads: [thread("thread-a", "实时标题")],
      switchThread,
      refreshThreadList,
    });
  });

  it("shows the badge, the live source title and the body", () => {
    render(<PeerMessageBubble messages={[message()]} />);
    expect(screen.getByTestId("peer-badge").textContent).toContain("peer.badge");
    expect(screen.getByTestId("peer-thread-link").textContent).toBe("实时标题");
    expect(screen.getByText("请帮我看一下")).toBeTruthy();
    expect(screen.queryByTestId("peer-reply-mark")).toBeNull();
  });

  it("follows title changes of the source thread", () => {
    render(<PeerMessageBubble messages={[message()]} />);
    act(() => useChatStore.setState({ threads: [thread("thread-a", "改名后")] }));
    expect(screen.getByTestId("peer-thread-link").textContent).toBe("改名后");
  });

  it("falls back to the snapshot title marked deleted when the source is gone", () => {
    useChatStore.setState({ threads: [] });
    render(<PeerMessageBubble messages={[message()]} />);
    expect(screen.queryByTestId("peer-thread-link")).toBeNull();
    expect(screen.getByText("peer.deletedName|旧标题")).toBeTruthy();
  });

  it("shows the host's intake notice sender by name and never opens it as a thread", async () => {
    render(
      <PeerMessageBubble
        messages={[
          message({ from_thread_id: PEER_RESERVED_SENDER_ISSUE_INTAKE, from_title: "快照" }),
        ]}
      />,
    );
    expect(screen.queryByTestId("peer-thread-link")).toBeNull();
    const sender = screen.getByTestId("peer-reserved-sender");
    expect(sender.textContent).toBe("peer.sender.issueIntake");
    expect(sender.textContent).not.toContain(PEER_RESERVED_SENDER_ISSUE_INTAKE);
    fireEvent.click(sender);
    await openPeerThread(PEER_RESERVED_SENDER_ISSUE_INTAKE);
    expect(switchThread).not.toHaveBeenCalled();
    expect(refreshThreadList).not.toHaveBeenCalled();
  });

  it("marks replies", () => {
    render(<PeerMessageBubble messages={[message({ in_reply_to: "pm_0" })]} />);
    expect(screen.getByTestId("peer-reply-mark").textContent).toContain("peer.reply");
  });

  it("tags a steered single delivery next to the reply mark", () => {
    const { rerender } = render(<PeerMessageBubble messages={[message()]} />);
    expect(screen.queryByTestId("peer-steer-tag")).toBeNull();
    rerender(<PeerMessageBubble steered messages={[message({ in_reply_to: "pm_0" })]} />);
    expect(screen.getByTestId("peer-steer-tag").textContent).toBe("peer.steerTag");
    expect(screen.getByTestId("peer-reply-mark")).toBeTruthy();
  });

  it("tags a steered multi-message delivery once, on the accordion row", () => {
    render(
      <PeerMessageBubble
        steered
        messages={[message({ in_reply_to: "pm_0" }), message({ id: "pm_2", body: "第二封" })]}
      />,
    );
    expect(screen.getAllByTestId("peer-steer-tag")).toHaveLength(1);
    fireEvent.click(screen.getByTestId("notice-row-toggle"));
    expect(screen.getAllByTestId("peer-steer-tag")).toHaveLength(1);
    expect(screen.getByTestId("peer-reply-mark")).toBeTruthy();
  });

  it("switches to the source thread on click", async () => {
    render(<PeerMessageBubble messages={[message()]} />);
    fireEvent.click(screen.getByTestId("peer-thread-link"));
    await vi.waitFor(() => expect(switchThread).toHaveBeenCalledWith("thread-a", "peer-link"));
    expect(refreshThreadList).not.toHaveBeenCalled();
  });

  it("folds a multi-message delivery into one accordion row, one entry each when open", () => {
    useChatStore.setState({
      threads: [thread("thread-a", "维护者"), thread("thread-c", "规划")],
    });
    render(
      <PeerMessageBubble
        messages={[
          message({ body: "第一封" }),
          message({ id: "pm_2", from_thread_id: "thread-c", body: "第二封" }),
          message({ id: "pm_3", body: "## 最后一封\n\n细节" }),
        ]}
      />,
    );
    const accordion = screen.getByTestId("peer-accordion");
    expect(screen.getByTestId("peer-accordion-count").textContent).toBe("peer.accordion.label|3");
    // 来源去重、按首次出现的顺序；摘要是最后一封的首行。
    const links = screen.getAllByTestId("peer-thread-link").map((link) => link.textContent);
    expect(links).toEqual(["维护者", "规划"]);
    expect(screen.getByTestId("notice-row-preview").textContent).toBe("最后一封");
    expect(screen.queryAllByTestId("peer-message-entry")).toHaveLength(0);
    const toggle = screen.getByTestId("notice-row-toggle");
    expect(toggle.textContent).toContain("peer.accordion.expand|3");
    fireEvent.click(toggle);
    expect(screen.getAllByTestId("peer-message-entry")).toHaveLength(3);
    expect(accordion.contains(screen.getAllByTestId("peer-message-entry")[0])).toBe(true);
    // 展开后各封仍是收起的一行，可以单独展开全文。
    expect(screen.queryByText("细节", { exact: false })).toBeNull();
    fireEvent.click(screen.getAllByTestId("notice-row-toggle")[3]);
    expect(screen.getByText(/细节/)).toBeTruthy();
    fireEvent.click(toggle);
    expect(screen.queryAllByTestId("peer-message-entry")).toHaveLength(0);
  });

  it("keeps a single message as a plain row without the accordion", () => {
    render(<PeerMessageBubble messages={[message()]} />);
    expect(screen.queryByTestId("peer-accordion")).toBeNull();
    expect(screen.getAllByTestId("peer-message-entry")).toHaveLength(1);
  });

  it("opens the accordion and its rows when in-conversation find hits the strip", async () => {
    render(
      <PeerMessageBubble
        segmentId="seg-2"
        messages={[message(), message({ id: "pm_2", body: "首行\n\n命中细节" })]}
      />,
    );
    act(() => {
      screen
        .getByTestId("peer-message-bubble")
        .setAttribute("data-conversation-find-active", "true");
    });
    await waitFor(() => expect(screen.getByText(/命中细节/)).toBeTruthy());
    expect(screen.getAllByTestId("peer-message-entry")).toHaveLength(2);
  });

  it("collapses by default with a first-line preview and expands to the full body", () => {
    render(<PeerMessageBubble messages={[message({ body: "## 交接\n\n第二段细节" })]} />);
    const toggle = screen.getByTestId("notice-row-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("notice-row-preview").textContent).toBe("交接");
    expect(screen.queryByText(/第二段细节/)).toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/第二段细节/)).toBeTruthy();
    expect(screen.queryByTestId("notice-row-preview")).toBeNull();
  });

  it("clicking the source link opens the thread without toggling the row", async () => {
    render(<PeerMessageBubble messages={[message()]} />);
    fireEvent.click(screen.getByTestId("peer-thread-link"));
    await vi.waitFor(() => expect(switchThread).toHaveBeenCalledWith("thread-a", "peer-link"));
    expect(screen.getByTestId("notice-row-toggle")).toHaveAttribute("aria-expanded", "false");
  });

  it("uses the peer tone everywhere, never the info blue", () => {
    render(<PeerMessageBubble messages={[message({ body: "a\n\nb" })]} />);
    const bubble = screen.getByTestId("peer-message-bubble");
    expect(bubble.innerHTML).not.toMatch(/text-info|border-info/);
    expect(screen.getByTestId("peer-thread-link").className).toContain("text-chat-peer");
    const toggle = screen.getByTestId("notice-row-toggle");
    expect(toggle.className).toContain("text-chat-peer");
    fireEvent.click(toggle);
    expect(bubble.innerHTML).toContain("border-chat-peer-border");
    expect(bubble.innerHTML).not.toMatch(/text-info|border-info/);
  });

  it("expands when clicking the row outside the toggle", () => {
    render(<PeerMessageBubble messages={[message({ body: "首行\n\n第二段" })]} />);
    fireEvent.click(screen.getByTestId("peer-badge"));
    expect(screen.getByTestId("notice-row-toggle")).toHaveAttribute("aria-expanded", "true");
  });

  it("expands automatically when in-conversation find hits the strip", async () => {
    render(
      <PeerMessageBubble segmentId="seg-1" messages={[message({ body: "首行\n\n命中细节" })]} />,
    );
    expect(screen.queryByText(/命中细节/)).toBeNull();
    act(() => {
      screen
        .getByTestId("peer-message-bubble")
        .setAttribute("data-conversation-find-active", "true");
    });
    await waitFor(() => expect(screen.getByText(/命中细节/)).toBeTruthy());
    // 用户之后仍可自己收起，不会被再次强行展开。
    fireEvent.click(screen.getByTestId("notice-row-toggle"));
    expect(screen.queryByText(/命中细节/)).toBeNull();
  });
});

describe("peerPreview", () => {
  it("takes the first non-empty line without markdown markers", () => {
    expect(peerPreview("\n\n- 第一项\n- 第二项")).toBe("第一项");
    expect(peerPreview("> 引用")).toBe("引用");
    expect(peerPreview("")).toBe("");
  });
});

describe("readPeerMessages", () => {
  it("keeps well-formed entries only", () => {
    expect(readPeerMessages({ peerMessages: [message(), { id: 1 }] })).toHaveLength(1);
    expect(readPeerMessages({ systemOrigin: "peer_message" })).toEqual([]);
    expect(readPeerMessages(null)).toEqual([]);
  });
});
