/**
 * Q-286 合卡帧：`tool_permission_group` 更新人数 / 领头（接任时补通知），
 * `tool_permission_settled` 按结果收起还在等的卡、落库并撤通知；已有结局的卡和找不到的卡不动。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import type { StreamContext } from "./streamSegments";

const mocks = vi.hoisted(() => ({ retract: vi.fn(), notify: vi.fn() }));
vi.mock("../../features/desktop-notification/pendingCardNotifications", () => ({
  approvalNotificationTag: (id: string) => `approval:${id}`,
  retractPendingCardNotification: mocks.retract,
}));
vi.mock("./streamNotifications", () => ({ notifyPendingApproval: mocks.notify }));

import {
  approvalSettleHandler,
  handlePermissionGroup,
  handlePermissionSettled,
} from "./streamApprovalSettle";

const card = (approvalId: string, metadata: Record<string, unknown> = {}): ChatSegment =>
  ({
    id: `seg-${approvalId}`,
    threadId: "t1",
    turnId: "turn-1",
    seqNo: 1,
    createdAt: 1,
    role: "assistant",
    segType: "tool_permission",
    content: "",
    metadata: { approvalId, toolName: "memory", ...metadata },
  }) as ChatSegment;

function ctxWith(segments: ChatSegment[]) {
  let state = { segmentsByThread: { t1: segments } } as unknown as ChatState;
  const scheduleSave = vi.fn();
  const ctx = {
    threadId: "t1",
    assistantTurnId: "turn-1",
    get: () => state,
    set: (patch: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
    },
    scheduleSave,
  } as unknown as StreamContext;
  return { ctx, scheduleSave, meta: (i: number) => state.segmentsByThread.t1[i].metadata ?? {} };
}

describe("tool_permission_group", () => {
  beforeEach(() => vi.clearAllMocks());

  it("更新人数与领头并落库；接任领头时补一条桌面通知", () => {
    const follower = card("a1", { groupId: "mg-1", groupLeader: false });
    const { ctx, scheduleSave, meta } = ctxWith([follower]);
    handlePermissionGroup(
      { approval_id: "a1", group_id: "mg-1", group_size: 2, group_leader: true },
      ctx,
    );
    expect(meta(0)).toMatchObject({ groupId: "mg-1", groupSize: 2, groupLeader: true });
    expect(scheduleSave).toHaveBeenCalledTimes(1);
    expect(mocks.notify).toHaveBeenCalledWith("t1", "a1", "memory");
  });

  it("跟随成员只改人数不通知；不带 group_id、已落定或找不到的卡不动", () => {
    const { ctx, scheduleSave, meta } = ctxWith([card("a1"), card("a2", { status: "approved" })]);
    const grown = { approval_id: "a1", group_id: "mg-1", group_size: 3, group_leader: false };
    handlePermissionGroup(grown, ctx);
    expect(meta(0).groupSize).toBe(3);
    expect(mocks.notify).not.toHaveBeenCalled();
    scheduleSave.mockClear();
    handlePermissionGroup({ approval_id: "a1", group_size: 9 }, ctx);
    handlePermissionGroup({ approval_id: "a2", group_id: "mg-1", group_size: 2 }, ctx);
    handlePermissionGroup({ approval_id: "missing", group_id: "mg-1", group_size: 2 }, ctx);
    expect(meta(0).groupSize).toBe(3);
    expect(meta(1).groupSize).toBeUndefined();
    expect(scheduleSave).not.toHaveBeenCalled();
  });
});

describe("tool_permission_settled", () => {
  beforeEach(() => vi.clearAllMocks());

  it("approved / rejected / timeout 分别收起为已允许 / 已拒绝 / 已失效，并撤通知", () => {
    const { ctx, meta } = ctxWith([card("a1"), card("a2"), card("a3"), card("a4")]);
    handlePermissionSettled({ approval_id: "a1", outcome: "approved" }, ctx);
    handlePermissionSettled({ approval_id: "a2", outcome: "rejected" }, ctx);
    handlePermissionSettled({ approval_id: "a3", outcome: "timeout" }, ctx);
    handlePermissionSettled({ approval_id: "a4", outcome: "???" }, ctx);
    expect([0, 1, 2, 3].map((i) => meta(i).status)).toEqual([
      "approved",
      "denied",
      "expired",
      "expired",
    ]);
    expect(mocks.retract).toHaveBeenCalledWith("approval:a1", "t1");
    expect(mocks.retract).toHaveBeenCalledTimes(4);
  });

  it("用户已在这张卡上作答的不改", () => {
    const { ctx, meta, scheduleSave } = ctxWith([card("a1", { status: "denied" })]);
    handlePermissionSettled({ approval_id: "a1", outcome: "approved" }, ctx);
    expect(meta(0).status).toBe("denied");
    expect(scheduleSave).not.toHaveBeenCalled();
    expect(mocks.retract).not.toHaveBeenCalled();
  });
});

describe("approvalSettleHandler", () => {
  it("只认三种落定帧，原型链上的名字不算", () => {
    expect(approvalSettleHandler("tool_permission_group")).toBe(handlePermissionGroup);
    expect(approvalSettleHandler("tool_permission_settled")).toBe(handlePermissionSettled);
    expect(approvalSettleHandler("mcp_approval_released")).toBeTypeOf("function");
    expect(approvalSettleHandler("toString")).toBeUndefined();
    expect(approvalSettleHandler("tool_permission_request")).toBeUndefined();
  });
});
