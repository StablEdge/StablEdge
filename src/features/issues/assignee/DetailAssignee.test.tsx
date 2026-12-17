/**
 * 详情右栏的「负责」：所有未结束的任务都能在这里改负责人（交给 Agent 的入口），
 * 同事派给我的任务不给「同事」组并带一句说明；已结束、只读的只显示不能改。
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// 「工作区 · 模型」那行要看插值，带 workspace 的调用把两个值拼进去，其余只回 key。
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && "workspace" in opts ? `${key}:${String(opts.workspace)}|${String(opts.model)}` : key,
  }),
}));

import type { IssueDetail, IssueRecord, WorkspaceStateResponse } from "../../../generated/commands";
import { useChatStore } from "../../../stores/chatStore";
import { useModelStore } from "../../../stores/modelStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import type { AssigneeValue } from "../assigneeValue";
import { issueRecord } from "../issueTestFixtures";
import { useIssuesStore } from "../issuesStore";
import {
  KIND_NAME,
  assigneeChip as chip,
  cancelPanel,
  confirmPanel,
  expectPanelClosed,
  kindNames,
  openPanel,
  pickAndConfirm,
  pickKind,
} from "./assigneePanelTestKit";
import { DetailAssignee } from "./DetailAssignee";
import {
  DETAIL_ASSIGNEE_RECEIVED_HINT_KEY,
  assigneeEditable,
  isSameAssignee,
  showsReceivedHint,
} from "./detailAssigneeLogic";

const reassign = vi.fn(async () => undefined);

const SELF_TODO = issueRecord({
  id: "self-todo",
  assigneeKind: "self",
  assigneeThreadId: null,
  status: "idle",
  activity: "idle",
});
const AGENT_RUNNING = issueRecord({ id: "agent", assigneeThreadId: "t-doc" });
const ENDED = issueRecord({ id: "ended", status: "ended", phase: "ended", endedAt: 5 });

function colleagueInfo(role: string, status: string) {
  return {
    shareUuid: "share-1",
    requestId: "req-1",
    role,
    assigneeUserUuid: "bob",
    assigneeDisplay: "Bob",
    status,
    statusAt: 1,
    reason: null,
    reasonCode: null,
    suggestUserUuid: null,
    submittedSummary: null,
    startedAt: null,
  };
}

/** 同事派给我、我本人负责的任务。 */
const RECEIVED = {
  ...SELF_TODO,
  id: "received",
  colleague: colleagueInfo("assignee", "accepted"),
} as IssueRecord;

/** 我派给同事的任务（负责人是同事）。 */
function sentTo(status: string): IssueRecord {
  return {
    ...SELF_TODO,
    id: "sent",
    assigneeKind: "colleague",
    colleague: colleagueInfo("assigner", status),
  } as unknown as IssueRecord;
}

function detailOf(issue: IssueRecord, todo?: Record<string, unknown>): IssueDetail {
  return { issue, links: [], history: [], mandate: null, ...(todo ? { todo } : {}) } as IssueDetail;
}

const READ_ONLY_TODO = {
  deleted: false,
  private: false,
  unsynced: false,
  deletable: true,
  readOnly: true,
};

function pick(overrides: Partial<AssigneeValue>): AssigneeValue {
  return {
    assignee: "self",
    assigneeThread: "",
    reviewer: "human",
    reviewerThread: "",
    ...overrides,
  };
}

const WORKSPACE_STATE = {
  active_workspace: null,
  workspaces: [{ uuid: "ws-desk", name: "桌面端" }],
} as unknown as WorkspaceStateResponse;

const PLACEMENT_KEY = "issues.assigneePanel.placement";

