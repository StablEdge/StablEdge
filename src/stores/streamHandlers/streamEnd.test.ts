/**
 * error 收尾回归。
 *
 * 锁的是错误只进入会话外瞬时 notice，不污染会被持久化并回传模型的 segments。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import { createSegment } from "../renderTurns";
import { handleStreamEnd } from "./streamEnd";
import type { StreamContext } from "./streamSegments";
import { useEnterpriseEntitlementStore } from "../enterpriseEntitlementStore";
import {
  flushTurnCompletion,
  resetTurnCompletionForTests,
  setTurnCompletionIdleWatcher,
} from "../../features/background-subagents/turnCompletionNotice";

const streamNotificationState = vi.hoisted(() => ({ notifyStreamCompleted: vi.fn() }));
const turnSummaryState = vi.hoisted(() => ({
  awaitTurnSummary: vi.fn(),
  flushTurnSummary: vi.fn(),
  hasHeldConfirmations: vi.fn((_threadId: string) => false),
  settleInterruptedTurn: vi.fn(),
}));
const enterpriseSkillSyncState = vi.hoisted(() => ({ noteCatalogRevisionHint: vi.fn() }));

vi.mock("./streamNotifications", () => streamNotificationState);
vi.mock("../../features/desktop-notification/turnSummaryNotifications", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../features/desktop-notification/turnSummaryNotifications")
  >()),
  ...turnSummaryState,
}));
vi.mock("../../flavor/teamSkills", async (importOriginal) => {
  const { TEAM_SKILLS } = await importOriginal<typeof import("../../flavor/teamSkills")>();
  return { TEAM_SKILLS: { ...TEAM_SKILLS, ...enterpriseSkillSyncState } };
});

const TID = "thread-1";
const TURN = "turn-assistant-1";

function createCtx(initial: ChatSegment[]) {
  const state = {
    segmentsByThread: { [TID]: initial },
    statusTextByThread: {},
    streamingByThread: {},
    completedUnreadThreadIds: [],
    activeThreadId: TID,
    errorNoticeByThread: {},
  } as unknown as ChatState;
  const ctx: StreamContext = {
    threadId: TID,
    assistantTurnId: TURN,
    set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      Object.assign(state, typeof partial === "function" ? partial(state) : partial);
    },
    get: () => state,
    scheduleSave: vi.fn(),
  } as unknown as StreamContext;
  return { state, ctx };
}

function segments(state: ChatState): ChatSegment[] {
  return state.segmentsByThread[TID];
}

describe("流式 error 收尾", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetTurnCompletionForTests();
  });

  it("完成交给合成通知；失败与中止都只结算中断（不报产物数）", () => {
    const { ctx } = createCtx([
      createSegment(TID, TURN, 1, "assistant", "assistant_final", "写完了"),
    ]);

    handleStreamEnd({ type: "done" }, ctx);
    // 正常结束走汇总：先登记「等后台空闲」，再由完成通知合成一条。
    expect(turnSummaryState.hasHeldConfirmations).toHaveBeenCalledWith(TID);
    expect(turnSummaryState.awaitTurnSummary).toHaveBeenCalledWith(TID);
    expect(streamNotificationState.notifyStreamCompleted).toHaveBeenCalledOnce();
    expect(streamNotificationState.notifyStreamCompleted.mock.calls[0][0]).toBe(TID);
    expect(turnSummaryState.settleInterruptedTurn).not.toHaveBeenCalled();

    handleStreamEnd({ type: "error", message: "boom" }, ctx);
    expect(turnSummaryState.settleInterruptedTurn).toHaveBeenCalledWith(TID);
    expect(turnSummaryState.settleInterruptedTurn).toHaveBeenCalledTimes(1);
    // 出错时先发出上一轮已开的晚到产物窗口，再结算中断。
    expect(turnSummaryState.flushTurnSummary).toHaveBeenCalledWith(TID);
    expect(turnSummaryState.flushTurnSummary.mock.invocationCallOrder[0]).toBeLessThan(
      turnSummaryState.settleInterruptedTurn.mock.invocationCallOrder[0],
    );

    handleStreamEnd({ type: "done", reason: "aborted" }, ctx);
    expect(turnSummaryState.settleInterruptedTurn).toHaveBeenCalledTimes(2);
    expect(turnSummaryState.settleInterruptedTurn).toHaveBeenLastCalledWith(TID);
    // 中止不发上一轮的窗口。
    expect(turnSummaryState.flushTurnSummary).toHaveBeenCalledOnce();
    // 失败 / 中止都不再发完成汇总。
    expect(streamNotificationState.notifyStreamCompleted).toHaveBeenCalledOnce();
  });

  it("有挂起的待确认时不等后台空闲，直接走汇总", () => {
    const watcher = vi.fn();
    setTurnCompletionIdleWatcher(watcher);
    turnSummaryState.hasHeldConfirmations.mockReturnValueOnce(true);
    const { ctx } = createCtx([
      createSegment(TID, TURN, 1, "assistant", "assistant_final", "方案如下"),
    ]);

    handleStreamEnd({ type: "done" }, ctx);

    expect(watcher).not.toHaveBeenCalled();
    expect(turnSummaryState.awaitTurnSummary).not.toHaveBeenCalled();
    expect(streamNotificationState.notifyStreamCompleted).toHaveBeenCalledOnce();
  });

  it("旧流终结帧不会清除同线程的新流", () => {
    const { state, ctx } = createCtx([
      createSegment(TID, TURN, 1, "assistant", "assistant_final", "旧流"),
    ]);
    state.streamingByThread = {
      [TID]: { streamId: "stream-new", turnId: "turn-new" },
    };
    ctx.streamId = "stream-old";

    handleStreamEnd({ type: "done" }, ctx);

    expect(state.streamingByThread[TID]).toEqual({
      streamId: "stream-new",
      turnId: "turn-new",
    });
  });

  it("正文已输出时保留正文并把错误放到会话外 notice", () => {
    const { state, ctx } = createCtx([
      createSegment(TID, TURN, 1, "assistant", "assistant_final", "我先看一下这个文件"),
    ]);

    handleStreamEnd(
      {
        type: "error",
        code: "UPSTREAM_DISCONNECT",
        message: "upstream request failed",
        retryable: true,
      },
      ctx,
    );

    const segs = segments(state);
    expect(segs).toHaveLength(1);
    expect(segs[0].content).toBe("我先看一下这个文件");
    expect(segs[0].metadata?.endedAt).toEqual(expect.any(Number));
    expect(state.errorNoticeByThread[TID]).toMatchObject({
      detail: { code: "UPSTREAM_DISCONNECT", retryable: true },
      decision: { textKey: "errors.codes.upstreamDisconnect", canRetry: true },
    });
  });

  it("占位段仍为空时移除占位且不写错误文本", () => {
    const { state, ctx } = createCtx([
      createSegment(TID, TURN, 1, "assistant", "assistant_final", ""),
    ]);

    handleStreamEnd({ type: "error", message: "upstream request failed" }, ctx);

    const segs = segments(state);
    expect(segs).toHaveLength(0);
    expect(state.errorNoticeByThread[TID].decision.textKey).toBe("errors.codes.unknown");
  });

  it("done 帧不写任何错误段", () => {
    const { state, ctx } = createCtx([
      createSegment(TID, TURN, 1, "assistant", "assistant_final", "写完了"),
    ]);

    handleStreamEnd({ type: "done" }, ctx);

    const segs = segments(state);
    expect(segs).toHaveLength(1);
    expect(segs[0].content).toBe("写完了");
    expect(state.errorNoticeByThread[TID]).toBeUndefined();
    expect(streamNotificationState.notifyStreamCompleted).toHaveBeenCalledOnce();
  });

  it("用户中止（done.reason=aborted）不弹完成通知，并作废此前挂起的通知", () => {
    const watcher = vi.fn();
    setTurnCompletionIdleWatcher(watcher);
    const { ctx } = createCtx([
      createSegment(TID, TURN, 1, "assistant", "assistant_final", "写到一半"),
    ]);

    handleStreamEnd({ type: "done" }, ctx);
    expect(watcher).toHaveBeenCalledWith(TID);
    expect(streamNotificationState.notifyStreamCompleted).not.toHaveBeenCalled();

    handleStreamEnd({ type: "done", reason: "aborted" }, ctx);
    flushTurnCompletion(TID);
    expect(streamNotificationState.notifyStreamCompleted).not.toHaveBeenCalled();
  });

  it("轮询器在场时完成通知推迟到后台空闲才发，只发最后一轮的", () => {
    setTurnCompletionIdleWatcher(vi.fn());
    const { ctx } = createCtx([
      createSegment(TID, TURN, 1, "assistant", "assistant_final", "派出子代理"),
    ]);
    ctx.streamId = undefined;

    handleStreamEnd({ type: "done" }, ctx);
    handleStreamEnd({ type: "done" }, { ...ctx, assistantTurnId: "turn-wake" });
    expect(streamNotificationState.notifyStreamCompleted).not.toHaveBeenCalled();

    flushTurnCompletion(TID);
    expect(streamNotificationState.notifyStreamCompleted).toHaveBeenCalledOnce();
    expect(streamNotificationState.notifyStreamCompleted.mock.calls[0][1]).toBe("turn-wake");
  });

  it("done.skill_catalog_revision 透传给企业目录同步提示；error 帧不透传", () => {
    const { ctx } = createCtx([
      createSegment(TID, TURN, 1, "assistant", "assistant_final", "写完了"),
    ]);

    handleStreamEnd({ type: "done", skill_catalog_revision: 12 }, ctx);
    expect(enterpriseSkillSyncState.noteCatalogRevisionHint).toHaveBeenCalledWith(12);

    handleStreamEnd({ type: "done" }, ctx);
    expect(enterpriseSkillSyncState.noteCatalogRevisionHint).toHaveBeenLastCalledWith(undefined);

    enterpriseSkillSyncState.noteCatalogRevisionHint.mockClear();
    handleStreamEnd({ type: "error", code: "X", message: "boom", skill_catalog_revision: 13 }, ctx);
    expect(enterpriseSkillSyncState.noteCatalogRevisionHint).not.toHaveBeenCalled();
  });

  it("统一字段 revisions 随 done / error 帧上报；error 帧不带旧字段", () => {
    const { ctx } = createCtx([
      createSegment(TID, TURN, 1, "assistant", "assistant_final", "写完了"),
    ]);
    const revisions = { skill_catalog: 14, notifications: 3 };

    handleStreamEnd({ type: "done", skill_catalog_revision: 12, revisions }, ctx);
    expect(enterpriseSkillSyncState.noteCatalogRevisionHint).toHaveBeenLastCalledWith(
      12,
      revisions,
    );

    handleStreamEnd(
      { type: "error", code: "X", message: "boom", skill_catalog_revision: 13, revisions },
      ctx,
    );
    expect(enterpriseSkillSyncState.noteCatalogRevisionHint).toHaveBeenLastCalledWith(
      undefined,
      revisions,
    );
  });

  it("USAGE_ACCOUNTING_UNAVAILABLE 按完成处理：保留正文、不写错误条、只标记结算待确认", () => {
    useEnterpriseEntitlementStore.getState().reset();
    const { state, ctx } = createCtx([
      createSegment(TID, TURN, 1, "assistant", "assistant_final", "已经生成的回答"),
    ]);

    handleStreamEnd(
      {
        type: "error",
        message: "usage accounting unavailable",
        code: "USAGE_ACCOUNTING_UNAVAILABLE",
        settlement_event_uuid: "e".repeat(32),
      },
      ctx,
    );

    const segs = segments(state);
    expect(segs[0].content).toBe("已经生成的回答");
    expect(segs).toHaveLength(1);
    // 计费未落账不是本轮失败：不出红色错误条，也不能阻塞下一轮发送。
    expect(state.errorNoticeByThread[TID]).toBeUndefined();
    const [completedTid, , anchorId] = streamNotificationState.notifyStreamCompleted.mock.calls[0];
    expect(completedTid).toBe(TID);
    // 只差落账也算完成：点击通知滚到本轮最后一段回复。
    expect(anchorId).toBe(segs[0].id);
    const entitlement = useEnterpriseEntitlementStore.getState();
    expect(entitlement.accountingPending).toBe(true);
    expect(entitlement.pendingSettlementEventUuid).toBe("e".repeat(32));
    expect(entitlement.canStartInference).toBe(true);
    useEnterpriseEntitlementStore.getState().reset();
  });

  it("does not write QUOTA_EXHAUSTED into chat text and blocks inference", () => {
    useEnterpriseEntitlementStore.getState().reset();
    const { state, ctx } = createCtx([
      createSegment(TID, TURN, 1, "assistant", "assistant_final", ""),
    ]);

    handleStreamEnd(
      {
        type: "error",
        message: "QUOTA_EXHAUSTED",
        code: "QUOTA_EXHAUSTED",
        quota: {
          yyyymm: 202608,
          budget: "25.00000000",
          used: "25.08007740",
          remaining: "-0.08007740",
          unlimited: false,
          source: "department",
        },
      },
      ctx,
    );

    const segs = segments(state);
    expect(segs).toHaveLength(0);
    expect(segs.some((segment) => segment.content.includes("额度不足"))).toBe(false);
    expect(useEnterpriseEntitlementStore.getState().canStartInference).toBe(false);
    expect(useEnterpriseEntitlementStore.getState().lastErrorCode).toBe("QUOTA_EXHAUSTED");
    expect(useEnterpriseEntitlementStore.getState().quota?.remaining).toBe("-0.08007740");
  });

  it("keeps generated assistant text when quota is exhausted mid-turn", () => {
    useEnterpriseEntitlementStore.getState().reset();
    const { state, ctx } = createCtx([
      createSegment(TID, TURN, 1, "assistant", "assistant_final", "已经生成的回答"),
    ]);

    handleStreamEnd(
      {
        type: "error",
        message: "QUOTA_EXHAUSTED",
        code: "QUOTA_EXHAUSTED",
      },
      ctx,
    );

    const segs = segments(state);
    expect(segs).toHaveLength(1);
    expect(segs[0].content).toBe("已经生成的回答");
    expect(useEnterpriseEntitlementStore.getState().canStartInference).toBe(false);
  });

  it("replaces monthly quota from done.quota and ignores this-turn charge", () => {
    useEnterpriseEntitlementStore.getState().reset();
    const { ctx } = createCtx([
      createSegment(TID, TURN, 1, "assistant", "assistant_final", "写完了"),
    ]);

    handleStreamEnd(
      {
        type: "done",
        charge: {
          model_key: "kimi-k3",
          model_name: "Kimi K3",
          amount: "0.08637480",
          total_tokens: 30,
        },
        quota: {
          yyyymm: 202608,
          budget: "200.00000000",
          used: "85.62000000",
          remaining: "114.38000000",
          unlimited: false,
          source: "department",
          by_model: [
            {
              model_key: "kimi-k3",
              model_name: "Kimi K3",
              amount: "80.20637480",
              total_tokens: 1180030,
            },
          ],
        },
      },
      ctx,
    );

    const quota = useEnterpriseEntitlementStore.getState().quota;
    expect(quota?.used).toBe("85.62000000");
    expect(quota?.byModel).toEqual([
      {
        modelKey: "kimi-k3",
        modelName: "Kimi K3",
        amount: "80.20637480",
        totalTokens: 1180030,
      },
    ]);
    expect(quota?.byModel[0]?.amount).not.toBe("0.08637480");
  });
});
