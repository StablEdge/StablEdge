/**
 * Q175-D9：接收方在派任务卡上「接受 / 拒绝」。每一步都调 `issue_colleague_task_action`；
 * 拒绝空着不发请求并提示；失败按码名给人话。详情里的「交回」见 detail/DetailActionBar.test.tsx。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
const openMessage = vi.fn();
vi.mock("../../messages/panel-focus/messagePanelFocusStore", () => ({
  openMessagePanelAt: (...args: unknown[]) => openMessage(...args),
}));

const { CMD } = await import("../../../platform/commands");
const { CommandError } = await import("../../../platform/invoke");
const { installAccountScopeToken, resetAccountScopeForTest } =
  await import("../../../platform/accountScope");
const { useIssuesPageRequestStore } = await import("../issuesPageRequestStore");
const { useIssuesStore } = await import("../issuesStore");
const { issueRecord } = await import("../issueTestFixtures");
const { TaskAssigneeActions } = await import("./TaskAssigneeActions");
const { ASSIGNEE_KEY, ASSIGNEE_TEST_ID, RESTORE_KEY } = await import("./taskActionConstants");

const SHARE = "share-1";
const SCOPE = "scope-1";

function call(action: string, text: string | null) {
  return [
    CMD.ISSUE_COLLEAGUE_TASK_ACTION,
    { input: { shareUuid: SHARE, action, text }, scopeToken: SCOPE },
  ];
}

function assigned(status: string, extra: Record<string, unknown> = {}) {
  return {
    ...issueRecord({ id: "iss-9", assigneeKind: "self" }),
    colleague: {
      shareUuid: SHARE,
      requestId: "req-1",
      role: "assignee",
      assigneeUserUuid: "alice",
      assigneeDisplay: "Alice",
      status,
      statusAt: 1,
      reason: null,
      reasonCode: null,
      suggestUserUuid: null,
      submittedSummary: null,
      ...extra,
    },
  } as ReturnType<typeof issueRecord>;
}

/** 宿主：`lookup` 回 `mapped`（没有映射为 null），其他动作回 `landed`。 */
function hostMapping(
  mapped: ReturnType<typeof issueRecord> | null,
  landed: ReturnType<typeof issueRecord> | null = null,
) {
  invokeCmd.mockImplementation((_cmd: string, args: { input: { action: string } }) =>
    Promise.resolve({ issue: args.input.action === "lookup" ? mapped : landed, task: null }),
  );
}

function actionsSent(): string[] {
  return invokeCmd.mock.calls.map(
    (args: unknown[]) => (args[1] as { input: { action: string } }).input.action,
  );
}

beforeEach(() => {
  invokeCmd.mockReset();
  openMessage.mockReset();
  resetAccountScopeForTest();
  installAccountScopeToken(SCOPE as never);
  useIssuesStore.setState({ issues: [], loaded: false });
  useIssuesPageRequestStore.setState({ request: null, seq: 0 });
});

