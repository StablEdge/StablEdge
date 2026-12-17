import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { initI18n } from "../i18n";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  opLogin: vi.fn(),
  opCompanies: vi.fn(),
  opRefresh: vi.fn(),
  opSwitchCompany: vi.fn(),
  opLogout: vi.fn(),
  saveSession: vi.fn(),
  loadSession: vi.fn(),
  clearSession: vi.fn(),
  resetUserStores: vi.fn(),
  saveHistory: vi.fn(),
  loadSelectedCompany: vi.fn<() => unknown>(() => null),
  authManager: {
    setDeviceId: vi.fn(),
    setSessionUsername: vi.fn(),
    setUserUuid: vi.fn(),
    setRefreshToken: vi.fn(),
    setToken: vi.fn(),
    getToken: vi.fn(),
    getUserAccessToken: vi.fn(),
    getEnterpriseToken: vi.fn(),
    getRefreshToken: vi.fn(),
    getUserUuid: vi.fn(),
    getCompanies: vi.fn<() => unknown[]>(() => []),
    getActiveCompany: vi.fn<() => unknown>(() => null),
    establishEnterprise: vi.fn<() => Promise<unknown>>(),
    switchCompany: vi.fn<() => Promise<unknown>>(),
    commitEnterpriseSession: vi.fn(),
    detachSession: vi.fn(),
    onAuthChange: vi.fn(),
    onDeviceConflict: vi.fn(),
    onEnterpriseChanged: vi.fn(),
    clearToken: vi.fn(),
    dropAccessTokens: vi.fn(),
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
    opLogin: mocks.opLogin,
    opCompanies: mocks.opCompanies,
    opRefresh: mocks.opRefresh,
    opSwitchCompany: mocks.opSwitchCompany,
    opLogout: mocks.opLogout,
  };
});
vi.mock("./selectedCompany", () => ({
  loadSelectedCompany: mocks.loadSelectedCompany,
  saveSelectedCompany: vi.fn(),
  clearSelectedCompany: vi.fn(),
}));
vi.mock("./authPersistence", () => ({
  SEVEN_DAYS_MS: 604_800_000,
  canRestoreStoredSession: vi.fn(() => true),
  loadHistory: vi.fn(() => []),
  saveHistory: mocks.saveHistory,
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
  useEnterpriseEntitlementStore: Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) => selector({}),
    {
      getState: () => ({ reset: vi.fn(), refresh: vi.fn() }),
      getInitialState: () => ({}),
      setState: vi.fn(),
    },
  ),
  primeEntitlementFromAdmission: vi.fn(),
  syncEntitlementFromCompany: vi.fn(),
}));
vi.mock("./resetUserStores", () => ({ resetUserStores: mocks.resetUserStores }));

import { useAuthStore } from "./authStore";

function jwt(payload: Record<string, unknown>): string {
  const encoded = btoa(JSON.stringify(payload))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `header.${encoded}.signature`;
}

const company = {
  companyUuid: "co-1",
  companyUserUuid: "mem-1",
  companyName: "Acme",
  shortName: "AC",
  logoUrl: "",
  status: 1,
  companyStatus: 1,
  ownershipDepartment: null,
};

const companyB = {
  ...company,
  companyUuid: "co-2",
  companyUserUuid: "mem-2",
  companyName: "Beta",
};
void companyB;

const enterpriseToken = jwt({
  user_uuid: "user-b",
  company_uuid: "co-1",
  token_type: "enterprise_access",
});

