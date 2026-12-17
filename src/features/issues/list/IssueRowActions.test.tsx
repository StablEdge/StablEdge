import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CMD } from "../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));

import type { IssueRecord } from "../../../generated/commands";
import { initI18n } from "../../../i18n";
import { installAccountScopeToken, resetAccountScopeForTest } from "../../../platform/accountScope";
import { CommandError } from "../../../platform/invoke";
import type { AssigneeValue } from "../assigneeValue";
import { rowReassignInput } from "../colleague/reassignInput";
import { intakeItem } from "../intake/intakeTestFixtures";
import { issueRecord } from "../issueTestFixtures";
import { useIssuesStore } from "../issuesStore";
import { intakeRow, issueRow } from "./groupRows";
import { IssueRowActions } from "./IssueRowActions";

const FAILED = issueRecord({ id: "f", status: "delivery_failed" });
const MINE = issueRecord({
  id: "me",
  status: "idle",
  assigneeKind: "self",
  assigneeThreadId: null,
});
const ESCALATED = issueRecord({ id: "p", status: "awaiting_review", escalationTier: "push_pr" });

function callOf(cmd: string) {
  return invokeCmd.mock.calls.find(([name]) => name === cmd);
}

const RESELECT = "没能派给同事，任务仍在你名下，请重新选择同事";
const ALREADY_ASSIGNED = "这条任务已经派给同事了，要改派请先撤回";
const TOKEN = {
  authTenantId: "t",
  principalKey: "p",
  storageTenantKey: "st",
  storageUserKey: "su",
  generation: 1,
};

/** 行内负责人插槽里选一位同事；`error` 非空时回调直接抛它，否则用给的回调。返回行尾的错误提示。 */
async function pickColleagueFailing(
  error: unknown,
  onAssigneeChange?: (issue: IssueRecord, next: AssigneeValue) => Promise<void>,
): Promise<HTMLElement> {
  const change =
    onAssigneeChange ??
    (async () => {
      throw error;
    });
  render(
    <IssueRowActions
      row={issueRow(issueRecord())}
      onOpen={vi.fn()}
      renderAssignee={(props) => (
        <button
          type="button"
          onClick={() =>
            props.onChange({ ...props.value, colleague: { userUuid: "u-1", display: "王五" } })
          }
        >
          pick-colleague
        </button>
      )}
      onAssigneeChange={change}
    />,
  );
  fireEvent.click(screen.getByText("pick-colleague"));
  return screen.findByRole("alert");
}

