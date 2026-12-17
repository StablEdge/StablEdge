/**
 * Q272③b / Q274：派出方「通过 / 打回 / 取消 / 催一下」按状态出按钮、打回必填、取消选填、催一下提示与
 * 5642 文案、消息卡没有本机映射时不出按钮；「收回」确认后发 recall，负责人面板里也有入口。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
const refresh = vi.fn();
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../issuesStore", () => ({
  useIssuesStore: { getState: () => ({ refresh }) },
}));

const { CMD } = await import("../../../platform/commands");
const { CommandError } = await import("../../../platform/invoke");
const { ISSUE_ERROR } = await import("../../../platform/issueErrorCodes");
const { installAccountScopeToken, resetAccountScopeForTest } =
  await import("../../../platform/accountScope");
const { issueRecord } = await import("../issueTestFixtures");
const { AssignerTaskActions } = await import("./AssignerTaskActions");
const { AssignerCardActions } = await import("./AssignerCardActions");
const { RecallButton } = await import("./RecallButton");
const { AssigneePanel } = await import("../assignee/AssigneePanel");
const { expectPanelClosed, openPanel } = await import("../assignee/assigneePanelTestKit");
const { ASSIGNER_KEY, ASSIGNER_TEST_ID } = await import("./assignerConstants");
const { ASSIGNEE_TEST_ID } = await import("./taskActionConstants");

const SHARE = "share-a";
const SCOPE = "scope-a";
const NUDGE_TOO_SOON = "SHARE_TASK_NUDGE_TOO_SOON";

function sentIssue(status: string) {
  return {
    ...issueRecord({ id: "iss-a", assigneeKind: "colleague" as never }),
    colleague: {
      shareUuid: SHARE,
      requestId: "req-a",
      role: "assigner",
      assigneeUserUuid: "bob",
      assigneeDisplay: "Bob",
      status,
      statusAt: 1,
      reason: null,
      reasonCode: null,
      suggestUserUuid: null,
      submittedSummary: null,
    },
  } as ReturnType<typeof issueRecord>;
}

function sent(action: string, text: string | null) {
  return [
    CMD.ISSUE_COLLEAGUE_TASK_ACTION,
    { input: { shareUuid: SHARE, action, text }, scopeToken: SCOPE },
  ];
}

const buttons = () =>
  Array.from(document.querySelectorAll("[data-assigner-action]")).map((el) =>
    el.getAttribute("data-assigner-action"),
  );
const click = (action: string) =>
  fireEvent.click(document.querySelector(`[data-assigner-action="${action}"]`)!);

beforeEach(() => {
  invokeCmd.mockReset();
  refresh.mockReset();
  resetAccountScopeForTest();
  installAccountScopeToken(SCOPE as never);
});

describe("派出方按钮按状态出现", () => {
  it.each([
    ["submitted", ["approve", "return", "cancel"]],
    ["pending", ["nudge", "cancel"]],
    ["accepted", ["cancel"]],
    ["returned", ["cancel"]],
  ])("%s → %j", (status, expected) => {
    render(<AssignerTaskActions shareUuid={SHARE} status={status} />);
    expect(buttons()).toEqual(expected);
  });

  it.each(["approved", "declined", "cancelled", "gone"])("终态 %s 不出按钮", (status) => {
    render(<AssignerTaskActions shareUuid={SHARE} status={status} />);
    expect(screen.queryByTestId(ASSIGNER_TEST_ID.actions)).toBeNull();
  });
});

describe("打回 / 取消 / 通过 / 催一下", () => {
  it("打回不填原因：不发请求，提示必填；填了带原因发", async () => {
    invokeCmd.mockResolvedValue({ issue: null, task: null });
    render(<AssignerTaskActions shareUuid={SHARE} status="submitted" />);
    click("return");
    fireEvent.click(screen.getByText(ASSIGNER_KEY.confirm.return!));
    expect(invokeCmd).not.toHaveBeenCalled();
    expect(screen.getByTestId(ASSIGNEE_TEST_ID.error)).toHaveAttribute(
      "data-error-key",
      ASSIGNER_KEY.requiredReturn,
    );
    fireEvent.change(screen.getByTestId(ASSIGNEE_TEST_ID.input), { target: { value: " 再改改 " } });
    fireEvent.click(screen.getByText(ASSIGNER_KEY.confirm.return!));
    await waitFor(() => expect(invokeCmd).toHaveBeenCalledWith(...sent("return", "再改改")));
  });

  it("取消不填原因：text 发 null", async () => {
    invokeCmd.mockResolvedValue({ issue: null, task: null });
    render(<AssignerTaskActions shareUuid={SHARE} status="accepted" />);
    click("cancel");
    fireEvent.click(screen.getByText(ASSIGNER_KEY.confirm.cancel!));
    await waitFor(() => expect(invokeCmd).toHaveBeenCalledWith(...sent("cancel", null)));
  });

  it("通过直接发，成功后回调", async () => {
    invokeCmd.mockResolvedValue({ issue: null, task: null });
    const onChanged = vi.fn();
    render(<AssignerTaskActions shareUuid={SHARE} status="submitted" onChanged={onChanged} />);
    click("approve");
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(invokeCmd).toHaveBeenCalledWith(...sent("approve", null));
  });

  it("催一下成功显示「已提醒」", async () => {
    invokeCmd.mockResolvedValue({ issue: null, task: null });
    render(<AssignerTaskActions shareUuid={SHARE} status="pending" />);
    click("nudge");
    expect(await screen.findByTestId(ASSIGNER_TEST_ID.nudged)).toHaveTextContent(
      ASSIGNER_KEY.nudged,
    );
  });

  it("催一下 5642：单独一句，不显示已提醒", async () => {
    invokeCmd.mockRejectedValue(
      new CommandError({ code: NUDGE_TOO_SOON, message: "x", retryable: false }),
    );
    render(<AssignerTaskActions shareUuid={SHARE} status="pending" />);
    click("nudge");
    await waitFor(() =>
      expect(screen.getByTestId(ASSIGNEE_TEST_ID.error)).toHaveAttribute(
        "data-error-key",
        `issues.colleague.error.${NUDGE_TOO_SOON}`,
      ),
    );
    expect(screen.queryByTestId(ASSIGNER_TEST_ID.nudged)).toBeNull();
  });
});

describe("消息卡与收回", () => {
  it("消息卡：本机没有映射时只显示状态，不出按钮", async () => {
    invokeCmd.mockResolvedValue({ issue: null, task: null });
    render(<AssignerCardActions shareUuid={SHARE} status="submitted" />);
    await waitFor(() => expect(invokeCmd).toHaveBeenCalledWith(...sent("lookup", null)));
    expect(screen.getByTestId(ASSIGNEE_TEST_ID.status)).toHaveAttribute("data-status", "submitted");
    expect(buttons()).toEqual([]);
  });

  it("消息卡：有本机映射时出按钮", async () => {
    invokeCmd.mockResolvedValue({ issue: sentIssue("submitted"), task: null });
    render(<AssignerCardActions shareUuid={SHARE} status="submitted" />);
    await waitFor(() => expect(buttons()).toEqual(["approve", "return", "cancel"]));
  });

  it("收回：确认后发 recall 并刷新；终态不出收回", async () => {
    invokeCmd.mockResolvedValue({ issue: sentIssue("cancelled"), task: null });
    const { unmount } = render(<RecallButton issue={sentIssue("accepted")} />);
    fireEvent.click(screen.getByTestId(ASSIGNER_TEST_ID.recall));
    expect(screen.getByText(ASSIGNER_KEY.recallBody)).toBeTruthy();
    const confirm = screen.getAllByText(ASSIGNER_KEY.action.recall).at(-1)!;
    fireEvent.click(confirm);
    await waitFor(() => expect(invokeCmd).toHaveBeenCalledWith(...sent("recall", null)));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    unmount();
    render(<RecallButton issue={sentIssue("approved")} />);
    expect(screen.queryByTestId(ASSIGNER_TEST_ID.recall)).toBeNull();
  });

  it("收回：宿主回 ISSUE_COLLEAGUE_ALREADY_DONE 时显示「已经完成，不能收回」且不刷新", async () => {
    invokeCmd.mockRejectedValue(
      new CommandError({
        code: ISSUE_ERROR.ISSUE_COLLEAGUE_ALREADY_DONE,
        message: "done",
        retryable: false,
      }),
    );
    render(<RecallButton issue={sentIssue("submitted")} />);
    fireEvent.click(screen.getByTestId(ASSIGNER_TEST_ID.recall));
    fireEvent.click(screen.getAllByText(ASSIGNER_KEY.action.recall).at(-1)!);
    const alert = await screen.findByTestId(ASSIGNEE_TEST_ID.error);
    expect(alert.textContent).toBe(`issues.error.${ISSUE_ERROR.ISSUE_COLLEAGUE_ALREADY_DONE}`);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("负责人面板：给了 onRecall 才有收回按钮，点了先收起面板再回调", async () => {
    const onRecall = vi.fn();
    const onCancel = vi.fn();
    const value = { assignee: "self", assigneeThread: "", reviewer: "human", reviewerThread: "" };
    const { unmount } = render(
      <AssigneePanel value={value as never} onConfirm={vi.fn()} groups={["self"]} />,
    );
    openPanel();
    expect(screen.queryByTestId(ASSIGNER_TEST_ID.recall)).toBeNull();
    unmount();

    render(
      <AssigneePanel
        value={value as never}
        onConfirm={vi.fn()}
        onCancel={onCancel}
        groups={["self"]}
        onRecall={onRecall}
      />,
    );
    openPanel();
    fireEvent.click(screen.getByTestId(ASSIGNER_TEST_ID.recall));
    expect(onRecall).toHaveBeenCalledTimes(1);
    await expectPanelClosed();
    expect(onCancel).not.toHaveBeenCalled();
  });
});