describe("authStore account switch", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.clearSession.mockReset();
    mocks.clearSession.mockResolvedValue(undefined);
    mocks.saveSession.mockReset();
    mocks.saveSession.mockResolvedValue(undefined);
    useAuthStore.setState({
      isAuthenticated: false,
      username: "",
      error: "",
      loading: false,
      companies: [],
      activeCompany: null,
      loginStage: "credentials",
      pendingUsername: "",
      loginCandidates: [],
      selectingCompanyUserUuid: null,
      logoutPending: false,
      logoutFailure: null,
      scopeRevision: 0,
    });
    mocks.invokeCmd.mockImplementation(async (command: string) => {
      if (command === CMD.AUTH_GET_DEVICE_ID) return "device";
      if (command === CMD.AUTH_SET_ACTIVE_IDENTITY) {
        return { relaunchRequired: true, userHash: "account-hash" };
      }
      if (command === CMD.AUTH_APPLY_ACTIVE_IDENTITY) {
        return {
          changed: true,
          revision: 1,
          tenantId: "co-1",
          userHash: "account-hash",
        };
      }
      if (command === CMD.AUTH_CLEAR_ACTIVE_IDENTITY) {
        return {
          changed: true,
          revision: 2,
          tenantId: "default",
          userHash: "device-hash",
        };
      }
      return undefined;
    });
    mocks.loadSession.mockResolvedValue(null);
    mocks.loadSelectedCompany.mockReturnValue(null);
    mocks.opSwitchCompany.mockResolvedValue({
      accessToken: enterpriseToken,
      expiresIn: 3600,
      company,
    });
    mocks.opCompanies.mockResolvedValue([company]);
    mocks.opLogout.mockResolvedValue(undefined);
    mocks.authManager.getEnterpriseToken.mockReturnValue(enterpriseToken);
    mocks.authManager.getCompanies.mockReturnValue([company]);
    mocks.authManager.getActiveCompany.mockReturnValue(company);
    mocks.authManager.getUserAccessToken.mockReturnValue(
      jwt({ user_uuid: "user-b", token_type: "access" }),
    );
    mocks.authManager.getRefreshToken.mockReturnValue("refresh-b");
    mocks.authManager.getUserUuid.mockReturnValue("user-b");
  });

  it("applies the selected company scope without relaunching", async () => {
    mocks.authManager.getUserUuid.mockReturnValue("user-b");
    mocks.authManager.getUserAccessToken.mockReturnValue(
      jwt({ user_uuid: "user-b", token_type: "access" }),
    );
    mocks.authManager.switchCompany.mockResolvedValue(company);

    await expect(useAuthStore.getState().switchCompany("mem-1")).resolves.toBe(true);

    // 切企业的 token 交换在宿主完成；前端不再自己调 userbackend，也不再重装会话
    // （重装会用一份它已经没有的 refresh token 覆盖宿主的）。
    expect(mocks.authManager.switchCompany).toHaveBeenCalledWith("mem-1");
    expect(mocks.opSwitchCompany).not.toHaveBeenCalled();
    expect(mocks.invokeCmd).not.toHaveBeenCalledWith(
      CMD.CREDENTIAL_SESSION_INSTALL,
      expect.anything(),
    );
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.AUTH_SET_ACTIVE_IDENTITY, {
      backendUserId: "user-b",
      tenantId: "co-1",
      legacyBackendUserId: null,
      username: null,
      authIssuer: expect.any(String),
      principalKind: "enterprise",
    });
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.AUTH_APPLY_ACTIVE_IDENTITY);
    expect(mocks.invokeCmd).not.toHaveBeenCalledWith(CMD.APP_RELAUNCH);
    expect(useAuthStore.getState().activeCompany).toEqual(company);
  });

  it("clears the old session before clearing active identity on logout", async () => {
    mocks.clearSession.mockResolvedValue(undefined);
    const calls: string[] = [];
    mocks.clearSession.mockImplementation(async () => {
      calls.push("session");
    });
    mocks.invokeCmd.mockImplementation(async (command: string) => {
      if (command === CMD.AUTH_CLEAR_ACTIVE_IDENTITY) {
        calls.push("identity");
        return {
          changed: true,
          revision: 3,
          tenantId: "default",
          userHash: "device-hash",
        };
      }
      return undefined;
    });

    const pendingDuring = new Promise<void>((resolve) => {
      mocks.clearSession.mockImplementation(async () => {
        expect(useAuthStore.getState().logoutPending).toBe(true);
        calls.push("session");
        resolve();
      });
    });

    const done = useAuthStore.getState().logout();
    await pendingDuring;
    await done;

    expect(calls).toEqual(["session", "identity"]);
    // 服务端会话只能由宿主撤销：前端交出 refresh token 后已无法自己调登出。
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.CREDENTIAL_SESSION_REVOKE, {
      reason: "user logout",
      notifyServer: true,
    });
    expect(mocks.opLogout).not.toHaveBeenCalled();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().scopeRevision).toBe(3);
    expect(useAuthStore.getState().logoutPending).toBe(false);
  });

  it("keeps the blocking failure state when logout cleanup is incomplete", async () => {
    useAuthStore.setState({ isAuthenticated: true });
    mocks.clearSession.mockRejectedValueOnce(new Error("keyring locked"));

    await useAuthStore.getState().logout();

    expect(mocks.invokeCmd).not.toHaveBeenCalledWith(CMD.AUTH_CLEAR_ACTIVE_IDENTITY);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().logoutPending).toBe(false);
    expect(useAuthStore.getState().logoutFailure).toBeTruthy();

    mocks.clearSession.mockResolvedValue(undefined);
    await useAuthStore.getState().logout();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().logoutFailure).toBeNull();
  });

  it("keeps the blocking failure state when Host identity cleanup fails", async () => {
    useAuthStore.setState({ isAuthenticated: true });
    mocks.invokeCmd.mockImplementation(async (command: string) => {
      if (command === CMD.AUTH_CLEAR_ACTIVE_IDENTITY) {
        throw new Error("host busy");
      }
      return undefined;
    });

    await useAuthStore.getState().logout();

    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().logoutPending).toBe(false);
    expect(useAuthStore.getState().logoutFailure).toBeTruthy();
  });
});
