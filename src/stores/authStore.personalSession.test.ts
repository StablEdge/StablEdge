/**
 * Q-305 个人账号：一家企业都没有时登录 / 恢复都提交个人会话（对齐稿 §2）。
 */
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
  loadSession: vi.fn(),
  clearSession: vi.fn(),
  resetUserStores: vi.fn(),
  saveHistory: vi.fn(),
  fetchEntitlementWithToken: vi.fn(),
  authManager: {
    setDeviceId: vi.fn(),
    getToken: vi.fn(),
    getUserAccessToken: vi.fn(),
    getEnterpriseToken: vi.fn(),
    getUserUuid: vi.fn(),
    getCompanies: vi.fn<() => unknown[]>(() => []),
    getActiveCompany: vi.fn<() => unknown>(() => null),
    commitEnterpriseSession: vi.fn(),
    commitPersonalSession: vi.fn(),
    isPersonalSession: vi.fn(() => false),
    detachSession: vi.fn(),
    onAuthChange: vi.fn(),
    onDeviceConflict: vi.fn(),
    onEnterpriseChanged: vi.fn(),
    clearToken: vi.fn(),
    dropAccessTokens: vi.fn(),
    serverBaseUrl: "http://x",
    agentUrl: "http://dab",
    deviceId: "device",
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
  loadSelectedCompany: vi.fn(() => null),
  saveSelectedCompany: vi.fn(),
  clearSelectedCompany: vi.fn(),
}));
vi.mock("./authPersistence", () => ({
  SEVEN_DAYS_MS: 604_800_000,
  canRestoreStoredSession: vi.fn(() => true),
  loadHistory: vi.fn(() => []),
  saveHistory: mocks.saveHistory,
  saveSession: vi.fn(),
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

const userToken = jwt({ user_uuid: "user-p", token_type: "access" });

const disabledCompany = {
  companyUuid: "co-x",
  companyUserUuid: "mem-x",
  companyName: "Gone",
  shortName: "",
  logoUrl: "",
  // 成员已停用（Q-307 甲：全部停用、已离职也按个人登录）。
  status: 0,
  companyStatus: 1,
  ownershipDepartment: null,
};

async function hostCommand(command: string): Promise<unknown> {
  if (command === CMD.AUTH_GET_DEVICE_ID) return "device";
  if (command === CMD.AUTH_SET_ACTIVE_IDENTITY) {
    return { relaunchRequired: false, userHash: "account-hash" };
  }
  if (command === CMD.AUTH_APPLY_ACTIVE_IDENTITY) {
    return { changed: true, revision: 1, tenantId: "personal", userHash: "account-hash" };
  }
  if (command === CMD.AUTH_CLEAR_ACTIVE_IDENTITY) {
    return { changed: true, revision: 2, tenantId: "default", userHash: "device-hash" };
  }
  return undefined;
}

function loginResult(companies: unknown[]) {
  return {
    accessToken: userToken,
    refreshToken: "refresh-p",
    expiresIn: 3600,
    refreshExpiresAt: "2030-01-01T00:00:00Z",
    refreshExpiresIn: 0,
    refreshTtlDays: 7,
    companies,
    userUuid: "user-p",
    username: "person",
    realPersonVerified: false,
    mustChangePassword: false,
  };
}

function expectPersonalHandoff() {
  expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.AUTH_SET_ACTIVE_IDENTITY, {
    backendUserId: "user-p",
    tenantId: "personal",
    legacyBackendUserId: null,
    username: "person",
    authIssuer: expect.any(String),
    principalKind: "personal",
  });
  expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.CREDENTIAL_SESSION_INSTALL, {
    payload: expect.objectContaining({
      userUuid: "user-p",
      userAccess: userToken,
      refreshToken: "refresh-p",
      enterpriseAccess: null,
      companyUuid: null,
      companyUserUuid: null,
    }),
  });
  expect(mocks.authManager.commitPersonalSession).toHaveBeenCalledWith({
    userAccess: userToken,
    username: "person",
    userUuid: "user-p",
  });
  expect(mocks.authManager.commitEnterpriseSession).not.toHaveBeenCalled();
  // 个人身份不因准入结果拦登录，也不在登录时查企业权益。
  expect(mocks.fetchEntitlementWithToken).not.toHaveBeenCalled();
  const state = useAuthStore.getState();
  expect(state.isAuthenticated).toBe(true);
  expect(state.principalKind).toBe("personal");
  expect(state.activeCompany).toBeNull();
  expect(state.companies).toEqual([]);
  expect(state.error).toBe("");
}

describe("authStore personal session (Q-305)", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.clearSession.mockResolvedValue(undefined);
    mocks.invokeCmd.mockImplementation(hostCommand);
    mocks.loadSession.mockResolvedValue(null);
    mocks.opLogout.mockResolvedValue(undefined);
    useAuthStore.setState({
      isAuthenticated: false,
      username: "",
      error: "",
      loading: false,
      companies: [],
      activeCompany: null,
      principalKind: null,
      loginStage: "credentials",
      pendingUsername: "",
      loginCandidates: [],
      selectingCompanyUserUuid: null,
      logoutPending: false,
      logoutFailure: null,
      scopeRevision: 0,
    });
  });

  it("登录：一家企业都没有时提交个人会话，不再报「尚未加入任何企业」", async () => {
    mocks.opLogin.mockResolvedValue(loginResult([]));

    await expect(useAuthStore.getState().submitCredentials("person", "pw", 7)).resolves.toBe(
      "authenticated",
    );

    expect(mocks.saveHistory).toHaveBeenCalledWith("person");
    expect(mocks.opSwitchCompany).not.toHaveBeenCalled();
    expectPersonalHandoff();
  });

  it("登录：企业成员全部停用时同样按个人登录（Q-307 甲）", async () => {
    mocks.opLogin.mockResolvedValue(loginResult([disabledCompany]));

    await expect(useAuthStore.getState().login("person", "pw", 7)).resolves.toBe(true);

    expectPersonalHandoff();
  });

  it("登录：移交宿主失败时回滚作用域，回登录页", async () => {
    mocks.opLogin.mockResolvedValue(loginResult([]));
    mocks.invokeCmd.mockImplementation(async (command: string) => {
      if (command === CMD.CREDENTIAL_SESSION_INSTALL) throw new Error("install failed");
      return hostCommand(command);
    });

    await expect(useAuthStore.getState().login("person", "pw", 7)).resolves.toBe(false);

    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.AUTH_CLEAR_ACTIVE_IDENTITY);
    expect(mocks.authManager.commitPersonalSession).not.toHaveBeenCalled();
    const state = useAuthStore.getState();
    expect(state.isAuthenticated).toBe(false);
    expect(state.principalKind).toBeNull();
    expect(state.loading).toBe(false);
    expect(state.error).not.toBe("");
  });

  it("恢复：探测到企业列表为空时恢复成个人会话", async () => {
    mocks.loadSession.mockResolvedValue({
      accessToken: userToken,
      refreshToken: "refresh-p",
      refreshExpiresAt: "2030-01-01T00:00:00Z",
      username: "person",
      savedAt: Date.now(),
    });
    mocks.opCompanies.mockResolvedValue([]);

    await expect(useAuthStore.getState().tryRestoreSession()).resolves.toBe(true);

    expect(mocks.clearSession).not.toHaveBeenCalled();
    expectPersonalHandoff();
  });
});
