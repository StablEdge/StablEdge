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
    deviceId: "device",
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
  sub: "412",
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

  it("applies the new identity before persisting its session", async () => {
    const accessToken = jwt({ user_uuid: "user-b", token_type: "access" });
    mocks.opLogin.mockResolvedValue({
      accessToken,
      refreshToken: "refresh-b",
      expiresIn: 3600,
      refreshExpiresAt: "2026-09-30T00:00:00Z",
      refreshExpiresIn: 0,
      refreshTtlDays: 7,
      companies: [company],
      userUuid: "user-b",
      username: "account-b",
      realPersonVerified: true,
    });

    await expect(useAuthStore.getState().login("account-b", "secret", 30)).resolves.toBe(true);

    expect(mocks.opLogin).toHaveBeenCalledWith(
      expect.objectContaining({ refreshTtlDays: 30 }),
      expect.anything(),
    );
    expect(mocks.authManager.setToken).not.toHaveBeenCalled();
    expect(mocks.authManager.establishEnterprise).not.toHaveBeenCalled();
    expect(mocks.opSwitchCompany).toHaveBeenCalledWith(
      { companyUserUuid: "mem-1", companyUuid: "co-1" },
      expect.objectContaining({ token: accessToken, deviceId: "device" }),
    );
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.AUTH_SET_ACTIVE_IDENTITY, {
      backendUserId: "user-b",
      tenantId: "co-1",
      legacyBackendUserId: "412",
      username: "account-b",
      authIssuer: expect.any(String),
      principalKind: "enterprise",
    });
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.AUTH_APPLY_ACTIVE_IDENTITY);
    // 会话移交宿主而不是前端写 keyring：refresh token 从此只存在于宿主进程。
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.CREDENTIAL_SESSION_INSTALL, {
      payload: expect.objectContaining({
        userAccess: accessToken,
        refreshToken: "refresh-b",
        refreshExpiresAt: "2026-09-30T00:00:00Z",
        username: "account-b",
        enterpriseAccess: enterpriseToken,
        companyUserUuid: "mem-1",
      }),
    });
    expect(mocks.saveSession).not.toHaveBeenCalled();
    expect(mocks.authManager.commitEnterpriseSession).toHaveBeenCalled();
    expect(mocks.invokeCmd).not.toHaveBeenCalledWith(CMD.APP_RELAUNCH);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().scopeRevision).toBe(1);
  });

  it("keeps an unentitled member on the login page without committing a session", async () => {
    const accessToken = jwt({ user_uuid: "user-b", token_type: "access" });
    mocks.opLogin.mockResolvedValue({
      accessToken,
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
    mocks.fetchEntitlementWithToken.mockResolvedValueOnce({
      canUseAgent: false,
      canStartInference: false,
      denialCodes: ["AGENT_ACCESS_DENIED"],
      ownershipDepartment: null,
      quota: null,
      extensionOptions: [],
      evaluatedAt: null,
    });

    await expect(useAuthStore.getState().login("account-b", "secret", 30)).resolves.toBe(false);

    expect(mocks.fetchEntitlementWithToken).toHaveBeenCalledWith(enterpriseToken);
    expect(mocks.authManager.commitEnterpriseSession).not.toHaveBeenCalled();
    expect(mocks.invokeCmd).not.toHaveBeenCalledWith(
      CMD.CREDENTIAL_SESSION_INSTALL,
      expect.anything(),
    );
    expect(mocks.invokeCmd).not.toHaveBeenCalledWith(
      CMD.AUTH_SET_ACTIVE_IDENTITY,
      expect.anything(),
    );
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().loginStage).toBe("credentials");
    expect(useAuthStore.getState().error).toBe("你在Acme没有使用权限");
  });

  it("deduplicates one affiliation and never exposes the multi-affiliation page", async () => {
    const accessToken = jwt({ user_uuid: "user-b", token_type: "access" });
    mocks.opLogin.mockResolvedValue({
      accessToken,
      refreshToken: "refresh-b",
      expiresIn: 3600,
      refreshExpiresAt: "",
      refreshExpiresIn: 0,
      refreshTtlDays: 7,
      companies: [
        company,
        {
          ...company,
          companyUserUuid: "duplicate-membership",
        },
      ],
      userUuid: "user-b",
      username: "account-b",
      realPersonVerified: true,
    });
    let finishSwitch!: () => void;
    mocks.opSwitchCompany.mockReturnValue(
      new Promise((resolve) => {
        finishSwitch = () =>
          resolve({
            accessToken: enterpriseToken,
            expiresIn: 3600,
            company,
          });
      }),
    );

    const login = useAuthStore.getState().submitCredentials("account-b", "secret", 30);
    await vi.waitFor(() => expect(mocks.opSwitchCompany).toHaveBeenCalledOnce());

    expect(useAuthStore.getState().loginStage).toBe("credentials");
    expect(useAuthStore.getState().loginCandidates).toEqual([]);
    expect(mocks.resetUserStores).not.toHaveBeenCalled();

    finishSwitch();
    await expect(login).resolves.toBe("authenticated");
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
  });

  it("holds a pending login for multiple companies without writing a session", async () => {
    const accessToken = jwt({ user_uuid: "user-b", token_type: "access" });
    mocks.opLogin.mockResolvedValue({
      accessToken,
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

    await expect(
      useAuthStore.getState().submitCredentials("account-b", "secret", 30),
    ).resolves.toBe("selection_required");

    expect(mocks.opSwitchCompany).not.toHaveBeenCalled();
    expect(mocks.invokeCmd).not.toHaveBeenCalledWith(
      CMD.CREDENTIAL_SESSION_INSTALL,
      expect.anything(),
    );
    expect(mocks.invokeCmd).not.toHaveBeenCalledWith(
      CMD.AUTH_SET_ACTIVE_IDENTITY,
      expect.anything(),
    );
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().loginStage).toBe("company_selection");
    expect(useAuthStore.getState().loginCandidates).toHaveLength(2);
  });

  it("selects a pending company and then persists the session", async () => {
    const accessToken = jwt({ user_uuid: "user-b", token_type: "access" });
    mocks.opLogin.mockResolvedValue({
      accessToken,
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
    mocks.opSwitchCompany.mockResolvedValue({
      accessToken: jwt({
        user_uuid: "user-b",
        company_uuid: "co-2",
        token_type: "enterprise_access",
      }),
      expiresIn: 3600,
      company: companyB,
    });

    await expect(useAuthStore.getState().selectLoginCompany("mem-2")).resolves.toBe(true);
    expect(mocks.opSwitchCompany).toHaveBeenCalledWith(
      { companyUserUuid: "mem-2", companyUuid: "co-2" },
      expect.objectContaining({ token: accessToken, deviceId: "device" }),
    );
    expect(mocks.authManager.commitEnterpriseSession).toHaveBeenCalled();
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().activeCompany).toEqual(companyB);
  });
});
