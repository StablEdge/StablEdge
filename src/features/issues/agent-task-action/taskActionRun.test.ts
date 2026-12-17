import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskActionSpec } from "../../../entities/chat/taskActionConfirmKind";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(async (_cmd: string, _args: unknown) => ({ issue: { id: "i-new" } })),
  acceptTodo: vi.fn(async (_todo: unknown, _thread: string | null, _opts: unknown) => {}),
  reassign: vi.fn(async (_id: string, _input: unknown) => {}),
  review: vi.fn(async (_id: string, _accept: boolean, _reason: string) => {}),
  issuesRefresh: vi.fn(async () => {}),
  intakeAccept: vi.fn(async (_id: string, _input: unknown) => ({})),
  intakeReject: vi.fn(async (_id: string, _reason: string) => ({})),
  intakeRefresh: vi.fn(async () => {}),
  offersRefresh: vi.fn(async () => {}),
  resolve: vi.fn(async (_shareUuid: string) => {}),
  shareReply: vi.fn(async (_reply: unknown) => {}),
  state: {
    offers: [] as { shareUuid: string }[],
    intakes: [] as { id: string; state: string; agent: unknown; capTier: string }[],
    issues: [] as unknown[],
  },
}));

vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: mocks.invokeCmd,
}));
vi.mock("../../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope" }));
vi.mock("../../chat/example-prompts/todoAccept", () => ({
  acceptTodo: mocks.acceptTodo,
  TodoAcceptedWithoutIssueError: class extends Error {},
}));
vi.mock("../colleague/pendingOffersStore", () => ({
  usePendingOffersStore: {
    getState: () => ({
      offers: mocks.state.offers,
      refresh: mocks.offersRefresh,
      resolve: mocks.resolve,
    }),
  },
}));
vi.mock("../intake/intakeStore", () => ({
  useIntakeStore: {
    getState: () => ({
      listing: { items: mocks.state.intakes },
      refresh: mocks.intakeRefresh,
      accept: mocks.intakeAccept,
      reject: mocks.intakeReject,
    }),
  },
}));
vi.mock("../issuesStore", () => ({
  useIssuesStore: {
    getState: () => ({
      issues: mocks.state.issues,
      refresh: mocks.issuesRefresh,
      reassign: mocks.reassign,
      review: mocks.review,
    }),
  },
}));
// 留言经同事分享登记点发出；发不出时回执里记报错自带的码（取码规则归登记点，这里不测）。
vi.mock("../../../flavor/teamShare", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../flavor/teamShare")>();
  return {
    TEAM_SHARE: {
      ...actual.TEAM_SHARE,
      sendReply: mocks.shareReply,
      errorCodeOf: (error: unknown) => String((error as { code?: unknown }).code ?? ""),
    },
  };
});
vi.mock("../colleague/kindGuards", () => ({
  colleagueInfoOf: (issue: { share?: string }) =>
    issue.share ? { shareUuid: issue.share, assigneeUserUuid: "u-assignee" } : null,
}));
vi.mock("../colleague/assignerStatus", () => ({
  isDeclinedBack: (issue: { declined?: boolean }) => issue.declined === true,
}));

const { runTaskAction } = await import("./taskActionRun");

const spec = (patch: Partial<TaskActionSpec>): TaskActionSpec => ({
  action: "accept",
  itemKey: "colleague_task:s-1",
  issueId: "",
  reason: "",
  comment: "",
  toThread: "this",
  threadId: "thread-a",
  source: "colleague_task",
  reviewVia: null,
  execPreview: null,
  wouldAccept: false,
  title: "",
  from: "",
  dueAt: null,
  ...patch,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.state.offers = [{ shareUuid: "s-1" }];
  mocks.state.intakes = [{ id: "k-1", state: "pending", agent: null, capTier: "local" }];
  mocks.state.issues = [
    { id: "i-1", share: "s-9" },
    { id: "i-2", declined: true },
  ];
});

describe("runTaskAction · accept", () => {
  it("交给当前对话：调待办卡同一个 acceptTodo，不放开执行封顶", async () => {
    const outcome = await runTaskAction(spec({}));
    expect(outcome).toEqual({ marker: "task_action_done", receipt: "accept to_thread=this" });
    expect(mocks.acceptTodo).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "offer" }),
      "thread-a",
      { allowExec: false },
    );
  });

  it("同事任务交给新对话：先接受再改派给 Agent", async () => {
    await runTaskAction(spec({ toThread: "new" }));
    expect(mocks.invokeCmd).toHaveBeenCalledWith(
      "issue_colleague_task_action",
      expect.objectContaining({ input: { shareUuid: "s-1", action: "accept", text: null } }),
    );
    expect(mocks.reassign).toHaveBeenCalledWith("i-new", { kind: "agent" });
  });

  it("被拒回来的交给自己：改派 self", async () => {
    await runTaskAction(spec({ itemKey: "declined_back:i-2", toThread: "self" }));
    expect(mocks.reassign).toHaveBeenCalledWith("i-2", { kind: "self" });
  });

  it("找不到先刷新；仍找不到回 ISSUE_ITEM_NOT_PENDING", async () => {
    mocks.state.offers = [];
    const outcome = await runTaskAction(spec({}));
    expect(mocks.offersRefresh).toHaveBeenCalledOnce();
    expect(outcome.marker).toBe("task_action_failed");
    expect(outcome.receipt.startsWith("ISSUE_ITEM_NOT_PENDING")).toBe(true);
    expect(mocks.acceptTodo).not.toHaveBeenCalled();
  });

  it("待接入已不是 pending 也算不在等", async () => {
    mocks.state.intakes = [{ id: "k-1", state: "accepted", agent: null, capTier: "local" }];
    const outcome = await runTaskAction(spec({ itemKey: "external:k-1" }));
    expect(outcome.receipt.startsWith("ISSUE_ITEM_NOT_PENDING")).toBe(true);
  });
});

