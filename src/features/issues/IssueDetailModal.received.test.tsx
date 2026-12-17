/**
 * 详情弹窗的状态说明与右栏（B7 / B8）：
 * - 同事派来的任务，状态说明跟着派任务状态说，逾期接在后面；详情稿 v13 起这句话是标题旁状态标签的
 *   悬停提示，不再占标题下一行；
 * - 同事派来的任务不显示「同步到」，右栏有派发人一行；其他任务照常显示「同步到」。
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { CMD } from "../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
}));
vi.mock("../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope-token",
  currentAccountScopeGeneration: () => 1,
  isCurrentAccountScopeGeneration: () => true,
}));

import type { IssueDetail, IssueRecord } from "../../generated/commands";
import { initI18n } from "../../i18n";
import { receivedIssue } from "./colleague/receivedTestFixtures";
import { DETAIL_TEST_ID } from "./detail/detailConstants";
import { IssueDetailModal } from "./IssueDetailModal";
import { issueRecord } from "./issueTestFixtures";
import { useIssuesStore } from "./issuesStore";
import { useIssueSyncStore } from "./sync/issueSyncStore";

const DAY = 86_400_000;
const NOW = Date.now();
const STARTED = NOW - DAY;
const IDLE_HINT = "没有在执行，等你安排";
const IN_PROGRESS_HINT = "你正在处理，做完后点「交回」";
const SUBMITTED_HINT = "已交回，等对方验收";
const SYNC_ROUTE = "issue-sync-route";

function detailOf(issue: IssueRecord): IssueDetail {
  return { issue, links: [], history: [], mandate: null };
}

function open(issue: IssueRecord) {
  return render(
    <IssueDetailModal
      issueId={issue.id}
      detail={detailOf(issue)}
      now={NOW}
      onStep={vi.fn()}
      canPrev={false}
      canNext={false}
      onClose={vi.fn()}
    />,
  );
}

function dialogText(): string {
  return screen.getByRole("dialog").textContent ?? "";
}

/** 标题旁状态标签的悬停提示：状态说明句，逾期接在后面。 */
function statusHint(): string {
  return screen.getByTestId(DETAIL_TEST_ID.status).getAttribute("title") ?? "";
}

describe("IssueDetailModal：状态说明与「同步到」", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    invokeCmd.mockReset();
    invokeCmd.mockImplementation(async (cmd: string, args?: { issueId?: string }) => {
      if (cmd === CMD.ISSUE_SYNC_PLATFORMS) return [];
      if (cmd === CMD.ISSUE_SYNC_ROUTE_GET) {
        return { issueId: args?.issueId ?? "", routes: [], mirrors: [] };
      }
      if (cmd === CMD.ISSUE_LIST) return [];
      return issueRecord();
    });
    useIssueSyncStore.setState(useIssueSyncStore.getInitialState(), true);
    useIssuesStore.setState({ ...useIssuesStore.getInitialState(), loaded: true }, true);
  });

  it("同事派来、处理中、已逾期：一句话说清，不再出现「没有在执行，等你安排」", () => {
    open(receivedIssue("accepted", STARTED, { dueAt: NOW - 6 * DAY }));
    expect(statusHint()).toBe(`${IN_PROGRESS_HINT} · 已逾期 6 天`);
    expect(dialogText()).not.toContain(IDLE_HINT);
    expect(screen.getByTestId(DETAIL_TEST_ID.origin).textContent).toBe("Alice 派发");
  });

  it("同事派来、已交回、没逾期：只有状态说明", () => {
    open(receivedIssue("submitted", null, { dueAt: NOW + 3 * DAY }));
    expect(statusHint()).toBe(SUBMITTED_HINT);
    expect(dialogText()).not.toContain(IDLE_HINT);
  });

  it("同事派来的任务不显示「同步到」，右栏有派发人一行", async () => {
    open(receivedIssue("accepted"));
    expect((await screen.findByTestId(DETAIL_TEST_ID.assigner)).textContent).toContain("Alice");
    expect(screen.queryByTestId(SYNC_ROUTE)).toBeNull();
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.ISSUE_SYNC_ROUTE_GET, expect.anything());
  });

  it("普通任务：说明照旧按宿主状态，「同步到」照常显示", async () => {
    const mine = issueRecord({
      id: "mine-1",
      assigneeKind: "self",
      assigneeThreadId: null,
      status: "idle",
      activity: "idle",
    });
    open(mine);
    expect(statusHint()).toBe(IDLE_HINT);
    expect(screen.getByTestId(DETAIL_TEST_ID.origin).textContent).toBe("自建");
    expect(screen.queryByTestId(DETAIL_TEST_ID.assigner)).toBeNull();
    expect(await screen.findByTestId(SYNC_ROUTE)).toBeTruthy();
  });
});
