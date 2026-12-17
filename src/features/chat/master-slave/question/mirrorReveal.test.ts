import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../../../entities/chat/types";

const openPeerThread = vi.fn((_threadId: string) => Promise.resolve());
vi.mock("../../../peer-inbox/peerMessages", () => ({
  openPeerThread: (threadId: string) => openPeerThread(threadId),
}));

const { useChatStore } = await import("../../../../stores/chatStore");
const { useConversationFindStore } =
  await import("../../../conversation-find/conversationFindStore");
const { callIdOfApproval, findMirrorSegment, revealMirror } = await import("./mirrorReveal");
const { makeMirror } = await import("./questionTestFixtures");

function seg(patch: Partial<ChatSegment>): ChatSegment {
  return {
    id: "s",
    threadId: "m",
    turnId: "turn-assistant-1",
    seqNo: 0,
    createdAt: 1,
    role: "assistant",
    segType: "thinking",
    content: "",
    ...patch,
  };
}

const APPROVAL = "m:shell_execute:call-1";
const permission = (status?: string) =>
  seg({
    id: "perm",
    segType: "tool_permission",
    metadata: { approvalId: APPROVAL, ...(status ? { status } : {}) },
  });
const toolCall = seg({ id: "call", segType: "tool_call", toolCallId: "call-1" });
const turnText = seg({ id: "turn-text" });
const ask = seg({ id: "ask", segType: "ask_question", metadata: { questionId: "ask-1" } });

const requestReveal = vi.fn((_threadId: string, _segmentId: string) => undefined);
const loadMessagesAround = vi.fn((_threadId: string, _seqNo: number) => Promise.resolve());

function setSegments(segments: ChatSegment[]) {
  useChatStore.setState({
    segmentsByThread: { m: segments },
    renderPagesByThread: {},
    loadMessagesAround,
  } as unknown as Parameters<typeof useChatStore.setState>[0]);
}

describe("mirrorReveal", () => {
  beforeEach(() => {
    openPeerThread.mockClear();
    requestReveal.mockClear();
    loadMessagesAround.mockClear();
    useConversationFindStore.setState({ requestReveal });
  });

  it("解析 approvalId 的 call_id", () => {
    expect(callIdOfApproval(APPROVAL)).toBe("call-1");
    expect(callIdOfApproval("broken")).toBeNull();
    expect(callIdOfApproval("a:b:")).toBeNull();
  });

  it("命中已加载的确认卡与提问卡", async () => {
    setSegments([turnText, permission(), toolCall, ask]);
    expect(await revealMirror(makeMirror())).toBe(true);
    expect(openPeerThread).toHaveBeenCalledWith("m");
    expect(requestReveal).toHaveBeenLastCalledWith("m", "perm");
    const credential = makeMirror({
      source_kind: "agent_card",
      card_kind: "credential",
      via_card_id: "ask-1",
    });
    expect(await revealMirror(credential)).toBe(true);
    expect(requestReveal).toHaveBeenLastCalledWith("m", "ask");
    expect(loadMessagesAround).not.toHaveBeenCalled();
  });

  it("批准后的确认卡回落到工具卡，再回落到这一轮", () => {
    const mirror = makeMirror();
    expect(findMirrorSegment([turnText, permission("approved"), toolCall], mirror)?.id).toBe(
      "call",
    );
    expect(findMirrorSegment([turnText, permission("approved")], mirror)?.id).toBe("turn-text");
    expect(findMirrorSegment([permission("rejected"), toolCall], mirror)?.id).toBe("perm");
  });

  it("不在已加载范围时按 source_seq_no 补页再找", async () => {
    setSegments([]);
    loadMessagesAround.mockImplementationOnce(() => {
      setSegments([permission()]);
      return Promise.resolve();
    });
    expect(await revealMirror(makeMirror({ source_seq_no: 42 }))).toBe(true);
    expect(loadMessagesAround).toHaveBeenCalledWith("m", 42);
    expect(requestReveal).toHaveBeenCalledWith("m", "perm");
  });

  it("都找不到时返回 false，不请求高亮", async () => {
    setSegments([]);
    expect(await revealMirror(makeMirror({ source_seq_no: null }))).toBe(false);
    expect(loadMessagesAround).not.toHaveBeenCalled();
    expect(requestReveal).not.toHaveBeenCalled();
  });
});
