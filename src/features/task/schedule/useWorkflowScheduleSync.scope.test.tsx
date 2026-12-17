/**
 * 工作流一组随账号作用域读：团队版登录后读一次、未登录不读；没有账号登录的形态（Me）不走登录，
 * 令牌装好就读一次（同 P-027：否则定时工作流一次都不读）。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("./workflowScheduleStore", () => ({
  useWorkflowScheduleStore: { getState: () => ({ refresh, refreshTask: vi.fn() }) },
}));
// 任务中心 store 会带进 api/auth（一导入就注册界面事件），其余导出保留原样，只替掉宿主事件。
vi.mock("../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/listen")>()),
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

const { installAccountScopeToken, resetAccountScopeForTest } =
  await import("../../../platform/accountScope");
const { useAuthStore } = await import("../../../stores/authStore");
const { useWorkflowScheduleSync } = await import("./useWorkflowScheduleSync");

const TOKEN = {
  authTenantId: "t",
  principalKey: "p-1",
  storageTenantKey: "st",
  storageUserKey: "p-1",
  generation: 1,
};

describe("useWorkflowScheduleSync 账号作用域", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ isAuthenticated: false, logoutPending: false, scopeRevision: 0 });
  });
  afterEach(() => {
    caps.accountLogin = true;
    resetAccountScopeForTest();
  });

  it("团队版：令牌在但未登录不读；登录后读一次", () => {
    act(() => installAccountScopeToken(TOKEN));
    renderHook(() => useWorkflowScheduleSync());
    expect(refresh).not.toHaveBeenCalled();

    act(() => {
      useAuthStore.setState((state) => ({
        isAuthenticated: true,
        scopeRevision: state.scopeRevision + 1,
      }));
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("没有账号登录的形态（Me）：isAuthenticated 恒为 false，令牌装好就读一次", async () => {
    caps.accountLogin = false;
    act(() => installAccountScopeToken(TOKEN));
    renderHook(() => useWorkflowScheduleSync());
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  });
});
