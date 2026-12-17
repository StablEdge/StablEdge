import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { CMD } from "../../platform/commands";

// 删除二次确认开关：默认打开，个别用例关掉验证「直接删、不弹窗」。
const deleteFlags = vi.hoisted(() => ({ confirm: true }));
vi.mock("./todoDeleteConstants", () => ({
  get TODO_DELETE_CONFIRM_ENABLED() {
    return deleteFlags.confirm;
  },
}));

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope-token",
}));

import type { IssueDetail } from "../../generated/commands";
import { IssueTodoActions } from "./IssueTodoActions";
import { issueRecord } from "./issueTestFixtures";
import { useIssuesStore } from "./issuesStore";
import { todoInfoOf, type IssueTodoInfoLocal } from "./todoInfo";

const LIVE: IssueTodoInfoLocal = {
  deleted: false,
  private: false,
  unsynced: false,
  deletable: true,
  restorable: true,
  deleteBlock: null,
  revoked: false,
  readOnly: false,
};
/** 详情里的按钮叫「删除待办」，确认框里的确认按钮叫「删除」；这条正则两个都能匹配。 */
const DELETE_LABEL = /issues\.action\.delete|删除/;
const DELETE_TODO_LABEL = /^(issues\.action\.deleteTodo|删除待办)$/;
const CANCEL_LABEL = /issues\.action\.cancel|取消/;
const CONFIRM_BODY = /issues\.todoDelete\.body|删除后会结束这条待办并同步到其他设备/;

/** 点详情里的「删除」；弹了确认框就在框里点「删除」确认。 */
function clickDeleteAndConfirm() {
  fireEvent.click(screen.getByRole("button", { name: DELETE_LABEL }));
  const dialog = screen.queryByRole("dialog");
  if (dialog) fireEvent.click(within(dialog).getByRole("button", { name: DELETE_LABEL }));
}
const RESTORE_LABEL = /issues\.action\.restore|恢复待办/;

function detailWith(todo: unknown): IssueDetail {
  const base: IssueDetail = { issue: issueRecord(), links: [], history: [], mandate: null };
  return { ...base, todo } as IssueDetail;
}

describe("todoInfoOf", () => {
  it("旧宿主不带 todo 或形状不对时为 null", () => {
    expect(todoInfoOf(detailWith(undefined))).toBeNull();
    expect(todoInfoOf(detailWith({ deleted: "yes" }))).toBeNull();
    expect(todoInfoOf(detailWith(LIVE))).toEqual(LIVE);
  });

  it("旧宿主不带 restorable 时按 deletable，带了就各看各的", () => {
    const { restorable: _omit, ...legacy } = LIVE;
    expect(todoInfoOf(detailWith({ ...legacy, deletable: false }))?.restorable).toBe(false);
    expect(todoInfoOf(detailWith(legacy))?.restorable).toBe(true);
    const inFlight = { ...LIVE, deletable: false, restorable: true };
    expect(todoInfoOf(detailWith(inFlight))).toEqual(inFlight);
  });

  it("deleteBlock 只认 assignee / assigner，其他值或不带为 null", () => {
    const blocked = { ...LIVE, deletable: false, deleteBlock: "assigner" };
    expect(todoInfoOf(detailWith(blocked))?.deleteBlock).toBe("assigner");
    expect(todoInfoOf(detailWith({ ...blocked, deleteBlock: "x" }))?.deleteBlock).toBeNull();
    const { deleteBlock: _omit, ...legacy } = LIVE;
    expect(todoInfoOf(detailWith(legacy))?.deleteBlock).toBeNull();
  });

  it("revoked / readOnly 由宿主下发，旧宿主不带或类型不对时为 false", () => {
    const flagged = { ...LIVE, revoked: true, readOnly: true };
    expect(todoInfoOf(detailWith(flagged))).toEqual(flagged);
    const { revoked: _r, readOnly: _o, ...legacy } = LIVE;
    expect(todoInfoOf(detailWith(legacy))).toEqual(LIVE);
    const wrong = todoInfoOf(detailWith({ ...LIVE, revoked: "yes", readOnly: 1 }));
    expect(wrong?.revoked).toBe(false);
    expect(wrong?.readOnly).toBe(false);
  });
});

function renderActions(
  todo: IssueTodoInfoLocal,
  handlers: Partial<Record<"onDelete" | "onRestore" | "onTogglePrivate", () => void>> = {},
) {
  return render(
    <IssueTodoActions
      todo={todo}
      busy={false}
      onDelete={handlers.onDelete ?? vi.fn()}
      onRestore={handlers.onRestore ?? vi.fn()}
      onTogglePrivate={handlers.onTogglePrivate ?? vi.fn()}
    />,
  );
}

