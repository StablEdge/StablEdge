/** Q322：详情动作行的本人「开始做 / 停下」——只给本人负责、未结束、没有执行会话的任务。 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { IssueDetail, IssueRecord } from "../../generated/commands";

// 详情里「运行命令」那一行会订阅宿主事件（useExecCapState）；测试环境没有宿主，订阅换成空实现。
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
}));

import { initI18n } from "../../i18n";
import { CommandError } from "../../platform/invoke";
import { ISSUE_ERROR } from "../../platform/issueErrorCodes";
import { IssueDetailPanel } from "./IssueDetailPanel";
import { useIssuesStore } from "./issuesStore";
import { issueRecord } from "./issueTestFixtures";

const START = "开始做";
const STOP = "停下";
const NOT_SELF_OWNED = "这个任务不是你自己负责，或已有对话在执行，不能由你开始或停下";
const TRANSITION = "任务现在的状态不能这样操作";

const SELF_IDLE = issueRecord({
  id: "self-1",
  assigneeKind: "self",
  assigneeThreadId: null,
  status: "idle",
  activity: "idle",
});

function detailOf(issue: IssueRecord): IssueDetail {
  return { issue, links: [], history: [], mandate: null };
}

const selfStart = vi.fn<(id: string) => Promise<void>>();
const selfStop = vi.fn<(id: string) => Promise<void>>();

describe("IssueDetailPanel：本人开始做 / 停下", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    selfStart.mockReset().mockResolvedValue(undefined);
    selfStop.mockReset().mockResolvedValue(undefined);
    useIssuesStore.setState({ selfStart, selfStop });
  });

  it("本人、未结束、没有执行会话、没开始：显示「开始做」，点了调 selfStart", async () => {
    render(<IssueDetailPanel detail={detailOf(SELF_IDLE)} />);
    expect(screen.queryByRole("button", { name: STOP })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: START })));
    expect(selfStart).toHaveBeenCalledWith("self-1");
    expect(selfStop).not.toHaveBeenCalled();
  });

  it("已记开始时间：显示「停下」，点了调 selfStop", async () => {
    render(
      <IssueDetailPanel detail={detailOf({ ...SELF_IDLE, selfStartedAt: 9, status: "running" })} />,
    );
    expect(screen.queryByRole("button", { name: START })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: STOP })));
    expect(selfStop).toHaveBeenCalledWith("self-1");
  });

  it("Agent 负责、同事负责、同事派给我、已结束、带执行会话：都不出按钮", () => {
    const colleague = { ...SELF_IDLE, assigneeKind: "colleague" } as unknown as IssueRecord;
    const assignedToMe = {
      ...SELF_IDLE,
      colleague: { role: "assignee", shareUuid: "s-1" },
    } as unknown as IssueRecord;
    const cases: IssueRecord[] = [
      issueRecord({ status: "idle" }),
      colleague,
      assignedToMe,
      { ...SELF_IDLE, status: "ended", phase: "ended" },
      { ...SELF_IDLE, assigneeThreadId: "thread-x" },
    ];
    for (const issue of cases) {
      const { unmount } = render(<IssueDetailPanel detail={detailOf(issue)} />);
      expect(screen.queryByRole("button", { name: START })).toBeNull();
      expect(screen.queryByRole("button", { name: STOP })).toBeNull();
      unmount();
    }
  });

  it.each([
    [ISSUE_ERROR.ISSUE_NOT_SELF_OWNED, NOT_SELF_OWNED],
    [ISSUE_ERROR.ISSUE_COLLEAGUE_TRANSITION, TRANSITION],
  ])("失败码 %s 给出可读提示", async (code, text) => {
    selfStart.mockRejectedValue(new CommandError({ code, message: "x", retryable: false }));
    render(<IssueDetailPanel detail={detailOf(SELF_IDLE)} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: START })));
    expect(screen.getByRole("alert").textContent).toBe(text);
  });
});