beforeEach(() => {
  reassign.mockReset();
  reassign.mockResolvedValue(undefined);
  useIssuesStore.setState({ reassign });
  useChatStore.setState({
    threads: [
      { id: "t-doc", title: "文档助手", updatedAt: 2, workspaceUuid: "ws-desk" },
      { id: "t-dev", title: "桌面端专员", updatedAt: 1 },
    ],
  } as never);
  useWorkspaceStore.setState({ state: WORKSPACE_STATE });
  useModelStore.setState({
    models: [{ key: "m-fast", label: "fast", displayName: "快速模型" }],
    selectedModelKey: "m-fast",
    modelByThread: {},
  });
});

describe("详情「负责」的判断", () => {
  it("未结束、没停止、不是只读的才能改", () => {
    expect(assigneeEditable(SELF_TODO, false)).toBe(true);
    expect(assigneeEditable(SELF_TODO, true)).toBe(false);
    expect(assigneeEditable(ENDED, false)).toBe(false);
    expect(assigneeEditable({ ...SELF_TODO, stopped: true }, false)).toBe(false);
  });

  it("选的还是现在这位：本人再选本人、同一条对话再选一次", () => {
    expect(isSameAssignee(SELF_TODO, pick({}))).toBe(true);
    expect(isSameAssignee(SELF_TODO, pick({ assignee: "newThread" }))).toBe(false);
    const same = pick({ assignee: "existingThread", assigneeThread: "t-doc" });
    expect(isSameAssignee(AGENT_RUNNING, same)).toBe(true);
    expect(isSameAssignee(AGENT_RUNNING, { ...same, assigneeThread: "t-dev" })).toBe(false);
    expect(isSameAssignee(AGENT_RUNNING, pick({}))).toBe(false);
  });

  it("同一位同事：派任务还在途才算同一位，已到终态再选是重新派出", () => {
    const bob = { colleague: { userUuid: "bob", display: "Bob" } };
    expect(isSameAssignee(sentTo("accepted"), pick(bob))).toBe(true);
    expect(isSameAssignee(sentTo("gone"), pick(bob))).toBe(false);
    expect(
      isSameAssignee(sentTo("accepted"), pick({ colleague: { userUuid: "amy", display: "Amy" } })),
    ).toBe(false);
    // 从同事改回自己、从自己派给同事，都不是同一位。
    expect(isSameAssignee(sentTo("accepted"), pick({}))).toBe(false);
    expect(isSameAssignee(SELF_TODO, pick(bob))).toBe(false);
  });

  it("说明只给同事派给我、还能改负责人的任务", () => {
    expect(showsReceivedHint(RECEIVED, true)).toBe(true);
    expect(showsReceivedHint(RECEIVED, false)).toBe(false);
    expect(showsReceivedHint(SELF_TODO, true)).toBe(false);
    expect(showsReceivedHint(sentTo("accepted"), true)).toBe(false);
  });
});

