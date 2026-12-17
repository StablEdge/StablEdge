/**
 * 任务详情操作区的交互（详情稿 v13）：要填内容的操作点了在原位展开输入框，确认时才发；必填的空着
 * 不能确认；取消不发；失败时输入框留着、提示显示在上面；不用填的点了直接做；执行区只读时整块不显示。
 * 列哪些操作、先后顺序见 `detailActionLogic.test.ts`。
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { CMD } from "../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));
// 「执行进度」和「运行命令」会订阅宿主事件；测试环境没有宿主，订阅换成空实现。
vi.mock("../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
}));
vi.mock("../../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope-token",
}));

import type { IssueDetail, IssueRecord, Outcome } from "../../../generated/commands";
import { initI18n } from "../../../i18n";
import { CommandError } from "../../../platform/invoke";
import { ISSUE_ERROR } from "../../../platform/issueErrorCodes";
import { receivedIssue } from "../colleague/receivedTestFixtures";
import { IssueDetailPanel } from "../IssueDetailPanel";
import { useIssuesStore } from "../issuesStore";
import { issueRecord } from "../issueTestFixtures";
import { DETAIL_TEST_ID } from "./detailConstants";

const STARTED = 1_700_000_000_000;
const TRANSITION = "任务现在的状态不能这样操作";
const REVIEW = issueRecord({ status: "awaiting_review" });

const review = vi.fn<(id: string, accept: boolean, reason: string) => Promise<void>>();
const stop = vi.fn<(id: string, reason: string) => Promise<void>>();
const close = vi.fn<(id: string, outcome: Outcome, reason: string) => Promise<void>>();
const refresh = vi.fn<() => Promise<void>>();

function renderPanel(issue: IssueRecord, extra: Partial<IssueDetail> = {}) {
  const detail: IssueDetail = { issue, links: [], history: [], mandate: null, ...extra };
  return render(<IssueDetailPanel detail={detail} />);
}

const form = () => screen.getByTestId(DETAIL_TEST_ID.form);
const input = () => screen.getByTestId<HTMLTextAreaElement>(DETAIL_TEST_ID.formInput);
const pageButton = (name: string) => screen.getByRole("button", { name });
const formButton = (name: string) =>
  within(form()).getByRole<HTMLButtonElement>("button", { name });
/** 操作区里的失败提示（右栏其他行有自己的提示，不算在内）。 */
const actionAlert = () => within(screen.getByTestId(DETAIL_TEST_ID.actions)).queryByRole("alert");

