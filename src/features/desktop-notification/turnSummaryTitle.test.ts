/**
 * 一轮结束通知的标题：「已回复 / 等你确认 / 任务完成」。
 *
 * 锁的是：只有本轮写过待办清单且结束时全部完成才说「任务完成」；有待确认时一律「等你确认」；
 * 专注模式的标题不受影响。
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const notification = vi.hoisted(() => ({ sendBackgroundNotification: vi.fn() }));

vi.mock("../../platform/notification", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/notification")>()),
  sendBackgroundNotification: notification.sendBackgroundNotification,
}));

import type { ChatSegment, TodoItem } from "../../entities/chat/types";
import { steerRunTurnId } from "../../entities/chat/userSteer";
import { initI18n } from "../../i18n";
import {
  holdPendingConfirmation,
  publishTurnSummary,
  resetTurnSummaryNotifications,
} from "./turnSummaryNotifications";
import {
  lastTurnTitleKey,
  TURN_TITLE_KEY,
  turnSummaryTitleKey,
  turnTodosAllCompleted,
} from "./turnSummaryTitle";

const TID = "thread-1";
const TURN = "turn-assistant-2";
const PREVIOUS_TURN = "turn-assistant-1";

function segment(turnId: string, seqNo: number, extra: Partial<ChatSegment>): ChatSegment {
  return {
    id: `seg-${turnId}-${seqNo}`,
    threadId: TID,
    turnId,
    seqNo,
    createdAt: 0,
    role: "assistant",
    segType: "assistant_final",
    content: "",
    ...extra,
  };
}

function reply(turnId: string, seqNo: number): ChatSegment {
  return segment(turnId, seqNo, { content: "写完了" });
}

function todoList(turnId: string, seqNo: number, todos: unknown): ChatSegment {
  return segment(turnId, seqNo, { segType: "todo_list", metadata: { todos } });
}

function todo(id: string, status: TodoItem["status"]): TodoItem {
  return { id, content: `步骤 ${id}`, activeForm: `正在处理步骤 ${id}`, status };
}

const ALL_DONE = [todo("1", "completed"), todo("2", "completed")];
const HALF_DONE = [todo("1", "completed"), todo("2", "in_progress"), todo("3", "pending")];

describe("turnTodosAllCompleted", () => {
  it("本轮没写清单：不算完成", () => {
    expect(turnTodosAllCompleted([reply(TURN, 1)], TURN)).toBe(false);
    expect(turnTodosAllCompleted([], TURN)).toBe(false);
  });

  it("本轮清单每一项都是 completed：算完成", () => {
    expect(turnTodosAllCompleted([todoList(TURN, 1, ALL_DONE), reply(TURN, 2)], TURN)).toBe(true);
  });

  it("本轮清单还有进行中或未开始的项：不算完成", () => {
    expect(turnTodosAllCompleted([todoList(TURN, 1, HALF_DONE)], TURN)).toBe(false);
    const onePending = [todo("1", "completed"), todo("2", "pending")];
    expect(turnTodosAllCompleted([todoList(TURN, 1, onePending)], TURN)).toBe(false);
  });

  it("清单被清空：不算完成", () => {
    expect(turnTodosAllCompleted([todoList(TURN, 1, [])], TURN)).toBe(false);
  });

  it("只有之前轮次留下的清单，本轮没写：不算完成", () => {
    const segments = [
      todoList(PREVIOUS_TURN, 1, ALL_DONE),
      reply(PREVIOUS_TURN, 2),
      reply(TURN, 3),
    ];
    expect(turnTodosAllCompleted(segments, TURN)).toBe(false);
  });

  it("插话后的续答回合也属于本轮，按最后写的那份清单算", () => {
    const run = steerRunTurnId(TURN, 1);
    const doneLater = [todoList(TURN, 1, HALF_DONE), todoList(run, 4, ALL_DONE)];
    const undoneLater = [todoList(TURN, 1, ALL_DONE), todoList(run, 4, HALF_DONE)];
    expect(turnTodosAllCompleted(doneLater, TURN)).toBe(true);
    expect(turnTodosAllCompleted(undoneLater, TURN)).toBe(false);
  });

  it("清单数据不成形：不算完成", () => {
    expect(turnTodosAllCompleted([todoList(TURN, 1, "completed")], TURN)).toBe(false);
    expect(turnTodosAllCompleted([todoList(TURN, 1, [null])], TURN)).toBe(false);
    expect(turnTodosAllCompleted([todoList(TURN, 1, [{ id: "1" }])], TURN)).toBe(false);
    const noMetadata = segment(TURN, 1, { segType: "todo_list" });
    expect(turnTodosAllCompleted([noMetadata], TURN)).toBe(false);
  });
});

describe("turnSummaryTitleKey", () => {
  it("待确认优先，其次看清单是否全部完成", () => {
    expect(turnSummaryTitleKey(false, false)).toBe(TURN_TITLE_KEY.replied);
    expect(turnSummaryTitleKey(false, true)).toBe(TURN_TITLE_KEY.completed);
    expect(turnSummaryTitleKey(true, false)).toBe(TURN_TITLE_KEY.pending);
    expect(turnSummaryTitleKey(true, true)).toBe(TURN_TITLE_KEY.pending);
  });
});

describe("lastTurnTitleKey（没有流上下文，只凭对话的段）", () => {
  function plan(turnId: string, seqNo: number, status: string): ChatSegment {
    const stored = { plan_id: `plan-${seqNo}`, title: "方案", summary: "", todos: [], status };
    return segment(turnId, seqNo, { segType: "plan", metadata: { plan: stored } });
  }

  it("段还没加载、对话里没有助手回合：已回复", () => {
    expect(lastTurnTitleKey(undefined)).toBe(TURN_TITLE_KEY.replied);
    expect(lastTurnTitleKey([])).toBe(TURN_TITLE_KEY.replied);
    const userOnly = segment("turn-user-1", 1, { role: "user", segType: "user" });
    expect(lastTurnTitleKey([userOnly])).toBe(TURN_TITLE_KEY.replied);
  });

  it("只看最后一轮：最后一轮清单全部完成才是任务完成", () => {
    const lastDone = [reply(PREVIOUS_TURN, 1), todoList(TURN, 2, ALL_DONE), reply(TURN, 3)];
    expect(lastTurnTitleKey(lastDone)).toBe(TURN_TITLE_KEY.completed);

    const lastUnfinished = [todoList(PREVIOUS_TURN, 1, ALL_DONE), todoList(TURN, 2, HALF_DONE)];
    expect(lastTurnTitleKey(lastUnfinished)).toBe(TURN_TITLE_KEY.replied);

    const lastWithoutList = [todoList(PREVIOUS_TURN, 1, ALL_DONE), reply(TURN, 2)];
    expect(lastTurnTitleKey(lastWithoutList)).toBe(TURN_TITLE_KEY.replied);
  });

  it("插话后的续答回合算同一轮", () => {
    const run = steerRunTurnId(TURN, 1);
    const segments = [todoList(TURN, 1, ALL_DONE), reply(run, 2)];
    expect(lastTurnTitleKey(segments)).toBe(TURN_TITLE_KEY.completed);
  });

  it("最后一轮产出的方案还在等确认：等你确认，清单全部完成也一样", () => {
    const awaiting = [todoList(TURN, 1, ALL_DONE), plan(TURN, 2, "awaiting_confirmation")];
    expect(lastTurnTitleKey(awaiting)).toBe(TURN_TITLE_KEY.pending);
  });

  it("方案已交给 Agent 执行、或是之前轮次的方案：不算待确认", () => {
    const handedOff = [plan(TURN, 1, "handed_off"), reply(TURN, 2)];
    expect(lastTurnTitleKey(handedOff)).toBe(TURN_TITLE_KEY.replied);

    const earlier = [plan(PREVIOUS_TURN, 1, "awaiting_confirmation"), reply(TURN, 2)];
    expect(lastTurnTitleKey(earlier)).toBe(TURN_TITLE_KEY.replied);
  });
});

describe("合成通知的标题", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    resetTurnSummaryNotifications();
  });

  function sentTitle(): unknown {
    const calls = notification.sendBackgroundNotification.mock.calls;
    return calls[calls.length - 1][0];
  }

  function holdPlan(): void {
    holdPendingConfirmation(TID, {
      tag: "plan:thread-1:turn-1",
      title: "方案待确认",
      body: "请确认",
      dedupeKey: `${TID}:plan:thread-1:turn-1`,
    });
  }

  it("没有清单：已回复", () => {
    publishTurnSummary(TID, "stream-1");
    expect(sentTitle()).toBe("已回复");
  });

  it("清单全部完成：任务完成", () => {
    publishTurnSummary(TID, "stream-1", { todosCompleted: true });
    expect(sentTitle()).toBe("任务完成");
  });

  it("清单还有没做完的项：已回复", () => {
    publishTurnSummary(TID, "stream-1", { todosCompleted: false });
    expect(sentTitle()).toBe("已回复");
  });

  it("有待确认事项：等你确认，清单全部完成也一样", () => {
    holdPlan();
    publishTurnSummary(TID, "stream-1");
    expect(sentTitle()).toBe("等你确认");

    holdPlan();
    publishTurnSummary(TID, "stream-2", { todosCompleted: true });
    expect(sentTitle()).toBe("等你确认");
    expect(notification.sendBackgroundNotification).toHaveBeenCalledTimes(2);
  });

  it("专注模式的标题不变", () => {
    const lead = { title: "专注", text: "已处理" };
    publishTurnSummary(TID, "stream-1", { lead, todosCompleted: true });
    expect(sentTitle()).toBe("专注");

    holdPlan();
    publishTurnSummary(TID, "stream-2", { lead });
    expect(sentTitle()).toBe("专注");
  });
});
