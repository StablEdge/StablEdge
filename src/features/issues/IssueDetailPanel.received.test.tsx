/**
 * 同事派来的任务，详情正文的整理（B4～B6 / Q-137）：
 * - 描述不露来源深链和发起人 id，不重复验收标准和截止；来源在「关联」里是一个「在消息中打开」；
 * - 负责人是我自己时不出「Agent 能不能在本机运行命令」那一行，交给 Agent 后才出；
 * - 还在途时不出「结束任务」和结束方式下拉，其他任务照旧（详情稿 v13：结束方式在点了「结束任务」展开的
 *   输入框里）；
 * - 交给 Agent、Agent 已交付（Q-161）：不出「验收通过」，只留「打回」；我交回之后两个都不出。
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { CMD } from "../../platform/commands";

const mocks = vi.hoisted(() => ({ invokeCmd: vi.fn(), openMessagePanelAt: vi.fn() }));
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: mocks.invokeCmd,
}));
// 交给 Agent 后「执行进度」会订阅宿主事件（useIssueProgress）；测试环境没有宿主，订阅换成空实现。
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
}));
vi.mock("../messages/panel-focus/messagePanelFocusStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../messages/panel-focus/messagePanelFocusStore")>()),
  openMessagePanelAt: mocks.openMessagePanelAt,
}));

import type { IssueDetail, IssueLink, IssueRecord } from "../../generated/commands";
import { initI18n } from "../../i18n";
import { receivedIssue } from "./colleague/receivedTestFixtures";
import { DETAIL_TEST_ID } from "./detail/detailConstants";
import { EXEC_CAP_TEST_ID } from "./intake/execCapConstants";
import { execCapState } from "./intake/execCapTestFixtures";
import { IssueDetailPanel } from "./IssueDetailPanel";
import { issueRecord } from "./issueTestFixtures";

const CLOSE = "结束任务";
const OUTCOME = "结束方式";
const STOP = "停止";
const ACCEPT = "验收通过";
const REJECT = "打回";
const OPEN_IN_MESSAGES = "在消息中打开";
const SUBMIT = "交回";
/** 「运行命令」那一行：标题、当前值、来源小字连在一起的文字。 */
const EXEC_ROW = "运行命令不允许默认值 · 不在白名单";

const SHARE_UUID = "7d1f0c7e-0000-4000-8000-000000000001";
const SHARE_LINK = `stabledge://share/${SHARE_UUID}`;
const ACTOR = "u_5f2c9a";
const BODY = "把官网定价页三个档位的截图换成新版";
const DONE = "三张截图都换好";
const HOST_DESCRIPTION = [
  `${SHARE_LINK}\n${ACTOR}`,
  `> ${BODY}\n> \n> 怎样算完成：${DONE}\n> \n> 截止：2026-11-14T12:00:00+08:00`,
].join("\n\n");

function detailOf(issue: IssueRecord, links: IssueLink[] = []): IssueDetail {
  return { issue, links, history: [], mandate: null };
}

/**
 * 宿主说这条任务是别人派来的、派发人不在白名单、默认不允许；其余命令按没接宿主处理
 * （同未 mock 时一样失败）。
 */
function serveExternalCap() {
  mocks.invokeCmd.mockImplementation(async (cmd: string, args?: { issueId?: string }) => {
    if (cmd === CMD.ISSUE_EXEC_CAP_GET) {
      return execCapState({ issueId: args?.issueId ?? "" });
    }
    throw new Error(`unmocked ${cmd}`);
  });
}

