// 回归护栏：启动态会话探测的三态语义。
//
// 曾经的行为是 `validateSessionOrRefresh()` 返回布尔，`/auth/me` 只要不是 200 或
// 401-刷新成功（含后端 5xx、断网、服务器还没路由到）就被当成"会话已过期"，
// 于是清 keyring + resetUserStores——用户侧表现为开发期 HMR 全量重载后
// "莫名其妙自动退出登录"。
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { initI18n } from "../i18n";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  opCompanies: vi.fn(),
  opRefresh: vi.fn(),
  opSwitchCompany: vi.fn(),
  saveSession: vi.fn(),
  loadSession: vi.fn(),
  clearSession: vi.fn(),
  resetUserStores: vi.fn(),
  authManager: {
    setDeviceId: vi.fn(),
    setSessionUsername: vi.fn(),
    setRefreshToken: vi.fn(),
    setToken: vi.fn(),
    getToken: vi.fn(() => "token"),
    getRefreshToken: vi.fn(() => "refresh"),
    onAuthChange: vi.fn(),
    onDeviceConflict: vi.fn(),
    onEnterpriseChanged: vi.fn(),
    clearToken: vi.fn(),
    dropAccessTokens: vi.fn(),
    getUserAccessToken: vi.fn(() => "token"),
    getEnterpriseToken: vi.fn(),
    getCompanies: vi.fn(() => []),
    getActiveCompany: vi.fn(() => null),
    setUserUuid: vi.fn(),
    switchCompany: vi.fn(),
    commitEnterpriseSession: vi.fn(),
    detachSession: vi.fn(),
    validateSession: vi.fn(),
  },
}));

vi.mock("../platform/invoke", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../platform/invoke")>();
  return { ...actual, invokeCmd: mocks.invokeCmd };
});
vi.mock("../api/client", () => ({
  apiClient: { post: vi.fn(), get: vi.fn(), baseUrl: "http://x/api/v1" },
}));
vi.mock("../api/entitlement", () => ({
  fetchEntitlementWithToken: vi.fn(async () => ({
    canUseAgent: true,
    canStartInference: true,
    denialCodes: [],
    ownershipDepartment: null,
    quota: null,
    extensionOptions: [],
    evaluatedAt: null,
  })),
}));
vi.mock("../api/auth", () => ({ authManager: mocks.authManager }));
vi.mock("../api/auth/userBackend", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/auth/userBackend")>();
  return {
    ...actual,
    opLogin: vi.fn(),
    opLogout: vi.fn(),
    opCompanies: mocks.opCompanies,
    opRefresh: mocks.opRefresh,
    opSwitchCompany: mocks.opSwitchCompany,
  };
});
vi.mock("./selectedCompany", () => ({
  loadSelectedCompany: vi.fn(() => null),
  saveSelectedCompany: vi.fn(),
  clearSelectedCompany: vi.fn(),
}));
vi.mock("./resetUserStores", () => ({ resetUserStores: mocks.resetUserStores }));
vi.mock("./authPersistence", () => ({
  SEVEN_DAYS_MS: 604_800_000,
  canRestoreStoredSession: vi.fn(() => true),
  loadHistory: vi.fn(() => []),
  saveHistory: vi.fn(),
  saveSession: mocks.saveSession,
  loadSession: mocks.loadSession,
  clearSession: mocks.clearSession,
  migrateLegacyToKeyring: vi.fn(),
  clearLegacyLocalStorage: vi.fn(),
  markSessionInvalidated: vi.fn(),
  clearSessionInvalidated: vi.fn(),
  isSessionInvalidated: vi.fn(() => false),
}));
vi.mock("./enterpriseEntitlementStore", () => ({
  useEnterpriseEntitlementStore: {
    getState: () => ({ reset: vi.fn(), refresh: vi.fn() }),
  },
  primeEntitlementFromAdmission: vi.fn(),
  syncEntitlementFromCompany: vi.fn(),
}));

import { UserBackendError } from "../api/auth/userBackend";
import { useAuthStore } from "./authStore";

function jwt(payload: Record<string, unknown>): string {
  const encoded = btoa(JSON.stringify(payload))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `header.${encoded}.signature`;
}

describe("authStore session probe outcomes", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.clearSession.mockReset();
    mocks.clearSession.mockResolvedValue(undefined);
    useAuthStore.setState({
      isAuthenticated: false,
      username: "",
      error: "",
      loading: false,
      loginStage: "credentials",
      loginCandidates: [],
      pendingUsername: "",
      selectingCompanyUserUuid: null,
      logoutPending: false,
      logoutFailure: null,
    });
    mocks.invokeCmd.mockImplementation(async (command: string) => {
      if (command === CMD.AUTH_GET_DEVICE_ID) return "device";
      if (command === CMD.AUTH_SET_ACTIVE_IDENTITY) {
        return { relaunchRequired: false, userHash: "same-hash" };
      }
      if (command === CMD.AUTH_APPLY_ACTIVE_IDENTITY) {
        return {
          changed: false,
          revision: 0,
          tenantId: "co-1",
          userHash: "same-hash",
        };
      }
      if (command === CMD.AUTH_CLEAR_ACTIVE_IDENTITY) {
        return {
          changed: true,
          revision: 1,
          tenantId: "default",
          userHash: "device-hash",
        };
      }
      return undefined;
    });
    mocks.loadSession.mockResolvedValue({
      accessToken: jwt({ user_uuid: "backend-user", company_uuid: "co-1" }),
      refreshToken: "refresh",
      username: "account",
      savedAt: Date.now(),
    });
    mocks.clearSession.mockResolvedValue(true);
  });

  it("keeps the restored session when the probe is inconclusive", async () => {
    mocks.opCompanies.mockRejectedValue(new UserBackendError(0, 0, "offline"));

    await expect(useAuthStore.getState().tryRestoreSession()).resolves.toBe(false);

    expect(mocks.authManager.clearToken).not.toHaveBeenCalled();
    expect(mocks.clearSession).not.toHaveBeenCalled();
    expect(mocks.resetUserStores).not.toHaveBeenCalled();
    expect(mocks.authManager.setToken).not.toHaveBeenCalled();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().error).toBe("无法连接登录服务器，请检查网络后重试。");
  });

  it("signs out only when the probe says the session is invalid", async () => {
    mocks.opCompanies.mockRejectedValue(new UserBackendError(401, 401, "expired"));
    mocks.opRefresh.mockRejectedValue(new UserBackendError(4219, 401, "expired"));

    await expect(useAuthStore.getState().tryRestoreSession()).resolves.toBe(false);

    expect(mocks.clearSession).toHaveBeenCalled();
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.AUTH_CLEAR_ACTIVE_IDENTITY);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });
});