describe("IssueRowActions", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_LIST) return [];
      if (cmd === CMD.ISSUE_INBOX) return { items: [], count: 0 };
      return FAILED;
    });
    useIssuesStore.setState(useIssuesStore.getInitialState(), true);
  });

  it("没送到：「重试派发」就地调用重试命令", async () => {
    render(<IssueRowActions row={issueRow(FAILED)} onOpen={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /issues\.list\.action\.retry|重试派发/ }));
    await waitFor(() => expect(callOf(CMD.ISSUE_DELIVERY_RETRY)).toBeTruthy());
    expect(callOf(CMD.ISSUE_DELIVERY_RETRY)?.[1]).toMatchObject({ id: "f" });
  });

  it("本人负责：「完成」按已完成关闭", async () => {
    render(<IssueRowActions row={issueRow(MINE)} onOpen={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /issues\.list\.action\.complete|完成/ }));
    await waitFor(() => expect(callOf(CMD.ISSUE_CLOSE)).toBeTruthy());
    expect(callOf(CMD.ISSUE_CLOSE)?.[1]).toMatchObject({ id: "me", outcome: "completed" });
  });

  it("越档：「批准」打开详情，「不批准」就地拒绝", async () => {
    const onOpen = vi.fn();
    const row = issueRow(ESCALATED);
    render(<IssueRowActions row={row} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole("button", { name: /issues\.list\.action\.approve|批准/ }));
    expect(onOpen).toHaveBeenCalledWith(row);
    expect(callOf(CMD.ISSUE_ESCALATION_DECIDE)).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: /issues\.list\.action\.deny|不批准/ }));
    await waitFor(() =>
      expect(callOf(CMD.ISSUE_ESCALATION_DECIDE)?.[1]).toMatchObject({
        id: "p",
        approve: false,
      }),
    );
  });

  it("待接入：接入 / 拒绝都打开详情（要选交给谁、写原因）", () => {
    const onOpen = vi.fn();
    const row = intakeRow(intakeItem());
    render(<IssueRowActions row={row} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole("button", { name: /issues\.list\.action\.reject|拒绝/ }));
    expect(onOpen).toHaveBeenCalledWith(row);
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("命令失败时在行尾显示错误", async () => {
    invokeCmd.mockRejectedValueOnce(new Error("boom"));
    render(<IssueRowActions row={issueRow(FAILED)} onOpen={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /issues\.list\.action\.retry|重试派发/ }));
    expect(await screen.findByRole("alert")).toBeTruthy();
  });

  it("「完成」失败时照旧按任务错误出文案，不出现「没能派给同事」", async () => {
    await initI18n("zh-CN");
    invokeCmd.mockRejectedValueOnce(
      new CommandError({ code: "ISSUE_STATE", message: "bad state", retryable: false }),
    );
    render(<IssueRowActions row={issueRow(MINE)} onOpen={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /完成/ }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("任务当前的状态不允许这个操作");
    expect(alert.textContent).not.toMatch(/没能派给同事/);
  });

  it("行内改派给同事失败（默认一档）：提示重新选择同事，悬停也不露技术原因", async () => {
    await initI18n("zh-CN");
    const alert = await pickColleagueFailing(
      new CommandError({ code: "SHARE_CONTENT_INVALID", message: "req_x", retryable: false }),
    );
    expect(alert.textContent).toBe(RESELECT);
    expect(alert.getAttribute("title")).not.toMatch(/req_x/);
  });

  // 行内遇到同事分享错误码 5628 的用例见 IssueRowActions.share.test.tsx。

  it.each([
    ["有 share_uuid", { key: "s-in-flight" }, ALREADY_ASSIGNED],
    ["没有 details", undefined, RESELECT],
    ["key 为空串", { key: "" }, RESELECT],
  ])("行内改派遇到 IN_FLIGHT（%s）", async (_label, details, expected) => {
    await initI18n("zh-CN");
    const alert = await pickColleagueFailing(
      new CommandError({
        code: "ISSUE_COLLEAGUE_IN_FLIGHT",
        message: "in flight",
        retryable: false,
        details,
      }),
    );
    expect(alert.textContent).toBe(expected);
  });

  it("改负责人入口（store.reassign → issue_reassign）回 IN_FLIGHT 带 share_uuid：提示先撤回", async () => {
    await initI18n("zh-CN");
    resetAccountScopeForTest();
    installAccountScopeToken(TOKEN);
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_REASSIGN) {
        throw new CommandError({
          code: "ISSUE_COLLEAGUE_IN_FLIGHT",
          message: "这条任务还有在途的派任务，先取消它",
          retryable: false,
          details: { key: "s-in-flight" },
        });
      }
      return [];
    });
    const alert = await pickColleagueFailing(null, (issue, next) =>
      useIssuesStore.getState().reassign(issue.id, rowReassignInput(issue, next)),
    );
    expect(callOf(CMD.ISSUE_REASSIGN)?.[1]).toMatchObject({
      input: { kind: "colleague", colleagueUserUuid: "u-1" },
    });
    expect(alert.textContent).toBe(ALREADY_ASSIGNED);
  });

  it("进行中且没有插槽时什么都不画，不留空入口", () => {
    const { container } = render(
      <IssueRowActions row={issueRow(issueRecord())} onOpen={vi.fn()} />,
    );
    expect(container.innerHTML).toBe("");
  });

  it("只给插槽不给回调时也不画负责人 / 截止", () => {
    const renderAssignee = vi.fn(() => <span>assignee</span>);
    const { container } = render(
      <IssueRowActions
        row={issueRow(issueRecord())}
        onOpen={vi.fn()}
        renderAssignee={renderAssignee}
      />,
    );
    expect(renderAssignee).not.toHaveBeenCalled();
    expect(container.innerHTML).toBe("");
  });

  it("给了插槽和回调时按 D2 弹出层的 props 渲染，改动交给回调", async () => {
    const onAssigneeChange = vi.fn(async () => undefined);
    const onDueChange = vi.fn(async () => undefined);
    const issue = issueRecord({ dueAt: 10 });
    render(
      <IssueRowActions
        row={issueRow(issue)}
        onOpen={vi.fn()}
        renderAssignee={(props) => (
          <button
            type="button"
            onClick={() => props.onChange({ ...props.value, assignee: "self" })}
          >
            {`assignee:${props.value.assigneeThread}:${String(props.withReviewer)}`}
          </button>
        )}
        onAssigneeChange={onAssigneeChange}
        renderDue={(props) => (
          <button type="button" onClick={() => props.onChange(null)}>
            {`due:${String(props.value)}`}
          </button>
        )}
        onDueChange={onDueChange}
      />,
    );
    fireEvent.click(screen.getByText("assignee:thread-exec:false"));
    fireEvent.click(screen.getByText("due:10"));
    await waitFor(() => expect(onDueChange).toHaveBeenCalledWith(issue, null));
    expect(onAssigneeChange).toHaveBeenCalledWith(
      issue,
      expect.objectContaining({ assignee: "self" }),
    );
  });
});
