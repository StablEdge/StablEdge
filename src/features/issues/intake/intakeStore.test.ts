import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));

const { CMD } = await import("../../../platform/commands");
const { clearAccountScopeToken, installAccountScopeToken, resetAccountScopeForTest } =
  await import("../../../platform/accountScope");
const { useIntakeStore } = await import("./intakeStore");
const { intakeItem, intakeListing, intakeView } = await import("./intakeTestFixtures");

const TOKEN = {
  authTenantId: "t",
  principalKey: "p",
  storageTenantKey: "st",
  storageUserKey: "su",
  generation: 1,
};
const PENDING = intakeItem();
const ACCEPTED = intakeItem({ state: "accepted", issueId: "iss-9", decidedBy: "self" });
const REJECTED = intakeItem({
  state: "rejected",
  replyState: "failed",
  replyEffectId: "fx-1",
  replyAttempts: 5,
});
/** 命中待接入规则、宿主自动接收的单。 */
const AUTO = { ...ACCEPTED, id: "in-auto", decidedBy: "auto" };

const callsOf = (name: string) => invokeCmd.mock.calls.filter(([cmd]) => cmd === name);
/** 一次 refresh 发两路 LIST：主列表（只看待处理）+ 算藏起条数的全部；按参数分开数。 */
const listCalls = (pendingOnly: boolean) =>
  callsOf(CMD.ISSUE_INTAKE_LIST).filter(([, args]) => args?.pendingOnly === pendingOnly);

function hostWith(items = [PENDING]) {
  invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.ISSUE_INTAKE_LIST) return intakeListing(items);
    if (cmd === CMD.ISSUE_INTAKE_ACCEPT) return ACCEPTED;
    if (cmd === CMD.ISSUE_INTAKE_REJECT) return REJECTED;
    if (cmd === CMD.ISSUE_INTAKE_REPLY_RETRY) return { ...REJECTED, replyState: "pending" };
    if (cmd === CMD.ISSUE_INTAKE_JUDGE_RETRY) return { ...PENDING, judgeState: "pending" };
    if (cmd === CMD.ISSUE_INTAKE_RECEIPTS) return [];
    if (cmd === CMD.ISSUE_INTAKE_SETTINGS_GET) return intakeView();
    if (cmd === CMD.ISSUE_INTAKE_SETTINGS_SAVE) return intakeView({ teamEdition: true });
    if (cmd === CMD.ISSUE_INTAKE_CHECK) return { ok: true, missingScopes: [], identity: "me" };
    return null;
  });
}

