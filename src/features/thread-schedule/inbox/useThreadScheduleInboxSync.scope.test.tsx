/**
 * 外层壳不随账号重挂：登录 / 换号（scopeRevision 递增、新令牌已装好）后重读一次；退出途中不读。
 * 没有账号登录的形态（Me）不走登录，令牌装好就读一次（同 P-027）。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  listSchedules: vi.fn(async () => []),
  cancelSchedule: vi.fn(),
  listRuns: vi.fn(async () => ({ items: [], next_before: null, unread_total: 0 })),
  markRunsRead: vi.fn(async () => 0),
}));
vi.mock("../../../platform/threadSchedule", () => api);
vi.mock("./runActions", () => ({ markReadIfDisplayed: vi.fn(() => false) }));
vi.mock("../../../platform/listen", () => ({
  listenHostEvent: vi.fn(async () => () => undefined),
}));
// 形态替身：默认有账号登录（团队版），Me 用例临时关掉。
const caps = vi.hoisted(() => ({ accountLogin: true }));
vi.mock("../../../platform/buildFlavor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../platform/buildFlavor")>();
  return {
    ...actual,
    BUILD_CAPS: {
      ...actual.BUILD_CAPS,
      get ACCOUNT_LOGIN() {
        return caps.accountLogin;
      },
    },
  };
});
vi.mock("../../../stores/authStore", async () => {
  const { create } = await import("zustand");
  return {
    useAuthStore: create(() => ({
      isAuthenticated: false,
      logoutPending: false,
      scopeRevision: 0,
    })),
  };
});

const { clearAccountScopeToken, installAccountScopeToken, resetAccountScopeForTest } =
  await import("../../../platform/accountScope");
const { useAuthStore } = await import("../../../stores/authStore");
const { useThreadScheduleInboxSync } = await import("./useThreadScheduleInboxSync");

function tokenOf(generation: number) {
  return {
    authTenantId: "t",
    principalKey: `p-${generation}`,
    storageTenantKey: "st",
    storageUserKey: `p-${generation}`,
    generation,
  };
}

/** 模拟 applyActiveIdentity：先冻结，再装新令牌，最后递增 scopeRevision。 */
function switchTo(generation: number) {
  act(() => {
    clearAccountScopeToken();
    installAccountScopeToken(tokenOf(generation));
    useAuthStore.setState((state) => ({
      isAuthenticated: true,
      scopeRevision: state.scopeRevision + 1,
    }));
  });
}

describe("useThreadScheduleInboxSync 账号作用域", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ isAuthenticated: false, logoutPending: false, scopeRevision: 0 });
  });
  afterEach(() => {
    caps.accountLogin = true;
    resetAccountScopeForTest();
  });

  it("未登录不读；登录与换号后各重读一次；退出途中不读", () => {
    renderHook(() => useThreadScheduleInboxSync());
    expect(api.listRuns).not.toHaveBeenCalled();

    switchTo(1);
    expect(api.listRuns).toHaveBeenCalledTimes(1);
    expect(api.listSchedules).toHaveBeenCalledTimes(1);

    switchTo(2);
    expect(api.listRuns).toHaveBeenCalledTimes(2);

    act(() => {
      useAuthStore.setState((state) => ({
        logoutPending: true,
        scopeRevision: state.scopeRevision + 1,
      }));
    });
    expect(api.listRuns).toHaveBeenCalledTimes(2);
  });

  it("没有账号登录的形态（Me）：isAuthenticated 恒为 false，令牌装好就读一次", async () => {
    caps.accountLogin = false;
    act(() => installAccountScopeToken(tokenOf(1)));
    renderHook(() => useThreadScheduleInboxSync());
    await waitFor(() => expect(api.listRuns).toHaveBeenCalledTimes(1));
    expect(api.listSchedules).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });
});