describe("详情操作区", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    review.mockReset().mockResolvedValue(undefined);
    stop.mockReset().mockResolvedValue(undefined);
    close.mockReset().mockResolvedValue(undefined);
    refresh.mockReset().mockResolvedValue(undefined);
    useIssuesStore.setState({ review, stop, close, refresh });
    invokeCmd.mockReset();
    // 没接宿主：其余命令一律失败（同未替换时一样），各用例只放行自己要的。
    invokeCmd.mockImplementation(async (cmd: string) => {
      throw new Error(`unmocked ${cmd}`);
    });
  });

  it("打回必填：点了展开输入框，空着不能确认，填了才发，发完收起", async () => {
    renderPanel(REVIEW);
    expect(screen.queryByTestId(DETAIL_TEST_ID.form)).toBeNull();
    fireEvent.click(pageButton("打回"));
    expect(form().dataset.action).toBe("reject");
    expect(screen.getByLabelText("打回原因")).toBe(input());
    expect(input().placeholder).toBe("必填");
    // 输入框开着时那一排操作按钮收起，只剩取消和确认。
    expect(screen.queryByRole("button", { name: "验收通过" })).toBeNull();
    expect(formButton("打回").disabled).toBe(true);
    fireEvent.change(input(), { target: { value: "   " } });
    expect(formButton("打回").disabled).toBe(true);
    expect(review).not.toHaveBeenCalled();

    fireEvent.change(input(), { target: { value: "缺一张截图" } });
    await act(async () => fireEvent.click(formButton("打回")));
    expect(review).toHaveBeenCalledWith("iss-1", false, "缺一张截图");
    expect(screen.queryByTestId(DETAIL_TEST_ID.form)).toBeNull();
    expect(pageButton("验收通过")).toBeTruthy();
  });

  it("停止选填：取消不发，再点开是空的；不填也能确认", async () => {
    renderPanel(issueRecord());
    fireEvent.click(pageButton("停止"));
    expect(screen.getByLabelText("停止原因")).toBe(input());
    expect(input().placeholder).toBe("选填");
    fireEvent.change(input(), { target: { value: "先不做了" } });
    fireEvent.click(formButton("取消"));
    expect(screen.queryByTestId(DETAIL_TEST_ID.form)).toBeNull();
    expect(stop).not.toHaveBeenCalled();

    fireEvent.click(pageButton("停止"));
    expect(input().value).toBe("");
    await act(async () => fireEvent.click(formButton("停止")));
    expect(stop).toHaveBeenCalledWith("iss-1", "");
  });

  it("结束任务：输入框里选结束方式，和备注一起发", async () => {
    renderPanel(issueRecord());
    fireEvent.click(pageButton("结束任务"));
    fireEvent.change(screen.getByLabelText("结束方式"), { target: { value: "dropped" } });
    fireEvent.change(input(), { target: { value: "需求取消" } });
    await act(async () => fireEvent.click(formButton("结束任务")));
    expect(close).toHaveBeenCalledWith("iss-1", "dropped", "需求取消");
  });

  it("验收通过不用填，点了直接做", async () => {
    renderPanel(REVIEW);
    await act(async () => fireEvent.click(pageButton("验收通过")));
    expect(review).toHaveBeenCalledWith("iss-1", true, "");
    expect(screen.queryByTestId(DETAIL_TEST_ID.form)).toBeNull();
  });

  it("失败：提示显示在输入框上面，输入框和填的内容留着", async () => {
    const error = new CommandError({
      code: ISSUE_ERROR.ISSUE_COLLEAGUE_TRANSITION,
      message: "x",
      retryable: false,
    });
    review.mockRejectedValue(error);
    renderPanel(REVIEW);
    fireEvent.click(pageButton("打回"));
    fireEvent.change(input(), { target: { value: "缺一张截图" } });
    await act(async () => fireEvent.click(formButton("打回")));
    expect(actionAlert()?.textContent).toBe(TRANSITION);
    expect(input().value).toBe("缺一张截图");
    // 取消后提示一起收走。
    fireEvent.click(formButton("取消"));
    expect(actionAlert()).toBeNull();
  });

  it("交回：必填的交回说明，确认后发给对方并刷新列表", async () => {
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_COLLEAGUE_TASK_ACTION) return { status: "submitted" };
      throw new Error(`unmocked ${cmd}`);
    });
    renderPanel(receivedIssue("accepted", STARTED));
    fireEvent.click(pageButton("交回"));
    expect(screen.getByLabelText("交回说明")).toBe(input());
    expect(formButton("交回").disabled).toBe(true);
    fireEvent.change(input(), { target: { value: " 三张截图都换好了 " } });
    await act(async () => fireEvent.click(formButton("交回")));
    expect(invokeCmd).toHaveBeenCalledWith(CMD.ISSUE_COLLEAGUE_TASK_ACTION, {
      input: { shareUuid: "share-1", action: "submit", text: "三张截图都换好了" },
      scopeToken: "scope-token",
    });
    expect(refresh).toHaveBeenCalled();
    expect(screen.queryByTestId(DETAIL_TEST_ID.form)).toBeNull();
  });

  it("交回时预填 Agent 最近一次的交付说明", () => {
    const handed = receivedIssue("accepted", null, {
      assigneeKind: "agent",
      assigneeThreadId: "t-9",
      status: "awaiting_review",
    });
    const history = [
      { id: "h1", at: 5, actor: "agent:t-9", kind: "submitted", text: "三张截图都换好了" },
    ];
    renderPanel(handed, { history });
    fireEvent.click(pageButton("交回"));
    expect(input().value).toBe("三张截图都换好了");
  });

  it("执行区只读：整块操作区不显示", () => {
    const todo = {
      deleted: false,
      private: false,
      unsynced: false,
      deletable: false,
      restorable: false,
      deleteBlock: null,
      revoked: false,
      readOnly: true,
    };
    const base: IssueDetail = { issue: REVIEW, links: [], history: [], mandate: null };
    render(<IssueDetailPanel detail={{ ...base, todo } as IssueDetail} />);
    expect(screen.queryByTestId(DETAIL_TEST_ID.actions)).toBeNull();
    expect(screen.queryByRole("button", { name: "打回" })).toBeNull();
  });
});
