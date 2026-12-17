import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));

// 总开关在源码里是 false；这里用可变的替身，分别测开 / 关两种情况。
const flag = { enabled: true };
vi.mock("../assignee/constants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../assignee/constants")>();
  return {
    ...actual,
    get COLLEAGUE_ASSIGN_ENABLED() {
      return flag.enabled;
    },
  };
});

const { CMD } = await import("../../../platform/commands");
const { installAccountScopeToken, resetAccountScopeForTest } =
  await import("../../../platform/accountScope");
const { COLLEAGUE_SYNC_THROTTLE_MS } = await import("./constants");
const { resetColleagueSyncThrottle, syncColleagueTaskOnOpen, syncColleagueTasksOnChange } =
  await import("./colleagueSync");
const { issueRecord } = await import("../issueTestFixtures");

type Rec = ReturnType<typeof issueRecord>;

const TOKEN = {
  authTenantId: "t",
  principalKey: "p",
  storageTenantKey: "st",
  storageUserKey: "su",
  generation: 1,
};
const T0 = 1_000_000;

function colleagueIssue(shareUuid: string | null, overrides: Partial<Rec> = {}): Rec {
  return {
    ...issueRecord(overrides),
    assigneeKind: "colleague",
    assigneeThreadId: null,
    colleague: shareUuid ? { shareUuid, assigneeDisplay: "王五", status: "pending" } : null,
  } as unknown as Rec;
}

/** 同事派给我、我已接受的任务：本机负责人是我，映射角色是 assignee。 */
function receivedIssue(shareUuid: string, status: string, overrides: Partial<Rec> = {}): Rec {
  return {
    ...issueRecord(overrides),
    assigneeKind: "self",
    assigneeThreadId: null,
    colleague: { shareUuid, role: "assignee", assigneeDisplay: "我", status },
  } as unknown as Rec;
}

const syncCalls = () =>
  invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.ISSUE_COLLEAGUE_TASK_SYNC);

describe("colleague task sync trigger", () => {
  beforeEach(() => {
    flag.enabled = true;
    invokeCmd.mockReset();
    invokeCmd.mockResolvedValue([]);
    resetAccountScopeForTest();
    installAccountScopeToken(TOKEN);
    resetColleagueSyncThrottle();
  });

  it("开关关着时打开详情、收到变更都不调用", async () => {
    flag.enabled = false;
    expect(await syncColleagueTaskOnOpen(colleagueIssue("s-1"), T0)).toBe(false);
    expect(await syncColleagueTasksOnChange([colleagueIssue("s-1")], T0)).toBe(false);
    expect(syncCalls()).toHaveLength(0);
  });

  it("打开同事负责的详情只拉这一条 share，带作用域令牌", async () => {
    expect(await syncColleagueTaskOnOpen(colleagueIssue("s-1"), T0)).toBe(true);
    expect(syncCalls()).toEqual([
      [CMD.ISSUE_COLLEAGUE_TASK_SYNC, { shareUuid: "s-1", scopeToken: TOKEN }],
    ]);
  });

  it("不是同事负责、或还没派出（没有 share）的不调用", async () => {
    expect(await syncColleagueTaskOnOpen(issueRecord(), T0)).toBe(false);
    expect(await syncColleagueTaskOnOpen(colleagueIssue(null), T0)).toBe(false);
    expect(syncCalls()).toHaveLength(0);
  });

  it("同一 share 在节流间隔内只拉一次，过了间隔再拉；不同 share 互不影响", async () => {
    await syncColleagueTaskOnOpen(colleagueIssue("s-1"), T0);
    expect(await syncColleagueTaskOnOpen(colleagueIssue("s-1"), T0 + 1)).toBe(false);
    expect(await syncColleagueTaskOnOpen(colleagueIssue("s-2"), T0 + 1)).toBe(true);
    expect(
      await syncColleagueTaskOnOpen(colleagueIssue("s-1"), T0 + COLLEAGUE_SYNC_THROTTLE_MS),
    ).toBe(true);
    expect(syncCalls()).toHaveLength(3);
  });

  it("收到变更：有同事负责的未结束任务才拉全部在途，且节流（挡住 sync→广播→sync 回环）", async () => {
    expect(await syncColleagueTasksOnChange([issueRecord()], T0)).toBe(false);
    const ended = colleagueIssue("s-1", { status: "ended" });
    expect(await syncColleagueTasksOnChange([ended], T0)).toBe(false);
    expect(await syncColleagueTasksOnChange([colleagueIssue("s-1")], T0)).toBe(true);
    expect(await syncColleagueTasksOnChange([colleagueIssue("s-1")], T0 + 1)).toBe(false);
    expect(syncCalls()).toEqual([
      [CMD.ISSUE_COLLEAGUE_TASK_SYNC, { shareUuid: null, scopeToken: TOKEN }],
    ]);
  });

  it("接收方：同事派给我且在途（已接受 / 打回 / 已交回）时，打开详情拉这一条", async () => {
    expect(await syncColleagueTaskOnOpen(receivedIssue("r-1", "submitted"), T0)).toBe(true);
    expect(await syncColleagueTaskOnOpen(receivedIssue("r-2", "accepted"), T0)).toBe(true);
    expect(await syncColleagueTaskOnOpen(receivedIssue("r-3", "returned"), T0)).toBe(true);
    expect(syncCalls()).toEqual([
      [CMD.ISSUE_COLLEAGUE_TASK_SYNC, { shareUuid: "r-1", scopeToken: TOKEN }],
      [CMD.ISSUE_COLLEAGUE_TASK_SYNC, { shareUuid: "r-2", scopeToken: TOKEN }],
      [CMD.ISSUE_COLLEAGUE_TASK_SYNC, { shareUuid: "r-3", scopeToken: TOKEN }],
    ]);
  });

  it("接收方：已到终态或本机已结束的，打开详情不拉", async () => {
    expect(await syncColleagueTaskOnOpen(receivedIssue("r-1", "approved"), T0)).toBe(false);
    expect(await syncColleagueTaskOnOpen(receivedIssue("r-2", "cancelled"), T0)).toBe(false);
    const closed = receivedIssue("r-3", "submitted", { phase: "ended", status: "ended" });
    expect(await syncColleagueTaskOnOpen(closed, T0)).toBe(false);
    expect(syncCalls()).toHaveLength(0);
  });

  it("收到变更：手上没有派出任务、只有接收方在途的，也拉全部在途（F0）", async () => {
    expect(await syncColleagueTasksOnChange([receivedIssue("r-1", "approved")], T0)).toBe(false);
    expect(await syncColleagueTasksOnChange([receivedIssue("r-1", "submitted")], T0)).toBe(true);
    expect(syncCalls()).toEqual([
      [CMD.ISSUE_COLLEAGUE_TASK_SYNC, { shareUuid: null, scopeToken: TOKEN }],
    ]);
  });

  it("宿主报错只记日志，不往外抛", async () => {
    invokeCmd.mockRejectedValue(new Error("boom"));
    await expect(syncColleagueTaskOnOpen(colleagueIssue("s-1"), T0)).resolves.toBe(true);
  });
});
