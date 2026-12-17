import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.hoisted(() => vi.fn());
const listen = vi.hoisted(() => vi.fn(async () => () => undefined));
const listenUi = vi.hoisted(() => vi.fn(async () => () => undefined));
const installDeliverer = vi.hoisted(() => vi.fn(() => () => undefined));

vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
  invokeCommand: (...args: unknown[]) => invokeCmd(...args),
}));
// 待接受的派任务（pendingOffersStore）会带进转发网关 → api/auth，登录管理器一导入就注册界面事件监听，
// 所以其余导出保留原样，界面事件单给一个假的（不计入下面数的宿主事件监听次数）。
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: listen,
  listenUiEvent: listenUi,
}));
vi.mock("./issueDeliverer", () => ({ installIssueDeliverer: installDeliverer }));
vi.mock("./colleague/colleagueSync", () => ({
  syncColleagueTasksOnChange: vi.fn(),
  syncColleagueTaskOnOpen: vi.fn(),
}));
vi.mock("../../stores/authStore", async () => {
  const { create } = await import("zustand");
  return {
    useAuthStore: create(() => ({
      isAuthenticated: false,
      logoutPending: false,
      scopeRevision: 0,
    })),
  };
});

const { CMD } = await import("../../platform/commands");
const { clearAccountScopeToken, installAccountScopeToken, resetAccountScopeForTest } =
  await import("../../platform/accountScope");
const { useAuthStore } = await import("../../stores/authStore");
const { useIssuesStore } = await import("./issuesStore");
const { useIntakeStore } = await import("./intake/intakeStore");
const { useWritebackStore } = await import("./writeback/writebackStore");
const { usePendingQuestionsStore } = await import("./questions/pendingQuestionsStore");
const { issueRecord } = await import("./issueTestFixtures");
const { useIssueHostEvents } = await import("./useIssueHostEvents");

const ACCOUNT_A = { generation: 1, principal: "p-a" };
const ACCOUNT_B = { generation: 2, principal: "p-b" };
const ISSUE_A = issueRecord({ id: "iss-a" });
const ISSUE_B = issueRecord({ id: "iss-b" });
const INTAKE_LISTING = { items: [] };
const REFRESH_CMDS = [
  CMD.ISSUE_LIST,
  CMD.ISSUE_INTAKE_LIST,
  CMD.ISSUE_WRITEBACK_ATTENTION,
  CMD.THREAD_QUESTION_PENDING_ALL,
];

function tokenOf(account: { generation: number; principal: string }) {
  return {
    authTenantId: "t",
    principalKey: account.principal,
    storageTenantKey: "st",
    storageUserKey: account.principal,
    generation: account.generation,
  };
}

function hostReturning(issues: unknown[]) {
  return async (cmd: string) => {
    if (cmd === CMD.ISSUE_LIST) return issues;
    if (cmd === CMD.ISSUE_INBOX) return { items: [], count: issues.length };
    if (cmd === CMD.ISSUE_INTAKE_LIST) return INTAKE_LISTING;
    if (cmd === CMD.ISSUE_WRITEBACK_ATTENTION) return [];
    if (cmd === CMD.THREAD_QUESTION_PENDING_ALL) return { items: [] };
    return null;
  };
}

/** 模拟 applyActiveIdentity：先冻结，再装新令牌，最后递增 scopeRevision。 */
function switchTo(account: { generation: number; principal: string }) {
  act(() => {
    clearAccountScopeToken();
    installAccountScopeToken(tokenOf(account));
    useAuthStore.setState((state) => ({
      isAuthenticated: true,
      scopeRevision: state.scopeRevision + 1,
    }));
  });
}

const refreshCalls = () => invokeCmd.mock.calls.filter(([cmd]) => REFRESH_CMDS.includes(cmd));

const SCOPED_STORES = {
  issues: useIssuesStore,
  intake: useIntakeStore,
  writeback: useWritebackStore,
  pendingQuestions: usePendingQuestionsStore,
};
type ScopedStoreName = keyof typeof SCOPED_STORES;
const restoreRefreshes: Array<() => void> = [];

type Refresh = () => Promise<void>;
/**
 * 四个 store 的 setState 签名各不相同，直接对联合类型调用会无法解析重载；
 * 收窄到只读写 refresh 的结构类型，每个 store 都能单独赋给它。
 */
type RefreshableStore = {
  getState: () => { refresh: Refresh };
  setState: (partial: { refresh: Refresh }) => void;
};