describe("DetailAssignee", () => {
  it("行标题由右栏人员组给：自己不出「负责人」标题，chip 里也不重复键名", () => {
    render(<DetailAssignee detail={detailOf(SELF_TODO)} />);
    expect(screen.queryByText("issues.assigneePanel.title")).toBeNull();
    expect(chip().textContent).not.toContain("issues.assigneePop.assignee");
  });

  it("本人任务：点开选「新对话」、按确定就交给 Agent", async () => {
    render(<DetailAssignee detail={detailOf(SELF_TODO)} />);
    expect(chip().textContent).toContain("issues.assignee.self");
    expect(screen.queryByText(DETAIL_ASSIGNEE_RECEIVED_HINT_KEY)).toBeNull();
    pickAndConfirm("newThread");
    await waitFor(() => expect(reassign).toHaveBeenCalledTimes(1));
    expect(reassign).toHaveBeenCalledWith(
      "self-todo",
      expect.objectContaining({
        kind: "agent",
        assigneeThreadId: null,
        workspaceUuid: null,
        modelKey: null,
      }),
    );
  });

  it("只选不确定：不调命令", async () => {
    render(<DetailAssignee detail={detailOf(SELF_TODO)} />);
    const root = openPanel();
    pickKind(root, "newThread");
    cancelPanel(root);
    await expectPanelClosed();
    expect(reassign).not.toHaveBeenCalled();
  });

  it("同事派给我的任务：有说明、没有「同事」，选已有对话就交给那个 Agent", async () => {
    render(<DetailAssignee detail={detailOf(RECEIVED)} />);
    expect(screen.getByText(DETAIL_ASSIGNEE_RECEIVED_HINT_KEY)).toBeInTheDocument();
    const root = openPanel();
    expect(kindNames(root)).toEqual([
      "issues.assignee.self",
      "issues.assigneePanel.kind.newThread",
      "issues.assigneePanel.kind.existingThread",
    ]);
    expect(within(root).queryByRole("radio", { name: KIND_NAME.colleague })).toBeNull();
    pickKind(root, "existingThread");
    // 没有当前工作区时只展开第一组；这条对话不在已登记工作区里，先展开「未归入工作区」。
    expect(within(root).queryByRole("option", { name: /桌面端专员/ })).toBeNull();
    fireEvent.click(
      within(root).getByRole("button", { name: /issues\.assigneePanel\.unassignedGroup/ }),
    );
    fireEvent.click(within(root).getByRole("option", { name: /桌面端专员/ }));
    confirmPanel(root);
    await waitFor(() => expect(reassign).toHaveBeenCalledTimes(1));
    expect(reassign).toHaveBeenCalledWith(
      "received",
      expect.objectContaining({ kind: "agent", assigneeThreadId: "t-dev", reviewerKind: "human" }),
    );
  });

  it("选的还是现在这位：不调命令", async () => {
    render(<DetailAssignee detail={detailOf(SELF_TODO)} />);
    pickAndConfirm("self");
    await expectPanelClosed();
    expect(reassign).not.toHaveBeenCalled();
  });

  it("负责的是已有对话：下面一行写它所在的工作区和模型", () => {
    useModelStore.setState({ modelByThread: { "t-doc": "m-fast" } });
    render(<DetailAssignee detail={detailOf(AGENT_RUNNING)} />);
    expect(screen.getByTestId("assignee-placement").textContent).toBe(
      `${PLACEMENT_KEY}:桌面端|快速模型`,
    );
  });

  it("对话不在已登记工作区、模型不认识：写「未归入工作区」「默认模型」", () => {
    useModelStore.setState({ modelByThread: { "t-dev": "m-gone" } });
    const issue = issueRecord({ id: "agent-dev", assigneeThreadId: "t-dev" });
    render(<DetailAssignee detail={detailOf(issue)} />);
    expect(screen.getByTestId("assignee-placement").textContent).toBe(
      `${PLACEMENT_KEY}:issues.assigneePanel.unassignedGroup|issues.assigneePanel.defaultModel`,
    );
  });

  it("负责的是本人：没有工作区 · 模型那行", () => {
    render(<DetailAssignee detail={detailOf(SELF_TODO)} />);
    expect(screen.queryByTestId("assignee-placement")).toBeNull();
  });

  it("已结束、执行区只读的任务：只显示负责人，不能改，也不出说明", () => {
    const { unmount } = render(<DetailAssignee detail={detailOf(ENDED)} />);
    expect(chip().disabled).toBe(true);
    unmount();
    render(<DetailAssignee detail={detailOf(RECEIVED, READ_ONLY_TODO)} />);
    expect(chip().disabled).toBe(true);
    expect(screen.queryByText(DETAIL_ASSIGNEE_RECEIVED_HINT_KEY)).toBeNull();
  });

  it("改派失败：在下面给出原因，负责人不变", async () => {
    reassign.mockRejectedValueOnce(new Error("boom"));
    render(<DetailAssignee detail={detailOf(SELF_TODO)} />);
    pickAndConfirm("newThread");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("issues.error.generic");
    expect(chip().textContent).toContain("issues.assignee.self");
    expect(chip().disabled).toBe(false);
  });
});
