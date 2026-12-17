import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));

// 总开关源码里默认打开（Q227）；用可变替身让「关闭」路径仍有覆盖，colleagueSync 经 getter 读到当前值。
const flag = { colleagueEnabled: true };
vi.mock("./assignee/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./assignee/constants")>()),
  get COLLEAGUE_ASSIGN_ENABLED() {
    return flag.colleagueEnabled;
  },
}));

const { CMD } = await import("../../platform/commands");
const { CommandError } = await import("../../platform/invoke");
const { ISSUE_ERROR } = await import("../../platform/issueErrorCodes");
const { installAccountScopeToken, resetAccountScopeForTest } =
  await import("../../platform/accountScope");
const { useIssuesStore } = await import("./issuesStore");
const { issueRecord } = await import("./issueTestFixtures");
const { resetColleagueSyncThrottle } = await import("./colleague/colleagueSync");

const TOKEN = {
  authTenantId: "t",
  principalKey: "p",
  storageTenantKey: "st",
  storageUserKey: "su",
  generation: 1,
};
const RUNNING = issueRecord({ id: "iss-1" });
const DETAIL = { issue: RUNNING, links: [], history: [], mandate: null };

function hostWith(issues = [RUNNING]) {
  invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.ISSUE_LIST) return issues;
    if (cmd === CMD.ISSUE_INBOX) return { items: [], count: 0 };
    if (cmd === CMD.ISSUE_GET) return DETAIL;
    return null;
  });
}

const COLLEAGUE_SHARE = "s-1";
const COLLEAGUE_ISSUE = {
  ...RUNNING,
  assigneeKind: "colleague",
  colleague: { shareUuid: COLLEAGUE_SHARE, assigneeDisplay: "王五" },
} as unknown as typeof RUNNING;

function hostWithColleagueDetail() {
  invokeCmd.mockImplementation(async (cmd: string) =>
    cmd === CMD.ISSUE_GET ? { ...DETAIL, issue: COLLEAGUE_ISSUE } : null,
  );
}

const callsOf = (name: string) => invokeCmd.mock.calls.filter(([cmd]) => cmd === name);

