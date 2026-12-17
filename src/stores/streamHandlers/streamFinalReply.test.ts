/**
 * 流式集成：一轮里工具调用前的进度话与最后的结论都写成 assistant_final（segType 序列不变，保护
 * 历史重建），但专注通知 / 远程转发与 `finalReplyTextOfTurn` 只取结论。有审批卡（同一个 run 里
 * 等待、只多一个 tool_permission 段）与没有审批卡结果相同。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  notifyFocusReply: vi.fn(),
  relayFocusReply: vi.fn(),
}));

vi.mock("../../platform/invoke", () => ({ invokeCmd: mocks.invokeCmd }));
vi.mock("../chatPersistence", () => ({ scheduleStreamingSave: vi.fn(), scheduleSave: vi.fn() }));
vi.mock("./streamNotifications", () => ({
  notifyStreamCompleted: vi.fn(),
  notifyPendingApproval: vi.fn(),
  notifyFocusReply: mocks.notifyFocusReply,
}));
vi.mock("../../features/focus/focusRemotePush", () => ({
  relayFocusReply: mocks.relayFocusReply,
  relayFocusApproval: vi.fn(),
}));
vi.mock("../../features/enterprise-skills/enterpriseSkillSync", () => ({
  noteCatalogRevisionHint: vi.fn(),
}));

import type { ChatSegment } from "../../entities/chat/types";
import { finalReplyTextOfTurn } from "../../entities/chat/finalReply";
import { useFocusStore } from "../../features/focus/focusStore";
import { createHitlActions } from "../chatActions/hitlActions";
import type { ChatState } from "../chatState";
import { createSegment } from "../renderTurns";
import { createStreamLocalState, handleStreamEvent, type StreamContext } from "./index";
import { flushStreamText } from "./streamTextBuffer";

const TID = "thread-final-reply";
const USER_TURN = "turn-user-1";
const TURN = "turn-assistant-1";
const PROGRESS = "Now toggle to English.";
const CONCLUSION = "完成";

function createHarness() {
  const state = {
    segmentsByThread: {
      [TID]: [
        createSegment(TID, USER_TURN, 1, "user", "user", "把界面切成英文"),
        createSegment(TID, TURN, 2, "assistant", "assistant_final", ""),
      ],
    },
    renderPagesByThread: {},
    statusTextByThread: {},
    streamingByThread: { [TID]: true },
    completedUnreadThreadIds: [],
    activeThreadId: TID,
    errorNoticeByThread: {},
    ensureThreadHydrated: vi.fn(async () => undefined),
  } as unknown as ChatState;
  const set = (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
    Object.assign(state, typeof partial === "function" ? partial(state) : partial);
  };
  const scheduleSave = vi.fn<(threadId: string, segments: ChatSegment[]) => void>();
  const ctx = {
    threadId: TID,
    assistantTurnId: TURN,
    set,
    get: () => state,
    scheduleSave,
  } as unknown as StreamContext;
  const local = createStreamLocalState();
  const send = (evt: Record<string, unknown>) => handleStreamEvent(evt, ctx, local);
  return { state, set, scheduleSave, send };
}

async function runTurn(withApproval: boolean) {
  const h = createHarness();
  h.send({ type: "token", content: PROGRESS, model_iteration_id: "it1" });
  if (withApproval) {
    h.send({
      type: "tool_permission_request",
      approval_id: "ap-1",
      tool_name: "terminal",
      tool_input: { command: "toggle-language en" },
      model_iteration_id: "it1",
    });
    await createHitlActions(h.set, () => h.state).submitToolApproval(
      "ap-1",
      true,
      "terminal",
      "once",
      TID,
    );
  }
  const call = { tool: "terminal", call_id: "c1", model_iteration_id: "it1" };
  h.send({ type: "tool_start", input: '{"command":"toggle-language en"}', ...call });
  h.send({ type: "tool_result", output: "ok", ...call });
  h.send({ type: "token", content: CONCLUSION, model_iteration_id: "it2" });
  h.send({ type: "done" });
  return h;
}

describe("流式：本轮结论只含最后一次迭代的正文", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    flushStreamText(TID);
    mocks.invokeCmd.mockResolvedValue({ success: true });
    useFocusStore.setState({
      sessionByThread: { [TID]: { startedAt: Date.now(), watches: [], changes: [] } },
    });
  });

  it.each([
    [false, ["assistant_final", "tool_call", "tool_result", "assistant_final"]],
    [true, ["assistant_final", "tool_permission", "tool_call", "tool_result", "assistant_final"]],
  ])("有审批卡：%s", async (withApproval, segTypes) => {
    const h = await runTurn(withApproval);

    const saved = h.scheduleSave.mock.calls.at(-1)?.[1] ?? [];
    const turn = saved.filter((s) => s.turnId === TURN);
    // segType 序列不变：进度话和结论都还是 assistant_final（历史重建依赖它）。
    expect(turn.map((s) => s.segType)).toEqual(segTypes);
    expect(turn.filter((s) => s.segType === "assistant_final").map((s) => s.content)).toEqual([
      PROGRESS,
      CONCLUSION,
    ]);
    if (withApproval) {
      const card = turn.find((s) => s.segType === "tool_permission");
      expect(card?.metadata?.status).toBe("approved");
    }

    expect(finalReplyTextOfTurn(saved, TURN)).toBe(CONCLUSION);
    expect(mocks.notifyFocusReply).toHaveBeenCalledOnce();
    expect(mocks.notifyFocusReply.mock.calls[0][1]).toBe(CONCLUSION);
    expect(mocks.relayFocusReply).toHaveBeenCalledWith(TID, CONCLUSION);
  });
});