describe("intake store", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    resetAccountScopeForTest();
    installAccountScopeToken(TOKEN);
    useIntakeStore.setState(useIntakeStore.getInitialState(), true);
  });

  it("loads pending items by default and all items when asked", async () => {
    hostWith();
    await useIntakeStore.getState().refresh();
    expect(useIntakeStore.getState().listing?.pendingCount).toBe(1);
    expect(callsOf(CMD.ISSUE_INTAKE_LIST)[0]?.[1]).toEqual({ pendingOnly: true });
    await useIntakeStore.getState().setPendingOnly(false);
    expect(callsOf(CMD.ISSUE_INTAKE_LIST)[1]?.[1]).toEqual({ pendingOnly: false });
  });

  it("drops a listing that arrives after the account scope changed", async () => {
    let release: (value: unknown) => void = () => undefined;
    invokeCmd.mockImplementation(
      () => new Promise((resolve) => (release = () => resolve(intakeListing([PENDING])))),
    );
    const pending = useIntakeStore.getState().refresh();
    installAccountScopeToken({ ...TOKEN, generation: 2 });
    release(null);
    await pending;
    expect(useIntakeStore.getState().listing).toBeNull();
  });

  it("accepts with the chosen title and tier and the scope token", async () => {
    hostWith();
    const item = await useIntakeStore
      .getState()
      .accept("in-1", { title: "修复", maxTier: "local_edit" });
    expect(item.issueId).toBe("iss-9");
    expect(callsOf(CMD.ISSUE_INTAKE_ACCEPT)[0]?.[1]).toEqual({
      id: "in-1",
      input: { title: "修复", maxTier: "local_edit" },
      scopeToken: TOKEN,
    });
    expect(listCalls(true).length).toBe(1);
    expect(listCalls(false).length).toBe(1);
  });

  it("rejects with a reason, then retries the failed reply and reloads receipts", async () => {
    hostWith();
    await useIntakeStore.getState().reject("in-1", "不在范围");
    expect(callsOf(CMD.ISSUE_INTAKE_REJECT)[0]?.[1]).toMatchObject({
      id: "in-1",
      reason: "不在范围",
    });
    await useIntakeStore.getState().retryReply("fx-1");
    expect(callsOf(CMD.ISSUE_INTAKE_REPLY_RETRY)[0]?.[1]).toMatchObject({ effectId: "fx-1" });
    expect(callsOf(CMD.ISSUE_INTAKE_RECEIPTS)[0]?.[1]).toEqual({ effectId: "fx-1" });
    expect(useIntakeStore.getState().receipts["fx-1"]).toEqual([]);
  });

  it("re-judges a failed item and surfaces the host refusal", async () => {
    hostWith();
    await useIntakeStore.getState().retryJudge("in-1");
    expect(callsOf(CMD.ISSUE_INTAKE_JUDGE_RETRY)[0]?.[1]).toEqual({
      id: "in-1",
      scopeToken: TOKEN,
    });
    expect(listCalls(true).length).toBe(1);
    expect(listCalls(false).length).toBe(1);
    const refused = { code: "ISSUE_INVALID_INPUT", message: "no", retryable: false };
    invokeCmd.mockImplementation(async () => Promise.reject(refused));
    await expect(useIntakeStore.getState().retryJudge("in-1")).rejects.toMatchObject({
      code: "ISSUE_INVALID_INPUT",
    });
  });

  it("refuses writes without an account scope token", async () => {
    hostWith();
    clearAccountScopeToken();
    await expect(useIntakeStore.getState().reject("in-1", "")).rejects.toThrow();
    expect(callsOf(CMD.ISSUE_INTAKE_REJECT)).toHaveLength(0);
  });

  it("counts hidden items with a follow-up full listing after the pending one", async () => {
    hostWith();
    invokeCmd.mockImplementation(async (cmd: string, args?: { pendingOnly?: boolean }) =>
      cmd === CMD.ISSUE_INTAKE_LIST
        ? intakeListing(args?.pendingOnly ? [PENDING] : [PENDING, ACCEPTED, REJECTED])
        : null,
    );
    await useIntakeStore.getState().refresh();
    expect(callsOf(CMD.ISSUE_INTAKE_LIST).map(([, args]) => args)).toEqual([
      { pendingOnly: true },
      { pendingOnly: false },
    ]);
    expect(useIntakeStore.getState().listing?.items).toHaveLength(1);
    expect(useIntakeStore.getState().hiddenCount).toBe(2);
  });

  it("reports zero hidden items when everything is pending", async () => {
    hostWith([PENDING]);
    await useIntakeStore.getState().refresh();
    expect(useIntakeStore.getState().hiddenCount).toBe(0);
  });

  it("keeps the main listing and marks the hidden count unknown when the follow-up fails", async () => {
    invokeCmd.mockImplementation(async (cmd: string, args?: { pendingOnly?: boolean }) => {
      if (cmd !== CMD.ISSUE_INTAKE_LIST) return null;
      if (args?.pendingOnly) return intakeListing([PENDING]);
      throw new Error("boom");
    });
    useIntakeStore.setState({ hiddenCount: 3 });
    await useIntakeStore.getState().refresh();
    expect(useIntakeStore.getState().listing?.items).toHaveLength(1);
    expect(useIntakeStore.getState().loadError).toBeNull();
    expect(useIntakeStore.getState().hiddenCount).toBeNull();
  });

  it("skips the follow-up when the account scope changed during the main listing", async () => {
    let release: () => void = () => undefined;
    invokeCmd.mockImplementation(
      () => new Promise((resolve) => (release = () => resolve(intakeListing([PENDING])))),
    );
    const pending = useIntakeStore.getState().refresh();
    installAccountScopeToken({ ...TOKEN, generation: 2 });
    release();
    await pending;
    expect(listCalls(false)).toHaveLength(0);
    expect(useIntakeStore.getState().hiddenCount).toBeNull();
  });

  it("drops a hidden count that arrives after the account scope changed", async () => {
    let releaseAll: () => void = () => undefined;
    invokeCmd.mockImplementation(async (cmd: string, args?: { pendingOnly?: boolean }) => {
      if (cmd !== CMD.ISSUE_INTAKE_LIST) return null;
      if (args?.pendingOnly) return intakeListing([PENDING]);
      return new Promise((resolve) => {
        releaseAll = () => {
          installAccountScopeToken({ ...TOKEN, generation: 2 });
          resolve(intakeListing([PENDING, ACCEPTED]));
        };
      });
    });
    const pending = useIntakeStore.getState().refresh();
    await vi.waitFor(() => expect(listCalls(false)).toHaveLength(1));
    releaseAll();
    await pending;
    expect(useIntakeStore.getState().hiddenCount).toBeNull();
  });

  it("derives the hidden count from the full listing without a follow-up", async () => {
    hostWith([PENDING, ACCEPTED]);
    useIntakeStore.setState({ pendingOnly: false });
    await useIntakeStore.getState().refresh();
    expect(listCalls(false)).toHaveLength(1);
    expect(listCalls(true)).toHaveLength(0);
    expect(useIntakeStore.getState().hiddenCount).toBe(1);
  });

  it("keeps the automatically accepted items from the follow-up full listing", async () => {
    invokeCmd.mockImplementation(async (cmd: string, args?: { pendingOnly?: boolean }) =>
      cmd === CMD.ISSUE_INTAKE_LIST
        ? intakeListing(args?.pendingOnly ? [PENDING] : [PENDING, ACCEPTED, AUTO])
        : null,
    );
    await useIntakeStore.getState().refresh();
    expect(useIntakeStore.getState().listing?.items).toEqual([PENDING]);
    expect(useIntakeStore.getState().autoAccepted).toEqual([AUTO]);
  });

  it("reads the automatically accepted items off the full listing in one call", async () => {
    hostWith([PENDING, ACCEPTED, AUTO]);
    useIntakeStore.setState({ pendingOnly: false });
    await useIntakeStore.getState().refresh();
    expect(listCalls(false)).toHaveLength(1);
    expect(listCalls(true)).toHaveLength(0);
    expect(useIntakeStore.getState().autoAccepted).toEqual([AUTO]);
  });

  it("keeps the last automatically accepted items when the follow-up fails", async () => {
    invokeCmd.mockImplementation(async (cmd: string, args?: { pendingOnly?: boolean }) => {
      if (cmd !== CMD.ISSUE_INTAKE_LIST) return null;
      if (args?.pendingOnly) return intakeListing([PENDING]);
      throw new Error("boom");
    });
    useIntakeStore.setState({ autoAccepted: [AUTO] });
    await useIntakeStore.getState().refresh();
    expect(useIntakeStore.getState().autoAccepted).toEqual([AUTO]);
  });

  it("saves settings and checks a source", async () => {
    hostWith();
    await useIntakeStore.getState().loadSettings();
    await useIntakeStore.getState().saveSettings(intakeView().settings);
    expect(useIntakeStore.getState().view?.teamEdition).toBe(true);
    const result = await useIntakeStore.getState().check("github");
    expect(result.ok).toBe(true);
    expect(useIntakeStore.getState().checks.github?.identity).toBe("me");
  });

  it("Q300: a passing GitHub check only merges the remembered login into the view", async () => {
    hostWith();
    const local = intakeView({ teamEdition: true });
    useIntakeStore.setState({
      view: { ...local, settings: { ...local.settings, allowlist: ["github:local"] } },
    });
    const host = intakeView();
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_INTAKE_CHECK) return { ok: true, missingScopes: [], identity: "x" };
      if (cmd === CMD.ISSUE_INTAKE_SETTINGS_GET) {
        return {
          ...host,
          settings: { ...host.settings, github: { ...host.settings.github, login: "x" } },
        };
      }
      return null;
    });
    await useIntakeStore.getState().check("github");
    const view = useIntakeStore.getState().view;
    expect(view?.settings.github.login).toBe("x");
    expect(view?.settings.allowlist).toEqual(["github:local"]);
    expect(view?.teamEdition).toBe(true);
  });

  it("Q300: a failing or non-GitHub check does not reload the settings", async () => {
    hostWith();
    invokeCmd.mockImplementation(async (cmd: string) =>
      cmd === CMD.ISSUE_INTAKE_CHECK ? { ok: true, missingScopes: [], identity: null } : null,
    );
    await useIntakeStore.getState().check("feishu");
    invokeCmd.mockImplementation(async (cmd: string) =>
      cmd === CMD.ISSUE_INTAKE_CHECK ? { ok: false, missingScopes: [], identity: null } : null,
    );
    await useIntakeStore.getState().check("github");
    expect(callsOf(CMD.ISSUE_INTAKE_SETTINGS_GET)).toHaveLength(0);
  });
});
