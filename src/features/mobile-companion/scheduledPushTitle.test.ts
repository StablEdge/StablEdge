/**
 * 定时轮结束时的手机推送标题：沿用定时收件箱的文案，普通的一轮不受影响。
 * 文案替身返回「key|名称」，这里只验选了哪条文案、名称取对了没有。
 */
import { describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import { steerRunTurnId } from "../../entities/chat/userSteer";
import { createSegment } from "../../stores/renderTurns";
import { SYSTEM_ORIGIN_SCHEDULED_TASK } from "../chat/system-turn/constants";
import { UNATTENDED_HARD_EXCEPTION_BLOCKED } from "../thread-schedule/constants";
import { scheduledDisplayContent } from "../thread-schedule/scheduledTurnText";
import { scheduledPushTitle } from "./scheduledPushTitle";

vi.mock("../../i18n/t", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../i18n/t")>()),
  tNs: (_ns: string, key: string, options?: Record<string, unknown>) =>
    options?.name === undefined ? key : `${key}|${String(options.name)}`,
}));

const TID = "t1";
const SCHEDULE_NAME = "每日巡检";
const TITLE_SUCCEEDED = "threadSchedule.notify.succeeded.title";
const TITLE_NEEDS_ATTENTION = "threadSchedule.notify.needs_attention.title";
const NAME_UNTITLED = "threadSchedule.notify.untitled";

function user(turnId: string, seqNo: number, content = "你好"): ChatSegment {
  return createSegment(TID, turnId, seqNo, "user", "user", content);
}

function scheduledUser(turnId: string, seqNo: number, content: string): ChatSegment {
  return createSegment(TID, turnId, seqNo, "user", "user", content, {
    metadata: { systemOrigin: SYSTEM_ORIGIN_SCHEDULED_TASK },
  });
}

function reply(turnId: string, seqNo: number): ChatSegment {
  return createSegment(TID, turnId, seqNo, "assistant", "assistant_final", "做完了");
}

function blockedReceipt(turnId: string, seqNo: number): ChatSegment {
  const content = `Error: [${UNATTENDED_HARD_EXCEPTION_BLOCKED}] kind=install 已拦下`;
  return createSegment(TID, turnId, seqNo, "tool", "tool_result", content);
}

describe("scheduledPushTitle", () => {
  it("段还没加载、没有助手回合、最后一轮是普通的一轮：返回 null", () => {
    expect(scheduledPushTitle(undefined)).toBeNull();
    expect(scheduledPushTitle([])).toBeNull();
    expect(scheduledPushTitle([user("u1", 1), reply("a1", 2)])).toBeNull();
  });

  it("定时轮正常结束：定时任务已完成，带定时项的名称", () => {
    const display = scheduledDisplayContent(SCHEDULE_NAME, "检查一遍服务状态", false);
    const segments = [scheduledUser("u1", 1, display), reply("a1", 2)];
    expect(scheduledPushTitle(segments)).toBe(`${TITLE_SUCCEEDED}|${SCHEDULE_NAME}`);
  });

  it("延迟执行的定时轮：名称里不带延迟标记", () => {
    const display = scheduledDisplayContent(SCHEDULE_NAME, "检查一遍服务状态", true);
    const segments = [scheduledUser("u1", 1, display), reply("a1", 2)];
    expect(scheduledPushTitle(segments)).toBe(`${TITLE_SUCCEEDED}|${SCHEDULE_NAME}`);
  });

  it("展示正文不是定时格式（旧数据）：名称用通用叫法", () => {
    const segments = [scheduledUser("u1", 1, "检查一遍服务状态"), reply("a1", 2)];
    expect(scheduledPushTitle(segments)).toBe(`${TITLE_SUCCEEDED}|${NAME_UNTITLED}`);
  });

  it("有步骤被拦下：定时任务需要你处理", () => {
    const display = scheduledDisplayContent(SCHEDULE_NAME, "装一下依赖", false);
    const segments = [scheduledUser("u1", 1, display), blockedReceipt("a1", 2), reply("a1", 3)];
    expect(scheduledPushTitle(segments)).toBe(`${TITLE_NEEDS_ATTENTION}|${SCHEDULE_NAME}`);
  });

  it("插话后的续答回合算同一轮定时轮", () => {
    const display = scheduledDisplayContent(SCHEDULE_NAME, "检查一遍服务状态", false);
    const segments = [
      scheduledUser("u1", 1, display),
      reply("a1", 2),
      reply(steerRunTurnId("a1", 1), 3),
    ];
    expect(scheduledPushTitle(segments)).toBe(`${TITLE_SUCCEEDED}|${SCHEDULE_NAME}`);
  });

  it("只看最后一轮：之前的定时轮不影响后面普通的一轮", () => {
    const display = scheduledDisplayContent(SCHEDULE_NAME, "检查一遍服务状态", false);
    const segments = [
      scheduledUser("u1", 1, display),
      reply("a1", 2),
      user("u2", 3),
      reply("a2", 4),
    ];
    expect(scheduledPushTitle(segments)).toBeNull();
  });
});