describe("派任务卡上的接受 / 拒绝", () => {
  it("pending 显示接受、拒绝；点接受调 accept，成功后可去待办", async () => {
    const onChanged = vi.fn();
    invokeCmd.mockResolvedValue({ issue: issueRecord({ id: "iss-new" }), task: null });
    render(
      <TaskAssigneeActions shareUuid={SHARE} status="pending" mine={false} onChanged={onChanged} />,
    );
    expect(screen.getByRole("button", { name: ASSIGNEE_KEY.decline })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: ASSIGNEE_KEY.accept }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(invokeCmd).toHaveBeenCalledWith(...call("accept", null));
  });

  it("accepted 显示「已接受」和「去待办」，去待办打开宿主映射到的那条任务", async () => {
    hostMapping(issueRecord({ id: "iss-9" }));
    render(<TaskAssigneeActions shareUuid={SHARE} status="accepted" mine={false} />);
    expect(screen.getByTestId(ASSIGNEE_TEST_ID.status)).toHaveAttribute("data-status", "accepted");
    expect(screen.queryByRole("button", { name: ASSIGNEE_KEY.accept })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: ASSIGNEE_KEY.openTodo }));
    expect(useIssuesPageRequestStore.getState().request).toEqual({ issueId: "iss-9" });
    expect(invokeCmd).toHaveBeenCalledWith(...call("lookup", null));
  });

  it("自己派出的、或 UB 没回 task 状态的不显示", () => {
    const { container, rerender } = render(
      <TaskAssigneeActions shareUuid={SHARE} status="pending" mine />,
    );
    expect(container).toBeEmptyDOMElement();
    rerender(<TaskAssigneeActions shareUuid={SHARE} status={null} mine={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("拒绝要填原因：空着不发请求并提示；填了带 reason 发出", async () => {
    invokeCmd.mockResolvedValue({ issue: null, task: null });
    render(<TaskAssigneeActions shareUuid={SHARE} status="pending" mine={false} />);
    fireEvent.click(screen.getByRole("button", { name: ASSIGNEE_KEY.decline }));
    fireEvent.click(screen.getByRole("button", { name: ASSIGNEE_KEY.confirmDecline }));
    expect(screen.getByRole("alert")).toHaveAttribute(
      "data-error-key",
      ASSIGNEE_KEY.required.decline,
    );
    expect(invokeCmd).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId(ASSIGNEE_TEST_ID.input), { target: { value: " 排满了 " } });
    fireEvent.click(screen.getByRole("button", { name: ASSIGNEE_KEY.confirmDecline }));
    await waitFor(() => expect(invokeCmd).toHaveBeenCalledWith(...call("decline", "排满了")));
  });

  it("UB 拒绝时按码名给人话", async () => {
    invokeCmd.mockRejectedValue(
      new CommandError({ code: "SHARE_TASK_STATE_INVALID", message: "x", retryable: false }),
    );
    render(<TaskAssigneeActions shareUuid={SHARE} status="pending" mine={false} />);
    fireEvent.click(screen.getByRole("button", { name: ASSIGNEE_KEY.accept }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveAttribute(
        "data-error-key",
        "issues.colleague.error.SHARE_TASK_STATE_INVALID",
      ),
    );
  });
});

describe("按宿主映射决定去待办 / 补建待办", () => {
  it("accepted 且宿主说没有映射时显示「补建待办」，点了只调 repair、不调 accept", async () => {
    hostMapping(null, issueRecord({ id: "iss-restored" }));
    const onChanged = vi.fn();
    render(
      <TaskAssigneeActions
        shareUuid={SHARE}
        status="accepted"
        mine={false}
        onChanged={onChanged}
      />,
    );
    expect(screen.queryByRole("button", { name: ASSIGNEE_KEY.accept })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: ASSIGNEE_KEY.repair }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(actionsSent()).toEqual(["lookup", "repair"]);
    fireEvent.click(await screen.findByRole("button", { name: ASSIGNEE_KEY.openTodo }));
    expect(useIssuesPageRequestStore.getState().request).toEqual({ issueId: "iss-restored" });
  });

  it("任务已结束、不在前端任务列表里，但宿主映射还在：仍显示「去待办」、不显示补建", async () => {
    useIssuesStore.setState({ issues: [], loaded: true });
    hostMapping(issueRecord({ id: "iss-ended", state: "done" } as never));
    render(<TaskAssigneeActions shareUuid={SHARE} status="accepted" mine={false} />);
    fireEvent.click(await screen.findByRole("button", { name: ASSIGNEE_KEY.openTodo }));
    expect(useIssuesPageRequestStore.getState().request).toEqual({ issueId: "iss-ended" });
    expect(screen.queryByRole("button", { name: ASSIGNEE_KEY.repair })).toBeNull();
  });

  it("没有映射、UB 不是 accepted（已交回 / 已通过）：只有状态标签，去待办、补建都不显示", async () => {
    hostMapping(null);
    for (const status of ["submitted", "approved"]) {
      const { unmount } = render(
        <TaskAssigneeActions shareUuid={SHARE} status={status} mine={false} />,
      );
      await waitFor(() => expect(actionsSent()).toContain("lookup"));
      expect(screen.getByTestId(ASSIGNEE_TEST_ID.status)).toHaveAttribute("data-status", status);
      expect(screen.queryByRole("button", { name: ASSIGNEE_KEY.repair })).toBeNull();
      expect(screen.queryByRole("button", { name: ASSIGNEE_KEY.openTodo })).toBeNull();
      unmount();
    }
  });

  it("宿主还没回映射时两个按钮都不显示，不读前端任务列表", () => {
    useIssuesStore.setState({ issues: [assigned("accepted")], loaded: true });
    invokeCmd.mockReturnValue(new Promise(() => {}));
    render(<TaskAssigneeActions shareUuid={SHARE} status="accepted" mine={false} />);
    expect(screen.queryByRole("button", { name: ASSIGNEE_KEY.repair })).toBeNull();
    expect(screen.queryByRole("button", { name: ASSIGNEE_KEY.openTodo })).toBeNull();
  });
});

/** 宿主 `lookup` 回「本机已删除」（Q261 墓碑）。 */
function hostDeleted(restorable: boolean) {
  invokeCmd.mockResolvedValue({
    issue: issueRecord({ id: "iss-dead" }),
    task: null,
    mapping: { state: "deleted", issue_id: "iss-dead", restorable },
  });
}

describe("本机待办已删除时的「去恢复」（Q242×Q261）", () => {
  it("deleted 且可恢复（接收方在途也一样）：显示提示与「去恢复」，点击调 restore(issueId)", async () => {
    const restore = vi.fn().mockResolvedValue(undefined);
    useIssuesStore.setState({ restore });
    hostDeleted(true);
    const onChanged = vi.fn();
    render(
      <TaskAssigneeActions
        shareUuid={SHARE}
        status="accepted"
        mine={false}
        onChanged={onChanged}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: RESTORE_KEY.restore }));
    expect(screen.getByTestId(ASSIGNEE_TEST_ID.deletedHint)).toHaveTextContent(
      RESTORE_KEY.deletedHint,
    );
    await waitFor(() => expect(restore).toHaveBeenCalledWith("iss-dead"));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: ASSIGNEE_KEY.openTodo })).toBeNull();
  });

  it("非 deleted（映射正常 / 没有映射）或宿主说不可恢复时不显示「去恢复」", async () => {
    hostMapping(issueRecord({ id: "iss-9" }));
    const first = render(<TaskAssigneeActions shareUuid={SHARE} status="accepted" mine={false} />);
    await screen.findByRole("button", { name: ASSIGNEE_KEY.openTodo });
    expect(screen.queryByRole("button", { name: RESTORE_KEY.restore })).toBeNull();
    first.unmount();
    hostMapping(null);
    const second = render(<TaskAssigneeActions shareUuid={SHARE} status="accepted" mine={false} />);
    await screen.findByRole("button", { name: ASSIGNEE_KEY.repair });
    expect(screen.queryByRole("button", { name: RESTORE_KEY.restore })).toBeNull();
    second.unmount();
    hostDeleted(false);
    render(<TaskAssigneeActions shareUuid={SHARE} status="accepted" mine={false} />);
    await screen.findByTestId(ASSIGNEE_TEST_ID.deletedHint);
    expect(screen.queryByRole("button", { name: RESTORE_KEY.restore })).toBeNull();
  });
});