describe("issues store", () => {
  beforeEach(() => {
    flag.colleagueEnabled = true;
    invokeCmd.mockReset();
    resetAccountScopeForTest();
    installAccountScopeToken(TOKEN);
    resetColleagueSyncThrottle();
    useIssuesStore.setState(useIssuesStore.getInitialState(), true);
  });

  it("loads all issues and the inbox count", async () => {
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_LIST) return [RUNNING];
      if (cmd === CMD.ISSUE_INBOX) return { items: [], count: 2 };
      return null;
    });
    await useIssuesStore.getState().refresh();
    const state = useIssuesStore.getState();
    expect(state.issues).toEqual([RUNNING]);
    expect(state.inboxCount).toBe(2);
    expect(state.loaded).toBe(true);
    expect(callsOf(CMD.ISSUE_LIST)[0][1]).toEqual({ openOnly: false });
  });

  it("drops results that arrive after the account scope changed", async () => {
    let release: (value: unknown) => void = () => undefined;
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_LIST) return new Promise((resolve) => (release = resolve));
      return { items: [], count: 5 };
    });
    const pending = useIssuesStore.getState().refresh();
    installAccountScopeToken({ ...TOKEN, generation: 2 });
    release([RUNNING]);
    await pending;
    expect(useIssuesStore.getState().issues).toEqual([]);
    expect(useIssuesStore.getState().loaded).toBe(false);
  });

  it("records a load error without throwing", async () => {
    invokeCmd.mockRejectedValue(
      new CommandError({ code: ISSUE_ERROR.ISSUE_STORE_FAILED, message: "db", retryable: true }),
    );
    await useIssuesStore.getState().refresh();
    expect(useIssuesStore.getState().loadError).toBeInstanceOf(CommandError);
    expect(useIssuesStore.getState().loaded).toBe(true);
  });

  it("creates with the scope token and puts the record in the list", async () => {
    const created = issueRecord({ id: "iss-2", status: "queued" });
    hostWith([created, RUNNING]);
    invokeCmd.mockImplementationOnce(async () => created);
    const input = {
      title: "新任务",
      description: "",
      acceptance: "",
      priority: 0,
      dueAt: null,
      assigneeKind: "agent" as const,
      assigneeThreadId: null,
      workspaceUuid: null,
      reviewerKind: "human" as const,
      reviewerThreadId: null,
      maxTier: "push_pr" as const,
      mergeOnAccept: false,
      links: [],
    };
    await expect(useIssuesStore.getState().create(input)).resolves.toEqual(created);
    expect(invokeCmd.mock.calls[0]).toEqual([CMD.ISSUE_CREATE, { input, scopeToken: TOKEN }]);
    expect(useIssuesStore.getState().issues.map((issue) => issue.id)).toEqual(["iss-2", "iss-1"]);
  });

  it("opening a colleague-owned issue does not call sync while the switch is off", async () => {
    flag.colleagueEnabled = false;
    hostWithColleagueDetail();
    await useIssuesStore.getState().open("iss-1");
    expect(useIssuesStore.getState().detail?.issue).toEqual(COLLEAGUE_ISSUE);
    expect(callsOf(CMD.ISSUE_COLLEAGUE_TASK_SYNC)).toHaveLength(0);
  });

  it("opening a colleague-owned issue syncs that share once while the switch is on", async () => {
    hostWithColleagueDetail();
    await useIssuesStore.getState().open("iss-1");
    expect(useIssuesStore.getState().detail?.issue).toEqual(COLLEAGUE_ISSUE);
    await vi.waitFor(() => expect(callsOf(CMD.ISSUE_COLLEAGUE_TASK_SYNC)).toHaveLength(1));
    expect(callsOf(CMD.ISSUE_COLLEAGUE_TASK_SYNC)[0][1]).toEqual({
      shareUuid: COLLEAGUE_SHARE,
      scopeToken: TOKEN,
    });
  });

  it("re-reads the open detail after a write", async () => {
    hostWith();
    await useIssuesStore.getState().open("iss-1");
    expect(useIssuesStore.getState().detail).toEqual(DETAIL);
    invokeCmd.mockImplementationOnce(async () => RUNNING);
    await useIssuesStore.getState().reply("iss-1", "补充");
    expect(callsOf(CMD.ISSUE_REPLY)[0][1]).toEqual({
      id: "iss-1",
      text: "补充",
      scopeToken: TOKEN,
    });
    expect(callsOf(CMD.ISSUE_GET).length).toBe(2);
  });

  it("surfaces a denied mandate on escalation approval and leaves the list untouched", async () => {
    hostWith();
    await useIssuesStore.getState().refresh();
    invokeCmd.mockImplementationOnce(async () => {
      throw new CommandError({
        code: ISSUE_ERROR.ISSUE_MANDATE_DENIED,
        message: "policy changed",
        retryable: false,
      });
    });
    await expect(useIssuesStore.getState().decideEscalation("iss-1", true)).rejects.toMatchObject({
      code: ISSUE_ERROR.ISSUE_MANDATE_DENIED,
    });
    expect(callsOf(CMD.ISSUE_ESCALATION_DECIDE)[0][1]).toEqual({
      id: "iss-1",
      approve: true,
      scopeToken: TOKEN,
    });
    expect(useIssuesStore.getState().issues).toEqual([RUNNING]);
  });

  it("passes review, stop, close, resume and retry through with the scope token", async () => {
    hostWith();
    const store = useIssuesStore.getState();
    invokeCmd.mockImplementationOnce(async () => RUNNING);
    await store.review("iss-1", false, "不符合");
    invokeCmd.mockImplementationOnce(async () => RUNNING);
    await store.stop("iss-1", "不做了");
    invokeCmd.mockImplementationOnce(async () => RUNNING);
    await store.close("iss-1", "completed", "");
    invokeCmd.mockImplementationOnce(async () => RUNNING);
    await store.resume("iss-1", "");
    invokeCmd.mockImplementationOnce(async () => RUNNING);
    await store.retryDelivery("iss-1");
    expect(callsOf(CMD.ISSUE_REVIEW)[0][1]).toEqual({
      id: "iss-1",
      accept: false,
      reason: "不符合",
      scopeToken: TOKEN,
    });
    expect(callsOf(CMD.ISSUE_CLOSE)[0][1]).toMatchObject({ outcome: "completed" });
    for (const name of [CMD.ISSUE_STOP, CMD.ISSUE_RESUME, CMD.ISSUE_DELIVERY_RETRY]) {
      expect(callsOf(name)[0][1]).toMatchObject({ id: "iss-1", scopeToken: TOKEN });
    }
  });

  it("reassigns with the scope token and surfaces the colleague switch error", async () => {
    hostWith();
    invokeCmd.mockImplementationOnce(async () => RUNNING);
    await useIssuesStore.getState().reassign("iss-1", { kind: "self" });
    expect(callsOf(CMD.ISSUE_REASSIGN)[0][1]).toEqual({
      id: "iss-1",
      input: { kind: "self" },
      scopeToken: TOKEN,
    });
    invokeCmd.mockImplementationOnce(async () => {
      throw new CommandError({
        code: ISSUE_ERROR.ISSUE_COLLEAGUE_DISABLED,
        message: "off",
        retryable: false,
      });
    });
    await expect(
      useIssuesStore.getState().reassign("iss-1", { kind: "colleague", colleagueUserUuid: "u-2" }),
    ).rejects.toMatchObject({ code: ISSUE_ERROR.ISSUE_COLLEAGUE_DISABLED });
  });

  it("self start / stop pass the scope token and put the returned record in the list", async () => {
    const started = issueRecord({
      id: "iss-1",
      assigneeKind: "self",
      assigneeThreadId: null,
      selfStartedAt: 5,
    });
    hostWith([started]);
    invokeCmd.mockImplementationOnce(async () => started);
    await useIssuesStore.getState().selfStart("iss-1");
    expect(callsOf(CMD.ISSUE_SELF_START)[0][1]).toEqual({ id: "iss-1", scopeToken: TOKEN });
    expect(useIssuesStore.getState().issues).toEqual([started]);

    const stopped = { ...started, selfStartedAt: null };
    hostWith([stopped]);
    invokeCmd.mockImplementationOnce(async () => stopped);
    await useIssuesStore.getState().selfStop("iss-1");
    expect(callsOf(CMD.ISSUE_SELF_STOP)[0][1]).toEqual({ id: "iss-1", scopeToken: TOKEN });
    expect(useIssuesStore.getState().issues).toEqual([stopped]);
  });

  it("self start surfaces ISSUE_NOT_SELF_OWNED and leaves the list untouched", async () => {
    hostWith();
    await useIssuesStore.getState().refresh();
    invokeCmd.mockImplementationOnce(async () => {
      throw new CommandError({
        code: ISSUE_ERROR.ISSUE_NOT_SELF_OWNED,
        message: "not self",
        retryable: false,
      });
    });
    await expect(useIssuesStore.getState().selfStart("iss-1")).rejects.toMatchObject({
      code: ISSUE_ERROR.ISSUE_NOT_SELF_OWNED,
    });
    invokeCmd.mockImplementationOnce(async () => {
      throw new CommandError({
        code: ISSUE_ERROR.ISSUE_COLLEAGUE_TRANSITION,
        message: "colleague",
        retryable: false,
      });
    });
    await expect(useIssuesStore.getState().selfStop("iss-1")).rejects.toMatchObject({
      code: ISSUE_ERROR.ISSUE_COLLEAGUE_TRANSITION,
    });
    expect(useIssuesStore.getState().issues).toEqual([RUNNING]);
  });

  it("refuses writes once the account scope is cleared", async () => {
    const { clearAccountScopeToken } = await import("../../platform/accountScope");
    clearAccountScopeToken();
    await expect(useIssuesStore.getState().stop("iss-1", "")).rejects.toThrow(
      "ACCOUNT_SCOPE_TOKEN_UNAVAILABLE",
    );
    expect(callsOf(CMD.ISSUE_STOP)).toHaveLength(0);
  });
});
