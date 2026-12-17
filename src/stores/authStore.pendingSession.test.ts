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
  fetchEntitlementWithToken: vi.fn(),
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
  fetchEntitlementWithToken: mocks.fetchEntitlementWithToken,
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

const enterpriseToken = jwt({
  user_uuid: "user-b",
  company_uuid: "co-1",
  token_type: "enterprise_access",
});

async function hostCommand(command: string): Promise<unknown> {
  if (command === CMD.AUTH_GET_DEVICE_ID) return "device";
  if (command === CMD.AUTH_SET_ACTIVE_IDENTITY) {
    return { relaunchRequired: true, userHash: "account-hash" };
  }
  if (command === CMD.AUTH_APPLY_ACTIVE_IDENTITY) {
    return { changed: true, revision: 1, tenantId: "co-1", userHash: "account-hash" };
  }
  if (command === CMD.AUTH_CLEAR_ACTIVE_IDENTITY) {
    return { changed: true, revision: 2, tenantId: "default", userHash: "device-hash" };
  }
  return undefined;
}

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
    mocks.fetchEntitlementWithToken.mockReset();
    mocks.fetchEntitlementWithToken.mockResolvedValue({
      canUseAgent: true,
      canStartInference: true,
      denialCodes: [],
      ownershipDepartment: null,
      quota: null,
      extensionOptions: [],
      evaluatedAt: null,
    });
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
    mocks.invokeCmd.mockImplementation(hostCommand);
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

  it("rolls back the Host identity when session persistence fails after switching", async () => {
    mocks.opLogin.mockResolvedValue({
      accessToken: jwt({ user_uuid: "user-b", token_type: "access" }),
      refreshToken: "refresh-b",
      expiresIn: 3600,
      refreshExpiresAt: "",
      refreshExpiresIn: 0,
      refreshTtlDays: 7,
      companies: [company],
      userUuid: "user-b",
      username: "account-b",
      realPersonVerified: true,
    });
    // 移交宿主失败等价于旧的"写 keyring 失败"：作用域已切，会话没落地，必须回滚。
    mocks.invokeCmd.mockImplementation(async (command: string) => {
      if (command === CMD.CREDENTIAL_SESSION_INSTALL) throw new Error("keyring unavailable");
      return hostCommand(command);
    });

    await expect(useAuthStore.getState().login("account-b", "secret", 30)).resolves.toBe(false);

    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.AUTH_SET_ACTIVE_IDENTITY, {
      backendUserId: "user-b",
      tenantId: "co-1",
      legacyBackendUserId: null,
      username: "account-b",
      authIssuer: expect.any(String),
      principalKind: "enterprise",
    });
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.AUTH_CLEAR_ACTIVE_IDENTITY);
    expect(mocks.authManager.detachSession).toHaveBeenCalled();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().loginStage).toBe("credentials");
  });

  it("cancels a pending login without persisting a session", async () => {
    mocks.opLogin.mockResolvedValue({
      accessToken: jwt({ user_uuid: "user-b", token_type: "access" }),
      refreshToken: "refresh-b",
      expiresIn: 3600,
      refreshExpiresAt: "",
      refreshExpiresIn: 0,
      refreshTtlDays: 7,
      companies: [company, companyB],
      userUuid: "user-b",
      username: "account-b",
      realPersonVerified: true,
    });
    await useAuthStore.getState().submitCredentials("account-b", "secret", 7);
    expect(mocks.opLogin).toHaveBeenCalledWith(
      expect.objectContaining({ refreshTtlDays: 7 }),
      expect.anything(),
    );
    await useAuthStore.getState().cancelPendingLogin();

    expect(mocks.opLogout).toHaveBeenCalled();
    expect(mocks.saveSession).not.toHaveBeenCalled();
    expect(useAuthStore.getState().loginStage).toBe("credentials");
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().pendingUsername).toBe("account-b");
  });

  it("returns to credentials without waiting for the pending server logout", async () => {
    mocks.opLogin.mockResolvedValue({
      accessToken: jwt({ user_uuid: "user-b", token_type: "access" }),
      refreshToken: "refresh-b",
      expiresIn: 3600,
      refreshExpiresAt: "",
      refreshExpiresIn: 0,
      refreshTtlDays: 7,
      companies: [company, companyB],
      userUuid: "user-b",
      username: "account-b",
      realPersonVerified: true,
    });
    await useAuthStore.getState().submitCredentials("account-b", "secret", 30);
    mocks.opLogout.mockImplementation(() => new Promise<void>(() => {}));

    await expect(useAuthStore.getState().cancelPendingLogin()).resolves.toBeUndefined();
    expect(useAuthStore.getState().loginStage).toBe("credentials");
    expect(useAuthStore.getState().loginCandidates).toEqual([]);
  });

  it("migrates an existing device-scoped session before restoring it", async () => {
    const accessToken = jwt({ user_uuid: "legacy-backend-user" });
    mocks.loadSession.mockResolvedValue({
      accessToken,
      refreshToken: "legacy-refresh",
      username: "legacy-account",
      savedAt: Date.now(),
      refreshExpiresAt: "2026-09-30T00:00:00Z",
    });
    mocks.loadSelectedCompany.mockReturnValue({
      userUuid: "legacy-backend-user",
      companyUuid: "co-1",
      companyUserUuid: "mem-1",
    });

    mocks.opSwitchCompany.mockResolvedValue({
      accessToken: jwt({
        user_uuid: "legacy-backend-user",
        company_uuid: "co-1",
        token_type: "enterprise_access",
      }),
      expiresIn: 3600,
      company,
    });
    await expect(useAuthStore.getState().tryRestoreSession()).resolves.toBe(true);

    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.AUTH_SET_ACTIVE_IDENTITY, {
      backendUserId: "legacy-backend-user",
      tenantId: "co-1",
      legacyBackendUserId: null,
      // keyring 会话里的登录名必须原样交给宿主：升级后它是认领旧数据根的依据。
      username: "legacy-account",
      authIssuer: expect.any(String),
      principalKind: "enterprise",
    });
    await vi.waitFor(() =>
      expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.CREDENTIAL_SESSION_INSTALL, {
        payload: expect.objectContaining({
          userAccess: accessToken,
          refreshToken: "legacy-refresh",
          refreshExpiresAt: "2026-09-30T00:00:00Z",
          username: "legacy-account",
        }),
      }),
    );
    expect(mocks.invokeCmd).not.toHaveBeenCalledWith(CMD.APP_RELAUNCH);
    expect(mocks.authManager.setToken).not.toHaveBeenCalled();
    expect(mocks.opCompanies).toHaveBeenCalled();
    expect(mocks.opSwitchCompany).toHaveBeenCalled();
  });

  it("clears a restored session when entitlement no longer allows Agent access", async () => {
    const accessToken = jwt({ user_uuid: "user-b", token_type: "access" });
    mocks.loadSession.mockResolvedValue({
      accessToken,
      refreshToken: "refresh-b",
      username: "account-b",
      savedAt: Date.now(),
    });
    mocks.loadSelectedCompany.mockReturnValue({
      userUuid: "user-b",
      companyUuid: "co-1",
      companyUserUuid: "mem-1",
    });
    mocks.fetchEntitlementWithToken.mockResolvedValueOnce({
      canUseAgent: false,
      canStartInference: false,
      denialCodes: ["AGENT_ACCESS_DENIED"],
      ownershipDepartment: null,
      quota: null,
      extensionOptions: [],
      evaluatedAt: null,
    });

    await expect(useAuthStore.getState().tryRestoreSession()).resolves.toBe(false);

    expect(mocks.clearSession).toHaveBeenCalled();
    expect(mocks.authManager.commitEnterpriseSession).not.toHaveBeenCalled();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().error).toBe("你在Acme没有使用权限");
  });

  it("reopens company selection when the remembered affiliation is gone", async () => {
    const accessToken = jwt({ user_uuid: "user-b", token_type: "access" });
    mocks.loadSession.mockResolvedValue({
      accessToken,
      refreshToken: "refresh-b",
      username: "account-b",
      savedAt: Date.now(),
    });
    mocks.loadSelectedCompany.mockReturnValue({
      userUuid: "user-b",
      companyUuid: "missing",
      companyUserUuid: "gone",
    });
    mocks.opCompanies.mockResolvedValue([company, companyB]);

    await expect(useAuthStore.getState().tryRestoreSession()).resolves.toBe(false);

    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().loginCandidates).toHaveLength(2);
    expect(mocks.authManager.setToken).not.toHaveBeenCalled();
    expect(mocks.opSwitchCompany).not.toHaveBeenCalled();
  });

  it("restores a duplicated single affiliation without clearing its workspace scope", async () => {
    const accessToken = jwt({ user_uuid: "user-b", token_type: "access" });
    mocks.loadSession.mockResolvedValue({
      accessToken,
      refreshToken: "refresh-b",
      username: "account-b",
      savedAt: Date.now(),
    });
    mocks.loadSelectedCompany.mockReturnValue({
      userUuid: "user-b",
      companyUuid: "co-1",
      companyUserUuid: "duplicate-membership",
    });
    mocks.opCompanies.mockResolvedValue([
      company,
      { ...company, companyUserUuid: "duplicate-membership" },
    ]);
    mocks.invokeCmd.mockImplementation(async (command: string) => {
      if (command === CMD.AUTH_GET_DEVICE_ID) return "device";
      if (command === CMD.AUTH_SET_ACTIVE_IDENTITY) {
        return { relaunchRequired: false, userHash: "account-hash" };
      }
      if (command === CMD.AUTH_APPLY_ACTIVE_IDENTITY) {
        return {
          changed: false,
          revision: 0,
          tenantId: "co-1",
          userHash: "account-hash",
        };
      }
      return undefined;
    });

    await expect(useAuthStore.getState().tryRestoreSession()).resolves.toBe(true);

    expect(useAuthStore.getState().loginStage).toBe("credentials");
    expect(useAuthStore.getState().loginCandidates).toEqual([]);
    expect(mocks.invokeCmd).not.toHaveBeenCalledWith(CMD.AUTH_CLEAR_ACTIVE_IDENTITY);
    expect(mocks.resetUserStores).not.toHaveBeenCalled();
  });
});