describe("runTaskAction · decline", () => {
  it("同事任务：decline 带理由", async () => {
    await runTaskAction(spec({ action: "decline", reason: "没空" }));
    expect(mocks.invokeCmd).toHaveBeenCalledWith(
      "issue_colleague_task_action",
      expect.objectContaining({ input: { shareUuid: "s-1", action: "decline", text: "没空" } }),
    );
    expect(mocks.resolve).toHaveBeenCalledWith("s-1");
  });

  it("待接入：reject", async () => {
    await runTaskAction(spec({ action: "decline", itemKey: "external:k-1", reason: "不做" }));
    expect(mocks.intakeReject).toHaveBeenCalledWith("k-1", "不做");
  });
});

describe("runTaskAction · approve / return", () => {
  it("同事交回：批准不带文字，成功后留言作为回复发到这条派任务", async () => {
    const outcome = await runTaskAction(
      spec({
        action: "approve",
        itemKey: "",
        issueId: "i-1",
        reviewVia: "colleague",
        comment: " 好 ",
      }),
    );
    expect(mocks.invokeCmd).toHaveBeenCalledWith(
      "issue_colleague_task_action",
      expect.objectContaining({ input: { shareUuid: "s-9", action: "approve", text: null } }),
    );
    // 只带这三项：不指定代发身份，按本人发（留言是本人在卡上确认过的）。
    expect(mocks.shareReply).toHaveBeenCalledWith({
      shareUuid: "s-9",
      body: "好",
      toUserUuid: "u-assignee",
    });
    expect(mocks.invokeCmd.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.shareReply.mock.invocationCallOrder[0] ?? 0,
    );
    expect(outcome).toEqual({ marker: "task_action_done", receipt: "approve\nmessage: 好" });
  });

  it("同事交回：留言清空就只发结果", async () => {
    const outcome = await runTaskAction(
      spec({
        action: "approve",
        itemKey: "",
        issueId: "i-1",
        reviewVia: "colleague",
        comment: "  ",
      }),
    );
    expect(mocks.shareReply).not.toHaveBeenCalled();
    expect(outcome.receipt).toBe("approve");
  });

  it("同事交回：通过成功、留言没发出仍算完成，回执带错误码", async () => {
    mocks.shareReply.mockRejectedValueOnce(
      Object.assign(new Error("gone"), { code: "SHARE_REVOKED" }),
    );
    const outcome = await runTaskAction(
      spec({
        action: "approve",
        itemKey: "",
        issueId: "i-1",
        reviewVia: "colleague",
        comment: "好",
      }),
    );
    expect(outcome.marker).toBe("task_action_done");
    expect(outcome.receipt).toBe("approve\nmessage_failed: SHARE_REVOKED\nmessage: 好");
  });

  it("同事交回：批准失败就不发留言", async () => {
    mocks.invokeCmd.mockRejectedValueOnce(new Error("boom"));
    const outcome = await runTaskAction(
      spec({
        action: "approve",
        itemKey: "",
        issueId: "i-1",
        reviewVia: "colleague",
        comment: "好",
      }),
    );
    expect(outcome.marker).toBe("task_action_failed");
    expect(mocks.shareReply).not.toHaveBeenCalled();
  });

  it("同事交回：退回带理由，不另发回复", async () => {
    const outcome = await runTaskAction(
      spec({
        action: "return",
        itemKey: "",
        issueId: "i-1",
        reviewVia: "colleague",
        reason: "缺图",
      }),
    );
    expect(mocks.invokeCmd).toHaveBeenCalledWith(
      "issue_colleague_task_action",
      expect.objectContaining({ input: { shareUuid: "s-9", action: "return", text: "缺图" } }),
    );
    expect(mocks.shareReply).not.toHaveBeenCalled();
    expect(outcome.receipt).toBe("return\nmessage: 缺图");
  });

  it("本机验收：issue_review", async () => {
    await runTaskAction(
      spec({ action: "return", itemKey: "", issueId: "i-1", reviewVia: "thread", reason: "重做" }),
    );
    expect(mocks.review).toHaveBeenCalledWith("i-1", false, "重做");
  });

  it("没有 review_via 不动手", async () => {
    const outcome = await runTaskAction(spec({ action: "approve", itemKey: "", issueId: "i-1" }));
    expect(outcome.marker).toBe("task_action_failed");
    expect(mocks.review).not.toHaveBeenCalled();
    expect(mocks.invokeCmd).not.toHaveBeenCalled();
  });
});