function stubRefresh(store: RefreshableStore) {
  const original = store.getState().refresh;
  const mock = vi.fn(async () => undefined);
  store.setState({ refresh: mock });
  restoreRefreshes.push(() => store.setState({ refresh: original }));
  return mock;
}

/** 把四个 store 的 refresh 换成计数 mock（afterEach 还原），按 store 数调用次数而不是数命令。 */
function mockScopedRefreshes() {
  const mocks = {} as Record<ScopedStoreName, ReturnType<typeof vi.fn>>;
  for (const [name, store] of Object.entries(SCOPED_STORES) as Array<
    [ScopedStoreName, (typeof SCOPED_STORES)[ScopedStoreName]]
  >) {
    mocks[name] = stubRefresh(store);
  }
  return mocks;
}

function clearRefreshCounts(mocks: Record<ScopedStoreName, ReturnType<typeof vi.fn>>) {
  for (const mock of Object.values(mocks)) mock.mockClear();
}

function expectEachRefreshedTimes(
  mocks: Record<ScopedStoreName, ReturnType<typeof vi.fn>>,
  times: number,
) {
  for (const [name, mock] of Object.entries(mocks)) {
    expect({ name, calls: mock.mock.calls.length }).toEqual({ name, calls: times });
  }
}

afterEach(() => {
  while (restoreRefreshes.length > 0) restoreRefreshes.pop()?.();
});

beforeEach(() => {
  invokeCmd.mockReset();
  listen.mockClear();
  installDeliverer.mockClear();
  resetAccountScopeForTest();
  useAuthStore.setState({ isAuthenticated: false, logoutPending: false, scopeRevision: 0 });
  useIssuesStore.setState({ issues: [], inboxCount: 0, loaded: false, loadError: null });
  useIntakeStore.setState({ listing: null, loadError: null });
  useWritebackStore.setState({ attention: {}, views: {} });
  usePendingQuestionsStore.setState({ items: [], loaded: false, loadError: null });
});

