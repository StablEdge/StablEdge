import { describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../../../entities/chat/types";
import type { ChatState } from "../../../../stores/chatState";
import type { StreamContext } from "../../../../stores/streamHandlers/streamSegments";
import { handleMcpApprovalReleased, releaseApprovalCard } from "./mcpApprovalReleased";

const retract = vi.hoisted(() => vi.fn());
vi.mock("../../../desktop-notification/pendingCardNotifications", () => ({
  approvalNotificationTag: (id: string) => `approval:${id}`,
  retractPendingCardNotification: retract,
}));

const card = (approvalId: string, status?: string): ChatSegment =>
  ({
    id: `seg-${approvalId}`,
    threadId: "t1",
    turnId: "turn-1",
    seqNo: 1,
    createdAt: 1,
    role: "assistant",
    segType: "tool_permission",
    content: "",
    metadata: { approvalId, ...(status ? { status } : {}) },
  }) as ChatSegment;

function ctxWith(segments: ChatSegment[]) {
  let state = { segmentsByThread: { t1: segments } } as unknown as ChatState;
  const ctx = {
    threadId: "t1",
    assistantTurnId: "turn-1",
    get: () => state,
    set: (patch: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
    },
    scheduleSave: vi.fn(),
  } as unknown as StreamContext;
  return { ctx, segments: () => state.segmentsByThread.t1 ?? [] };
}

describe("mcp_approval_released：等待中的 MCP 卡被同服务器的放行自动放行", () => {
  it("只把这张还在等的卡标为已允许，并撤掉它的常驻通知", () => {
    retract.mockReset();
    const { ctx, segments } = ctxWith([card("a1", "approved"), card("a2"), card("a3")]);
    handleMcpApprovalReleased({ type: "mcp_approval_released", approval_id: "a2" }, ctx);
    expect(segments().map((s) => s.metadata?.status)).toEqual(["approved", "approved", undefined]);
    expect(retract).toHaveBeenCalledWith("approval:a2", "t1");
  });

  it("用户已经点过（拒绝 / 失效）的卡不改；找不到卡时什么也不做", () => {
    retract.mockReset();
    const { ctx, segments } = ctxWith([card("a1", "denied")]);
    handleMcpApprovalReleased({ approval_id: "a1" }, ctx);
    handleMcpApprovalReleased({ approval_id: "missing" }, ctx);
    handleMcpApprovalReleased({}, ctx);
    expect(segments()[0].metadata?.status).toBe("denied");
    expect(retract).not.toHaveBeenCalled();
    expect(releaseApprovalCard([card("x", "expired")], "x")).toBeNull();
  });
});
