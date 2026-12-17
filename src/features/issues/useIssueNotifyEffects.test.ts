// @vitest-environment jsdom
/**
 * 待办的系统通知：点击打开待办页，以及同步域变化时拉远端状态。
 * 派出任务被接受、交回、拒绝的通知（来自同事转发）见 `useIssueNotifyEffects.sentTask.test.ts`。
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const notify = vi.hoisted(() => ({
  sendDesktopNotification: vi.fn(
    async (_title: string, _body: string, _target: unknown, _options: unknown) => true,
  ),
  retractDesktopNotification: vi.fn(async (_tag: string, _target: unknown) => true),
}));
vi.mock("../../platform/notification", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/notification")>()),
  sendDesktopNotification: notify.sendDesktopNotification,
  retractDesktopNotification: notify.retractDesktopNotification,
}));
const syncColleagueTasksOnChange = vi.hoisted(() => vi.fn(async () => false));
vi.mock("./colleague/colleagueSync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./colleague/colleagueSync")>()),
  syncColleagueTasksOnChange,
}));
// 这里只验证回调，宿主分享变化的订阅换成空实现。
vi.mock("../../flavor/teamShare", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../flavor/teamShare")>();
  return { TEAM_SHARE: { ...actual.TEAM_SHARE, subscribeHostChanges: () => () => undefined } };
});

import { initI18n } from "../../i18n";
import {
  issueNotifyTarget,
  pendingNotifyTarget,
} from "../collab/colleague-notify/issueNotifyTarget";
import { CONVERSATION_NOTIFY_TARGET_KIND } from "../os-notify/osNotifyConstants";
import { assignedOutIssue } from "./colleague/receivedTestFixtures";
import { COLLEAGUE_TASK_STATUS } from "./colleague/taskActionConstants";
import { useIssuesPageRequestStore } from "./issuesPageRequestStore";
import { useIssuesStore } from "./issuesStore";
import { DEFAULT_ISSUE_LIST_VIEW } from "./list/constants";
import {
  handleIssueNotificationActivated,
  handleShareDomainChanged,
} from "./useIssueNotifyEffects";

const S = COLLEAGUE_TASK_STATUS;
/** 本机里我派给 Alice 的任务（id rcv-1，标题「修一下登录」）。 */
const SENT = assignedOutIssue(S.accepted);
const sentTarget = issueNotifyTarget(SENT.id);

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  notify.sendDesktopNotification.mockClear();
  notify.sendDesktopNotification.mockResolvedValue(true);
  notify.retractDesktopNotification.mockClear();
  syncColleagueTasksOnChange.mockClear();
  useIssuesStore.setState({ issues: [SENT] });
  useIssuesPageRequestStore.setState({ request: null });
});

describe("点击通知", () => {
  it("目标是待办任务：请求打开待办页并选中它", () => {
    handleIssueNotificationActivated(sentTarget);
    expect(useIssuesPageRequestStore.getState().request).toEqual({ issueId: SENT.id });
  });

  it("目标是「待接受」的新单：只打开待办页总览，不点开这条单，接不接受仍由用户决定", () => {
    handleIssueNotificationActivated(pendingNotifyTarget("in-1"));
    // 请求里只有视图：没有 intakeId / offerId / issueId，待办页不会弹出任何详情。
    expect(useIssuesPageRequestStore.getState().request).toEqual({ tab: DEFAULT_ISSUE_LIST_VIEW });
    expect(DEFAULT_ISSUE_LIST_VIEW).toBe("overview");
  });

  it("对话、同事消息的目标不理会", () => {
    handleIssueNotificationActivated({ kind: "thread", thread_id: "t-1" });
    // 同事消息的目标：通用会话目标，id 是 `colleague:<share_uuid>`。
    handleIssueNotificationActivated({
      kind: CONVERSATION_NOTIFY_TARGET_KIND,
      id: "colleague:share-1",
    });
    handleIssueNotificationActivated(null);
    expect(useIssuesPageRequestStore.getState().request).toBeNull();
  });
});

describe("同事转发的同步域变化", () => {
  it("把当前任务列表交给节流的远端状态同步", () => {
    handleShareDomainChanged();
    expect(syncColleagueTasksOnChange).toHaveBeenCalledWith([SENT]);
  });
});
