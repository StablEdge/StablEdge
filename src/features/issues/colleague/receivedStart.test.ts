/**
 * 同事派给我的任务：看板拖动用的「开始做 / 撤回开始」。判断哪一步能做（`receivedStartAction`），
 * 以及真的去做时调哪个命令、带什么参数（`runReceivedStart`）。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));

const { CMD } = await import("../../../platform/commands");
const { installAccountScopeToken, resetAccountScopeForTest } =
  await import("../../../platform/accountScope");
const { useIssuesStore } = await import("../issuesStore");
const { issueRecord } = await import("../issueTestFixtures");
const { receivedStartAction } = await import("./inProgress");
const { RECEIVED_TASK_MISSING_MESSAGE, runReceivedStart } = await import("./receivedStart");

const SHARE = "share-1";
/** 命令原样带上当前账号的作用域令牌。 */
const SCOPE = {
  authTenantId: "tenant-1",
  principalKey: "user-1",
  storageTenantKey: "tenant-1",
  storageUserKey: "user-1",
  generation: 1,
};
const refresh = vi.fn(async () => undefined);

function assigned(
  status: string,
  startedAt: number | null,
  extra: { role?: string; phase?: "open" | "ended" } = {},
) {
  return {
    ...issueRecord({
      id: "iss-9",
      status: "idle",
      assigneeKind: "self",
      phase: extra.phase ?? "open",
    }),
    colleague: {
      shareUuid: SHARE,
      requestId: "req-1",
      role: extra.role ?? "assignee",
      assigneeUserUuid: "alice",
      assigneeDisplay: "Alice",
      status,
      statusAt: 1,
      reason: null,
      reasonCode: null,
      suggestUserUuid: null,
      submittedSummary: null,
      startedAt,
    },
  } as ReturnType<typeof issueRecord>;
}

describe("receivedStartAction", () => {
  it("已接受 / 被打回、还没开始：能「开始做」", () => {
    expect(receivedStartAction(assigned("accepted", null))).toBe("start");
    expect(receivedStartAction(assigned("returned", null))).toBe("start");
  });

  it("已开始：能「撤回开始」", () => {
    expect(receivedStartAction(assigned("accepted", 7))).toBe("stop");
  });

  it("已交回、对方已取消、本机任务已结束：都不能", () => {
    expect(receivedStartAction(assigned("submitted", null))).toBeNull();
    expect(receivedStartAction(assigned("cancelled", null))).toBeNull();
    expect(receivedStartAction(assigned("accepted", null, { phase: "ended" }))).toBeNull();
  });

  it("不是同事派给我的（我派出去的、普通任务）：不能", () => {
    expect(receivedStartAction(assigned("accepted", null, { role: "assigner" }))).toBeNull();
    expect(receivedStartAction(issueRecord({ assigneeKind: "self" }))).toBeNull();
  });
});

describe("runReceivedStart", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    invokeCmd.mockResolvedValue({ issue: null, task: null });
    refresh.mockClear();
    resetAccountScopeForTest();
    installAccountScopeToken(SCOPE);
    useIssuesStore.setState({ issues: [assigned("accepted", null)], refresh });
  });

  it("开始做 / 撤回开始调派任务命令的 start / unstart，不带文字，成功后刷新列表", async () => {
    await runReceivedStart("iss-9", "start");
    expect(invokeCmd).toHaveBeenLastCalledWith(CMD.ISSUE_COLLEAGUE_TASK_ACTION, {
      input: { shareUuid: SHARE, action: "start", text: null },
      scopeToken: SCOPE,
    });
    await runReceivedStart("iss-9", "stop");
    expect(invokeCmd).toHaveBeenLastCalledWith(CMD.ISSUE_COLLEAGUE_TASK_ACTION, {
      input: { shareUuid: SHARE, action: "unstart", text: null },
      scopeToken: SCOPE,
    });
    expect(invokeCmd).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("命令失败原样抛出，不刷新", async () => {
    invokeCmd.mockRejectedValueOnce(new Error("boom"));
    await expect(runReceivedStart("iss-9", "start")).rejects.toThrow("boom");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("列表里没有这条任务或它没有派任务映射：不调命令，报错", async () => {
    await expect(runReceivedStart("missing", "start")).rejects.toThrow(
      RECEIVED_TASK_MISSING_MESSAGE,
    );
    useIssuesStore.setState({ issues: [issueRecord({ id: "plain", assigneeKind: "self" })] });
    await expect(runReceivedStart("plain", "start")).rejects.toThrow(RECEIVED_TASK_MISSING_MESSAGE);
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});