describe("IssueTodoActions", () => {
  beforeEach(() => {
    deleteFlags.confirm = true;
  });

  it("本人未删除的待办显示删除，确认后才回调", () => {
    const onDelete = vi.fn();
    renderActions(LIVE, { onDelete });
    expect(screen.queryByRole("button", { name: RESTORE_LABEL })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: DELETE_TODO_LABEL }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(CONFIRM_BODY)).toBeTruthy();
    expect(onDelete).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: DELETE_LABEL }));
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("单条删除：确认框里点取消不删", () => {
    const onDelete = vi.fn();
    renderActions(LIVE, { onDelete });
    fireEvent.click(screen.getByRole("button", { name: DELETE_LABEL }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: CANCEL_LABEL }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("开关关闭时点删除直接删、不弹窗", () => {
    deleteFlags.confirm = false;
    const onDelete = vi.fn();
    renderActions(LIVE, { onDelete });
    fireEvent.click(screen.getByRole("button", { name: DELETE_LABEL }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  // 批量删除：待办列表没有多选 / 批量删除入口（删除只在详情 IssueTodoActions 一处），不写。

  it("已删除显示提示与恢复，未同步显示标记", () => {
    const onRestore = vi.fn();
    const todo = { ...LIVE, deleted: true, unsynced: true };
    renderActions(todo, { onRestore });
    expect(screen.queryByRole("button", { name: DELETE_LABEL })).toBeNull();
    expect(screen.getByTestId("issue-todo-unsynced")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: RESTORE_LABEL }));
    expect(onRestore).toHaveBeenCalledTimes(1);
  });

  it("不是本人的待办不显示删除 / 恢复，私密仍可切换", () => {
    const onTogglePrivate = vi.fn();
    renderActions({ ...LIVE, deletable: false, restorable: false }, { onTogglePrivate });
    expect(screen.queryByRole("button")).toBeNull();
    const toggle = screen.getByRole("checkbox");
    expect((toggle as HTMLInputElement).checked).toBe(false);
    fireEvent.click(toggle);
    expect(onTogglePrivate).toHaveBeenCalledTimes(1);
  });

  it("接收方在途：未删除时不显示删除，已删除时照样给恢复", () => {
    const inFlight: IssueTodoInfoLocal = { ...LIVE, deletable: false, deleteBlock: "assignee" };
    const { unmount } = renderActions(inFlight);
    expect(screen.queryByRole("button", { name: DELETE_LABEL })).toBeNull();
    // 不能删时整个按钮不出现，而不是置灰：这一行只剩私密开关。
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("checkbox")).toBeTruthy();
    unmount();
    const onRestore = vi.fn();
    renderActions({ ...inFlight, deleted: true }, { onRestore });
    fireEvent.click(screen.getByRole("button", { name: RESTORE_LABEL }));
    expect(onRestore).toHaveBeenCalledTimes(1);
  });

  // 宿主按派任务状态算好 deletable / deleteBlock：进行中挡住（不显示删除）；撤回 / gone 与终态都不挡。
  const CASES = [
    ["进行中", false, true],
    ["撤回或 gone 后", true, false],
    ["终态后", true, false],
  ] as const;
  for (const role of ["assignee", "assigner"] as const) {
    for (const [label, deletable, blocked] of CASES) {
      it(`${role} ${label}：删除${deletable ? "可点" : "不显示"}`, () => {
        const onDelete = vi.fn();
        const raw = { ...LIVE, deletable, ...(blocked ? { deleteBlock: role } : {}) };
        const todo = todoInfoOf(detailWith(raw));
        if (!todo) throw new Error("todo info missing");
        renderActions(todo, { onDelete });
        const button = screen.queryByRole("button", { name: DELETE_TODO_LABEL });
        if (!deletable) {
          expect(button).toBeNull();
          expect(onDelete).not.toHaveBeenCalled();
          return;
        }
        expect((button as HTMLButtonElement).disabled).toBe(false);
        expect((button as HTMLButtonElement).title).toBe("");
        clickDeleteAndConfirm();
        expect(onDelete).toHaveBeenCalledTimes(1);
      });
    }
  }
});

describe("issuesStore 删除 / 恢复", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_LIST) return [];
      if (cmd === CMD.ISSUE_INBOX) return { items: [], count: 0 };
      return issueRecord();
    });
    useIssuesStore.setState(useIssuesStore.getInitialState(), true);
  });

  it("remove / restore 调对应命令并带作用域令牌", async () => {
    await useIssuesStore.getState().remove("iss-1");
    await useIssuesStore.getState().restore("iss-1");
    await useIssuesStore.getState().setPrivate("iss-1", true);
    const names: string[] = [CMD.ISSUE_DELETE, CMD.ISSUE_RESTORE, CMD.ISSUE_SET_PRIVATE];
    const writes = invokeCmd.mock.calls.filter(([cmd]) => names.includes(cmd as string));
    expect(writes).toEqual([
      [CMD.ISSUE_DELETE, { id: "iss-1", scopeToken: "scope-token" }],
      [CMD.ISSUE_RESTORE, { id: "iss-1", scopeToken: "scope-token" }],
      [CMD.ISSUE_SET_PRIVATE, { id: "iss-1", isPrivate: true, scopeToken: "scope-token" }],
    ]);
  });
});
