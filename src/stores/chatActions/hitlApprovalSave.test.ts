/**
 * 确认卡的结局要落库：sidecar 回 success:false（已失效）时置 expired 并保存，重启后不再回到 pending；
 * 卡片前端判过期时 `expireApproval` 只把 pending 改成 expired 并保存，重复调用无害。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invokeCmd: vi.fn(), scheduleSave: vi.fn(), retract: vi.fn() }));

vi.mock("../../platform/invoke", () => ({ invokeCmd: mocks.invokeCmd }));
vi.mock("../../platform/log", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../chatPersistence", () => ({ scheduleSave: mocks.scheduleSave }));
vi.mock("../../features/desktop-notification/pendingCardNotifications", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../features/desktop-notification/pendingCardNotifications")
  >()),
  retractPendingCardNotification: mocks.retract,
}));

import type { ChatState } from "../chatState";
import { createSegment } from "../renderTurns";
import { createHitlActions } from "./hitlActions";

const TID = "thread-card";

function chatState(status?: string): ChatState {
  return {
    activeThreadId: "thread-viewing",
    segmentsByThread: {
      [TID]: [
        createSegment(TID, "turn-a", 1, "assistant", "tool_permission", "", {
          metadata: { approvalId: "ap-1", toolName: "terminal", ...(status ? { status } : {}) },
        }),
      ],
    },
    renderPagesByThread: {},
    ensureThreadHydrated: vi.fn(async () => undefined),
  } as Partial<ChatState> as ChatState;
}

function actionsOn(state: ChatState) {
  const set = (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) =>
    Object.assign(state, typeof partial === "function" ? partial(state) : partial);
  return createHitlActions(set, () => state);
}

function statusOf(state: ChatState): unknown {
  return state.segmentsByThread[TID][0].metadata?.status;
}

describe("确认卡结局落库", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sidecar 回 success:false：置 expired 并保存", async () => {
    mocks.invokeCmd.mockResolvedValue({ success: false });
    const state = chatState("pending");
    await actionsOn(state).submitToolApproval("ap-1", true, "terminal", "once", TID);
    expect(statusOf(state)).toBe("expired");
    expect(mocks.scheduleSave).toHaveBeenCalledWith(TID, state.segmentsByThread[TID]);
  });

  it("允许 / 拒绝同样保存", async () => {
    mocks.invokeCmd.mockResolvedValue({ success: true });
    const state = chatState("pending");
    await actionsOn(state).submitToolApproval("ap-1", false, "terminal", "once", TID);
    expect(statusOf(state)).toBe("denied");
    expect(mocks.scheduleSave).toHaveBeenCalledTimes(1);
  });

  it("Q-286：回 APPROVAL_NOT_PENDING 时把原因存进段里；认不出的原因不存", async () => {
    mocks.invokeCmd.mockResolvedValue({
      success: false,
      code: "APPROVAL_NOT_PENDING",
      reason: "stream_ended",
    });
    const state = chatState("pending");
    await actionsOn(state).submitToolApproval("ap-1", true, "terminal", "once", TID);
    expect(statusOf(state)).toBe("expired");
    expect(state.segmentsByThread[TID][0].metadata?.expiredReason).toBe("stream_ended");

    mocks.invokeCmd.mockResolvedValue({
      success: false,
      code: "APPROVAL_NOT_PENDING",
      reason: "x",
    });
    const other = chatState("pending");
    await actionsOn(other).submitToolApproval("ap-1", true, "terminal", "once", TID);
    expect(other.segmentsByThread[TID][0].metadata?.expiredReason).toBeUndefined();
  });

  it("Q-286：提交途中同组已在别处落定（卡已收起），sidecar 回不在等待时保留那个结局", async () => {
    mocks.invokeCmd.mockResolvedValue({ success: false, code: "APPROVAL_NOT_PENDING" });
    const state = chatState("approved");
    await actionsOn(state).submitToolApproval("ap-1", false, "terminal", "once", TID);
    expect(statusOf(state)).toBe("approved");
  });

  it("expireApproval：pending（含缺 status）改成 expired、保存并撤通知，按 approvalId 找对话", async () => {
    for (const status of ["pending", undefined]) {
      vi.clearAllMocks();
      const state = chatState(status);
      await actionsOn(state).expireApproval("ap-1");
      expect(statusOf(state)).toBe("expired");
      expect(mocks.scheduleSave).toHaveBeenCalledWith(TID, state.segmentsByThread[TID]);
      expect(mocks.retract).toHaveBeenCalledTimes(1);
    }
  });

  it("expireApproval 幂等：已有结局的不动、不保存；找不到卡也不动", async () => {
    for (const status of ["approved", "denied", "expired"]) {
      const state = chatState(status);
      await actionsOn(state).expireApproval("ap-1", TID);
      expect(statusOf(state)).toBe(status);
    }
    const state = chatState("pending");
    await actionsOn(state).expireApproval("ap-unknown");
    expect(statusOf(state)).toBe("pending");
    expect(mocks.scheduleSave).not.toHaveBeenCalled();
  });
});
