import type { TFunction } from "i18next";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ThreadScheduleRunChangedPayload,
  ThreadScheduleRunDto,
} from "../../../generated/commands";
import { i18n, initI18n } from "../../../i18n";
import { RUN_STATUS } from "./constants";
import {
  attentionReasonText,
  notifyRunFinished,
  resetScheduleNotifications,
  retractRunNotification,
  runNotifyTag,
} from "./scheduleNotifications";

const notify = vi.hoisted(() => ({
  sendDesktopNotification: vi.fn(async (..._args: unknown[]) => undefined),
  sendBackgroundNotification: vi.fn(),
  retractDesktopNotification: vi.fn(async () => undefined),
}));
vi.mock("../../../platform/notification", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/notification")>()),
  ...notify,
}));
vi.mock("../../desktop-notification/macAlertGuide", () => ({ maybeShowMacAlertGuide: vi.fn() }));

function payload(
  status: string,
  patch: Partial<ThreadScheduleRunChangedPayload> = {},
): ThreadScheduleRunChangedPayload {
  return {
    run_id: "r1",
    schedule_id: "s1",
    source_thread_id: "t-src",
    exec_thread_id: "t-exec",
    status,
    delayed: false,
    unread: true,
    ...patch,
  };
}

const RUN = {
  id: "r1",
  title_snapshot: "早报",
  summary: "今天的要闻三条",
  attention_reason: ["memory_write"],
} as unknown as ThreadScheduleRunDto;

describe("scheduleNotifications", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    resetScheduleNotifications();
  });

  it("成功 / 失败只在后台提醒（backgroundOnly 走 sendBackgroundNotification）", () => {
    expect(notifyRunFinished(payload(RUN_STATUS.SUCCEEDED), RUN)).toBe(true);
    expect(notify.sendBackgroundNotification).toHaveBeenCalledOnce();
    expect(notify.sendDesktopNotification).not.toHaveBeenCalled();
    const [title, body, target, options] = notify.sendBackgroundNotification.mock.calls[0];
    expect(title).toBe("定时任务已完成：早报");
    expect(body).toBe("今天的要闻三条");
    expect(target).toMatchObject({ thread_id: "t-exec" });
    expect(options).toMatchObject({ dedupeKey: runNotifyTag("r1") });

    expect(notifyRunFinished(payload(RUN_STATUS.FAILED, { run_id: "r2" }), undefined)).toBe(true);
    expect(notify.sendBackgroundNotification).toHaveBeenCalledTimes(2);
  });

  it("needs_attention 与 skipped 不管前后台都提醒", () => {
    notifyRunFinished(payload(RUN_STATUS.NEEDS_ATTENTION), RUN);
    notifyRunFinished(
      payload(RUN_STATUS.SKIPPED, { run_id: "r2", exec_thread_id: null }),
      undefined,
    );

    expect(notify.sendBackgroundNotification).not.toHaveBeenCalled();
    expect(notify.sendDesktopNotification).toHaveBeenCalledTimes(2);
    const [attentionTitle, attentionBody, attentionTarget, attentionOptions] =
      notify.sendDesktopNotification.mock.calls[0];
    expect(attentionTitle).toBe("定时任务需要你处理：早报");
    // 与确认卡同一套硬例外文案（chat `thread_schedule.hardException.*`）。
    expect(attentionBody).toContain("写长期记忆");
    expect(attentionTarget).toMatchObject({ thread_id: "t-exec" });
    expect(attentionOptions).toMatchObject({ dedupeKey: runNotifyTag("r1") });
    // 已错过没有执行对话：回到来源对话。
    const [, , skippedTarget] = notify.sendDesktopNotification.mock.calls[1];
    expect(skippedTarget).toMatchObject({ thread_id: "t-src" });
  });

  it("被拦清单：已登记的 kind 用硬例外文案，没登记的落到「其他」", () => {
    const t = i18n.t.bind(i18n) as TFunction;
    expect(attentionReasonText(["browser_login_sharing", "teleport"], t)).toBe(
      "开启登录态共享、其他：teleport",
    );
  });

  it("同一条 run 只通知一次", () => {
    expect(notifyRunFinished(payload(RUN_STATUS.SUCCEEDED), RUN)).toBe(true);
    expect(notifyRunFinished(payload(RUN_STATUS.SUCCEEDED), RUN)).toBe(false);
    expect(notify.sendBackgroundNotification).toHaveBeenCalledOnce();
  });

  it("已读、未结束、用户取消都不通知", () => {
    expect(notifyRunFinished(payload(RUN_STATUS.SUCCEEDED, { unread: false }), RUN)).toBe(false);
    expect(notifyRunFinished(payload(RUN_STATUS.RUNNING), RUN)).toBe(false);
    expect(notifyRunFinished(payload(RUN_STATUS.CANCELLED), RUN)).toBe(false);
    expect(notify.sendBackgroundNotification).not.toHaveBeenCalled();
    expect(notify.sendDesktopNotification).not.toHaveBeenCalled();
  });

  it("等你处理的通知在已读后撤回；没通知过的不撤", () => {
    retractRunNotification(payload(RUN_STATUS.NEEDS_ATTENTION, { unread: false }));
    expect(notify.retractDesktopNotification).not.toHaveBeenCalled();

    notifyRunFinished(payload(RUN_STATUS.NEEDS_ATTENTION), RUN);
    retractRunNotification(payload(RUN_STATUS.NEEDS_ATTENTION, { unread: false }));
    expect(notify.retractDesktopNotification).toHaveBeenCalledWith(
      runNotifyTag("r1"),
      expect.objectContaining({ thread_id: "t-exec" }),
    );
  });
});