describe("IssueDetailPanel：同事派来的任务", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    mocks.invokeCmd.mockReset();
    mocks.openMessagePanelAt.mockReset();
    serveExternalCap();
  });

  it("描述只显示正文：不露来源深链、发起人 id、引用符号，也不重复验收标准和截止", () => {
    const issue = receivedIssue("accepted", null, {
      title: "换定价页截图",
      description: HOST_DESCRIPTION,
      acceptance: DONE,
      dueAt: 1,
    });
    render(<IssueDetailPanel detail={detailOf(issue)} />);
    expect(screen.getByTestId("issue-detail-description").textContent).toBe(`描述${BODY}`);
    expect(document.body.textContent).not.toContain(SHARE_LINK);
    expect(document.body.textContent).not.toContain(ACTOR);
    // 验收标准只在自己那一节出现一次。
    expect(screen.getAllByText(DONE)).toHaveLength(1);
  });

  it("手写的描述原样显示", () => {
    const issue = issueRecord({ description: "> 这是我自己写的引用\n第二行" });
    render(<IssueDetailPanel detail={detailOf(issue)} />);
    expect(screen.getByTestId("issue-detail-description").textContent).toBe(
      "描述> 这是我自己写的引用\n第二行",
    );
  });

  it("来源在「关联」里是「在消息中打开」，点了定位到那条转发的会话", () => {
    const issue = receivedIssue("accepted", null, { description: HOST_DESCRIPTION });
    const links: IssueLink[] = [{ kind: "external", value: SHARE_LINK, deleted: false }];
    render(<IssueDetailPanel detail={detailOf(issue, links)} />);
    expect(screen.getByTestId("issue-link").textContent).not.toContain(SHARE_LINK);
    fireEvent.click(screen.getByRole("button", { name: OPEN_IN_MESSAGES }));
    expect(mocks.openMessagePanelAt).toHaveBeenCalledWith({
      conversationId: `colleague:${SHARE_UUID}`,
    });
  });

  // 从旧右栏面板（ColleagueTaskPanel）的用例迁来。
  it("已交回：显示我的交回说明，不再给「交回」", () => {
    const base = receivedIssue("submitted");
    const issue = { ...base, colleague: { ...base.colleague, submittedSummary: "做完了" } };
    render(<IssueDetailPanel detail={detailOf(issue as IssueRecord)} />);
    expect(screen.getByTestId(DETAIL_TEST_ID.delivery)).toHaveTextContent("做完了");
    expect(screen.queryByRole("button", { name: SUBMIT })).toBeNull();
  });

  it("我本人负责、还在途：不出「结束任务」、结束方式下拉，也不出本机运行命令那一行", () => {
    for (const status of ["accepted", "returned", "submitted"]) {
      const view = render(<IssueDetailPanel detail={detailOf(receivedIssue(status))} />);
      expect(screen.queryByRole("button", { name: CLOSE })).toBeNull();
      expect(screen.queryByLabelText(OUTCOME)).toBeNull();
      expect(screen.queryByTestId(EXEC_CAP_TEST_ID.row)).toBeNull();
      view.unmount();
    }
    expect(mocks.invokeCmd).not.toHaveBeenCalledWith(CMD.ISSUE_EXEC_CAP_GET, expect.anything());
  });

  it("交给 Agent 之后：出「运行命令」下拉行，仍不出「结束任务」，「停止」照旧", async () => {
    const handed = receivedIssue("accepted", null, {
      assigneeKind: "agent",
      assigneeThreadId: "t-9",
      status: "running",
      activity: "running",
    });
    render(<IssueDetailPanel detail={detailOf(handed)} />);
    expect((await screen.findByTestId(EXEC_CAP_TEST_ID.row)).textContent).toBe(EXEC_ROW);
    expect(screen.queryByRole("button", { name: CLOSE })).toBeNull();
    expect(screen.queryByLabelText(OUTCOME)).toBeNull();
    expect(screen.getByRole("button", { name: STOP })).toBeTruthy();
  });

  it("Agent 已交付（Q-161）：没交回时只留「打回」，交回后两个都不出；普通任务照旧两个都有", () => {
    const agentRun = {
      assigneeKind: "agent",
      assigneeThreadId: "t-9",
      status: "awaiting_review",
    } as const;
    const toCheck = render(
      <IssueDetailPanel detail={detailOf(receivedIssue("accepted", null, agentRun))} />,
    );
    expect(screen.queryByRole("button", { name: ACCEPT })).toBeNull();
    expect(screen.getByRole("button", { name: REJECT })).toBeTruthy();
    toCheck.unmount();
    const handedBack = render(
      <IssueDetailPanel detail={detailOf(receivedIssue("submitted", null, agentRun))} />,
    );
    expect(screen.queryByRole("button", { name: ACCEPT })).toBeNull();
    expect(screen.queryByRole("button", { name: REJECT })).toBeNull();
    handedBack.unmount();
    render(<IssueDetailPanel detail={detailOf(issueRecord({ status: "awaiting_review" }))} />);
    expect(screen.getByRole("button", { name: ACCEPT })).toBeTruthy();
    expect(screen.getByRole("button", { name: REJECT })).toBeTruthy();
  });

  it("对方已取消的、普通任务：照旧有「结束任务」和结束方式", () => {
    const cancelled = render(<IssueDetailPanel detail={detailOf(receivedIssue("cancelled"))} />);
    // 结束方式在点了「结束任务」展开的输入框里。
    expect(screen.queryByLabelText(OUTCOME)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: CLOSE }));
    expect(screen.getByLabelText(OUTCOME)).toBeTruthy();
    cancelled.unmount();
    const mine = issueRecord({ assigneeKind: "self", assigneeThreadId: null, status: "idle" });
    render(<IssueDetailPanel detail={detailOf(mine)} />);
    expect(screen.getByRole("button", { name: CLOSE })).toBeTruthy();
  });
});
