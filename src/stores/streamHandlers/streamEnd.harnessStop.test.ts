/**
 * Complex 续跑卡「暂停 / 中断」区分（五十六）：
 * - 流正常 done、计划仍可续跑 → 暂停（等用户回复）；
 * - error / done.reason=aborted → 中断；
 * - 加载对话时 sidecar 只给活动计划、没有结束原因 → 默认暂停，方案段落盘的中断信号保留。
 */
import { describe, expect, it, vi } from "vitest";
import {
  HARNESS_STOP_KIND,
  type ChatSegment,
  type HarnessResumeProjection,
  type StoredPlan,
} from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import { createSegment } from "../renderTurns";
import { findInterruptedHarnessPlan, getSegmentPlan } from "../planHelpers";
import { handleStreamEnd } from "./streamEnd";
import { patchHarnessProjection, projectionFromSnapshot } from "./streamHarness";
import type { StreamContext } from "./streamSegments";

vi.mock("./streamNotifications", () => ({
  notifyStreamCompleted: vi.fn(),
  notifyFocusReply: vi.fn(),
}));
vi.mock("../../features/enterprise-skills/enterpriseSkillSync", () => ({
  noteCatalogRevisionHint: vi.fn(),
}));

const TID = "thread-harness";
const TURN = "turn-assistant-1";
const PLAN_ID = "plan-1";
const REVISION = 4;

function runtime(patch: Partial<HarnessResumeProjection> = {}): HarnessResumeProjection {
  return {
    schemaVersion: 1,
    planId: PLAN_ID,
    revision: REVISION,
    lifecycle: "active",
    resumable: true,
    interrupted: false,
    currentTodoIndex: 0,
    ...patch,
  };
}

function planSegment(harnessResume: HarnessResumeProjection): ChatSegment {
  const plan: StoredPlan = {
    plan_id: PLAN_ID,
    title: "Demo",
    summary: "",
    todos: [{ id: "t1", content: "first", status: "in_progress" }],
    status: "executing",
    harnessResume,
  };
  return { ...createSegment(TID, "turn-plan", 1, "assistant", "plan", ""), metadata: { plan } };
}

function createCtx(initial: ChatSegment[]) {
  const state = {
    segmentsByThread: { [TID]: initial },
    statusTextByThread: {},
    streamingByThread: {},
    completedUnreadThreadIds: [],
    activeThreadId: TID,
    errorNoticeByThread: {},
  } as unknown as ChatState;
  const ctx = {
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

function endWith(evt: Record<string, unknown>): HarnessResumeProjection | undefined {
  const { state, ctx } = createCtx([
    planSegment(runtime()),
    createSegment(TID, TURN, 2, "assistant", "assistant_final", "命令失败了，你想怎么处理？"),
  ]);
  handleStreamEnd(evt, ctx);
  return findInterruptedHarnessPlan(state.segmentsByThread[TID])?.harnessResume;
}

describe("Complex 续跑卡：流收尾区分暂停与中断", () => {
  it("正常 done 且计划可续跑 → 暂停", () => {
    expect(endWith({ type: "done" })).toMatchObject({
      interrupted: true,
      stopKind: HARNESS_STOP_KIND.PAUSED,
    });
  });

  it("error 帧 → 中断", () => {
    expect(
      endWith({ type: "error", code: "UPSTREAM_DISCONNECT", message: "boom", retryable: true }),
    ).toMatchObject({ interrupted: true, stopKind: HARNESS_STOP_KIND.INTERRUPTED });
  });

  it("done.reason=aborted（用户停止）→ 中断", () => {
    expect(endWith({ type: "done", reason: "aborted" })).toMatchObject({
      interrupted: true,
      stopKind: HARNESS_STOP_KIND.INTERRUPTED,
    });
  });
});

describe("Complex 续跑卡：加载对话", () => {
  const snapshot = {
    schema_version: 1,
    plan_id: PLAN_ID,
    revision: REVISION + 1,
    lifecycle: "active",
    resumable: true,
    current_todo_index: 0,
  };

  function loaded(stored: HarnessResumeProjection): HarnessResumeProjection | undefined {
    const projection = projectionFromSnapshot(snapshot);
    if (!projection) throw new Error("projection missing");
    const [segment] = patchHarnessProjection([planSegment(stored)], projection);
    return getSegmentPlan(segment)?.harnessResume;
  }

  it("拿不到中断信号时默认暂停", () => {
    expect(projectionFromSnapshot(snapshot)).toMatchObject({
      interrupted: true,
      stopKind: HARNESS_STOP_KIND.PAUSED,
    });
    expect(
      loaded(runtime({ interrupted: true, stopKind: HARNESS_STOP_KIND.PAUSED })),
    ).toMatchObject({ revision: REVISION + 1, stopKind: HARNESS_STOP_KIND.PAUSED });
    // 旧数据没有 stopKind：同样按暂停。
    expect(loaded(runtime({ interrupted: true }))?.stopKind).toBe(HARNESS_STOP_KIND.PAUSED);
  });

  it("方案段落盘的中断信号优先于默认暂停", () => {
    expect(
      loaded(runtime({ interrupted: true, stopKind: HARNESS_STOP_KIND.INTERRUPTED }))?.stopKind,
    ).toBe(HARNESS_STOP_KIND.INTERRUPTED);
    // 发送时清掉、流收尾没来得及置回：那一轮半路退出，算中断。
    expect(loaded(runtime({ interrupted: false }))?.stopKind).toBe(HARNESS_STOP_KIND.INTERRUPTED);
  });
});
