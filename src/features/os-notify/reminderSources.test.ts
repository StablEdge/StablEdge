// @vitest-environment jsdom
/**
 * 新增提醒各来源的纯函数（系统通知方案第 4、13 节）：新出现比对、逾期计数与标题、渠道来信的标题正文、
 * 待答问题的筛选与正文、企业待处理通知的筛选。发不发、走哪条路由 `remindOnce` 管，这里不测。
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type {
  ChannelInboundPayload,
  IssueRecord,
  ThreadQuestion,
  ThreadQuestionPendingItem,
} from "../../generated/commands";
import { initI18n } from "../../i18n";
import { THREAD_QUESTION_SOURCE_KIND } from "../../platform/threadQuestionCommands";
import { TASK_STATUS_NOTIFICATION_KIND } from "../issues/colleague/sentTaskNotice";
import type { NotificationEntry } from "../notifications/notificationStore";
import { createAppearWatcher } from "./appearWatcher";
import { inboundBody, inboundTitle } from "./channelReminders";
import { isPendingNotice } from "./noticeReminder";
import { countOverdue, localDayKey, overdueTitle } from "./overdueReminder";
import { isRemindableQuestion, questionBody } from "./questionReminder";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = new Date(2025, 11, 1, 10).getTime();

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("createAppearWatcher", () => {
  it("第一次只记下；之后交出新出现的和走掉的；reset 后重新从记下开始", () => {
    const onAppear = vi.fn();
    const onLeave = vi.fn();
    const watcher = createAppearWatcher((id: string) => id, onAppear, onLeave);
    watcher.observe(["a", "b"]);
    expect(onAppear).not.toHaveBeenCalled();
    expect(onLeave).not.toHaveBeenCalled();
    watcher.observe(["b", "c"]);
    expect(onLeave).toHaveBeenCalledWith(["a"]);
    expect(onAppear).toHaveBeenCalledWith(["c"]);
    watcher.observe(["b", "c"]);
    expect(onAppear).toHaveBeenCalledTimes(1);
    watcher.reset();
    watcher.observe(["x"]);
    expect(onAppear).toHaveBeenCalledTimes(1);
    expect(onLeave).toHaveBeenCalledTimes(1);
  });
});

function issue(id: string, dueAt: number | null, status = "idle"): IssueRecord {
  return { id, dueAt, status } as unknown as IssueRecord;
}

describe("逾期汇总（N3）", () => {
  it("本机日期写成 YYYY-MM-DD", () => {
    expect(localDayKey(new Date(2025, 0, 5, 23, 30).getTime())).toBe("2025-01-05");
  });

  it("已结束、没截止时间、点过「知道了」的不算；今天到期单独计", () => {
    const acked = NOW - 3 * DAY;
    const counts = countOverdue(
      [
        issue("late", NOW - 2 * DAY),
        issue("acked", acked),
        issue("today", NOW + HOUR),
        issue("ended", NOW - 2 * DAY, "ended"),
        issue("none", null),
        issue("future", NOW + 3 * DAY),
      ],
      { acked },
      NOW,
    );
    expect(counts).toEqual({ overdue: 1, dueToday: 1 });
  });

  it("确认时的截止时间和现在不同（改过截止）时重新算逾期", () => {
    expect(countOverdue([issue("moved", NOW - DAY)], { moved: NOW - 5 * DAY }, NOW)).toEqual({
      overdue: 1,
      dueToday: 0,
    });
  });

  it("标题按有没有逾期、今天到期选句子", () => {
    expect(overdueTitle({ overdue: 1, dueToday: 1 })).toBe("1 条待办已逾期，1 条今天到期");
    expect(overdueTitle({ overdue: 2, dueToday: 0 })).toBe("2 条待办已逾期");
    expect(overdueTitle({ overdue: 0, dueToday: 3 })).toBe("3 条待办今天到期");
  });
});

function inbound(patch: Partial<ChannelInboundPayload> = {}): ChannelInboundPayload {
  return {
    thread_id: "t-im",
    provider: "lark",
    sender_display: "张三",
    content_kind: "text",
    snippet: "你好",
    ...patch,
  };
}

describe("渠道来信（N6）", () => {
  it("文字给摘要（压空白、超 80 字截断）；图片、文件只写种类；其余或没摘要写「[消息]」", () => {
    expect(inboundBody(inbound({ snippet: "  你好\n世界 " }))).toBe("你好 世界");
    const long = inboundBody(inbound({ snippet: "字".repeat(100) }));
    expect(Array.from(long)).toHaveLength(81);
    expect(long.endsWith("…")).toBe(true);
    expect(inboundBody(inbound({ content_kind: "image", snippet: null }))).toBe("[图片]");
    expect(inboundBody(inbound({ content_kind: "file", snippet: null }))).toBe("[文件]");
    expect(inboundBody(inbound({ snippet: null }))).toBe("[消息]");
    expect(inboundBody(inbound({ content_kind: "other", snippet: "x" }))).toBe("[消息]");
  });

  it("标题：首条写「渠道 · 名字」，合并后写条数；显示名为空写「未知联系人」", () => {
    expect(inboundTitle(inbound(), 1)).toBe("飞书 · 张三");
    expect(inboundTitle(inbound(), 3)).toBe("飞书 · 张三 发来 3 条消息");
    expect(inboundTitle(inbound({ sender_display: " " }), 1)).toBe("飞书 · 未知联系人");
  });

  it("没有词条的渠道照原 slug 显示", () => {
    expect(inboundTitle(inbound({ provider: "zz-unlisted" }), 1)).toBe("zz-unlisted · 张三");
  });
});

function question(patch: Partial<ThreadQuestion> = {}): ThreadQuestion {
  return {
    id: "q1",
    master_thread_id: "t-master",
    title: "要不要继续？",
    card_kind: null,
    source_kind: THREAD_QUESTION_SOURCE_KIND.MASTER_AGENT,
    via_card_id: null,
    created_at_ms: NOW,
    ...patch,
  } as ThreadQuestion;
}

describe("跨对话待答（N4）", () => {
  it("卡片镜像、Agent 确认、经卡片转来的不提醒", () => {
    expect(isRemindableQuestion(question())).toBe(true);
    expect(isRemindableQuestion(question({ source_kind: THREAD_QUESTION_SOURCE_KIND.USER }))).toBe(
      true,
    );
    expect(isRemindableQuestion(question({ card_kind: "plugin" } as never))).toBe(false);
    expect(
      isRemindableQuestion(question({ source_kind: THREAD_QUESTION_SOURCE_KIND.AGENT_CONFIRM })),
    ).toBe(false);
    expect(isRemindableQuestion(question({ via_card_id: "card-1" } as never))).toBe(false);
  });

  it("正文「对话名：问题」；对话名拿不到只写问题", () => {
    const item = (masterTitle: string | null) =>
      ({ question: question(), master_title: masterTitle }) as ThreadQuestionPendingItem;
    expect(questionBody(item("早报"))).toBe("早报：要不要继续？");
    expect(questionBody(item(null))).toBe("要不要继续？");
    expect(questionBody(item("  "))).toBe("要不要继续？");
  });
});

function notice(patch: Record<string, unknown> = {}): NotificationEntry {
  return {
    id: "n1",
    deleted: false,
    category: "action",
    state: "pending",
    kind: "enterprise.quota_request",
    title: "额度申请",
    ...patch,
  } as unknown as NotificationEntry;
}

describe("企业待处理通知（N7）", () => {
  it("只算没删、action 类、待处理的；同事转发和派出任务状态由别处提醒", () => {
    expect(isPendingNotice(notice())).toBe(true);
    expect(isPendingNotice(notice({ deleted: true }))).toBe(false);
    expect(isPendingNotice(notice({ category: "info" }))).toBe(false);
    expect(isPendingNotice(notice({ state: "done" }))).toBe(false);
    // 同事转发不算的断言见 colleague-share/noticeReminder.share.test.ts。
    expect(isPendingNotice(notice({ kind: TASK_STATUS_NOTIFICATION_KIND }))).toBe(false);
  });
});