describe("useIssueHostEvents 按账号作用域重读（Q297）", () => {
  it("换号后不靠 ISSUE_CHANGED 也会把四个 store 读出来，监听不重装", async () => {
    invokeCmd.mockImplementation(hostReturning([ISSUE_A]));
    switchTo(ACCOUNT_A);
    renderHook(() => useIssueHostEvents());
    await waitFor(() => expect(useIssuesStore.getState().loaded).toBe(true));
    const listenersAfterMount = listen.mock.calls.length;

    // 退出：重置到 INITIAL；再登录 B。
    act(() => {
      useIssuesStore.setState({ issues: [], loaded: false });
      usePendingQuestionsStore.setState({ items: [], loaded: false });
      useIntakeStore.setState({ listing: null });
    });
    invokeCmd.mockReset().mockImplementation(hostReturning([ISSUE_B]));
    switchTo(ACCOUNT_B);

    await waitFor(() => expect(useIssuesStore.getState().loaded).toBe(true));
    expect(useIssuesStore.getState().issues.map((issue) => issue.id)).toEqual(["iss-b"]);
    await waitFor(() => expect(usePendingQuestionsStore.getState().loaded).toBe(true));
    await waitFor(() => expect(useIntakeStore.getState().listing).toEqual(INTAKE_LISTING));
    for (const cmd of REFRESH_CMDS) {
      expect(invokeCmd.mock.calls.some(([name]) => name === cmd)).toBe(true);
    }
    expect(listen.mock.calls.length).toBe(listenersAfterMount);
    expect(installDeliverer).toHaveBeenCalledTimes(1);
  });

  it("旧账号那次 refresh 晚到的返回被丢弃，不写进新账号的 store", async () => {
    let releaseA: (value: unknown) => void = () => undefined;
    const lateA = new Promise((resolve) => {
      releaseA = resolve;
    });
    const hostA = hostReturning([ISSUE_A]);
    invokeCmd.mockImplementation(async (cmd: string) =>
      cmd === CMD.ISSUE_LIST ? lateA : hostA(cmd),
    );
    switchTo(ACCOUNT_A);
    renderHook(() => useIssueHostEvents());
    await waitFor(() =>
      expect(invokeCmd.mock.calls.some(([cmd]) => cmd === CMD.ISSUE_LIST)).toBe(true),
    );

    invokeCmd.mockImplementation(hostReturning([ISSUE_B]));
    switchTo(ACCOUNT_B);
    await waitFor(() => expect(useIssuesStore.getState().loaded).toBe(true));

    await act(async () => {
      releaseA([ISSUE_A]);
      await lateA;
    });
    expect(useIssuesStore.getState().issues.map((issue) => issue.id)).toEqual(["iss-b"]);
  });

  it("令牌冻结、未登录或退出途中都不发 refresh 命令", async () => {
    invokeCmd.mockImplementation(hostReturning([ISSUE_A]));
    act(() => clearAccountScopeToken());
    useAuthStore.setState({ isAuthenticated: true });
    renderHook(() => useIssueHostEvents());

    // 退出途中：宿主已切到设备作用域、scopeRevision 递增，但 logoutPending 仍为 true。
    act(() => {
      installAccountScopeToken(tokenOf(ACCOUNT_B));
      useAuthStore.setState({ logoutPending: true, scopeRevision: 1 });
    });
    // 退出完成：未登录。
    act(() => useAuthStore.setState({ logoutPending: false, isAuthenticated: false }));
    await Promise.resolve();
    expect(refreshCalls()).toEqual([]);
    expect(useIssuesStore.getState().loaded).toBe(false);
  });

  it("isAuthenticated 先落、logoutPending 后复位时，复位那一刻补读四个 store", async () => {
    invokeCmd.mockImplementation(hostReturning([ISSUE_B]));
    useAuthStore.setState({ logoutPending: true });
    renderHook(() => useIssueHostEvents());
    const listenersAfterMount = listen.mock.calls.length;

    // 新令牌已装、scopeRevision 已递增、isAuthenticated 已为 true，但 logoutPending 仍未复位。
    switchTo(ACCOUNT_B);
    await Promise.resolve();
    expect(refreshCalls()).toEqual([]);

    act(() => useAuthStore.setState({ logoutPending: false }));
    await waitFor(() => expect(useIssuesStore.getState().loaded).toBe(true));
    for (const cmd of REFRESH_CMDS) {
      expect(invokeCmd.mock.calls.filter(([name]) => name === cmd).length).toBeGreaterThan(0);
    }
    expect(listen.mock.calls.length).toBe(listenersAfterMount);
    expect(installDeliverer).toHaveBeenCalledTimes(1);
  });

  // isAuthenticated 全程为 true、logoutPending 全程为 false，只能靠 scopeRevision 递增触发；
  // 宿主 account_switch.rs:96 在 changed=true 时一定会 fetch_add，所以切企业必有 N → N+1。
  it("切企业：isAuthenticated 一直为 true，仅靠 scopeRevision 递增触发，四个 store 各重读正好 1 次", () => {
    const refreshes = mockScopedRefreshes();
    switchTo(ACCOUNT_A);
    renderHook(() => useIssueHostEvents());
    const revisionBefore = useAuthStore.getState().scopeRevision;
    clearRefreshCounts(refreshes);

    switchTo(ACCOUNT_B);

    expect(useAuthStore.getState()).toMatchObject({
      isAuthenticated: true,
      logoutPending: false,
      scopeRevision: revisionBefore + 1,
    });
    expectEachRefreshedTimes(refreshes, 1);
  });

  // 真机上退出会清身份、重登是「无身份 → A」，宿主 changed=true 会再递增 revision；
  // 这里钉最坏情况：即使宿主没有递增 revision，也必须靠 isAuthenticated false → true 触发重读。
  it("退出后同号重登：scopeRevision 不变，靠 isAuthenticated 回到 true 触发四个 store 重读", () => {
    const refreshes = mockScopedRefreshes();
    switchTo(ACCOUNT_A);
    renderHook(() => useIssueHostEvents());
    const revisionBefore = useAuthStore.getState().scopeRevision;

    // 退出：先进入退出途中，冻结令牌，再落成未登录并复位 logoutPending。
    act(() => useAuthStore.setState({ logoutPending: true }));
    act(() => clearAccountScopeToken());
    act(() => useAuthStore.setState({ isAuthenticated: false, logoutPending: false }));
    clearRefreshCounts(refreshes);

    // 同号重登：令牌重新装好，scopeRevision 保持 N，isAuthenticated false → true。
    act(() => {
      installAccountScopeToken(tokenOf(ACCOUNT_A));
      useAuthStore.setState({ isAuthenticated: true });
    });

    expect(useAuthStore.getState()).toMatchObject({
      isAuthenticated: true,
      logoutPending: false,
      scopeRevision: revisionBefore,
    });
    expectEachRefreshedTimes(refreshes, 1);
  });
});
