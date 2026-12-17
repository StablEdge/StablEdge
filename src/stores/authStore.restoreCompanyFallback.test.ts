import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { logger } from "../platform/log";
import { initI18n } from "../i18n";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  opCompanies: vi.fn(),
  opRefresh: vi.fn(),
  opSwitchCompany: vi.fn(),
  opLogout: vi.fn(),
  loadSession: vi.fn(),
  clearSession: vi.fn(),
  resetUserStores: vi.fn(),
  loadSelectedCompany: vi.fn<() => unknown>(() => null),
  saveSelectedCompany: vi.fn(),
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
    opCompanies: mocks.opCompanies,
    opRefresh: mocks.opRefresh,
    opSwitchCompany: mocks.opSwitchCompany,
    opLogout: mocks.opLogout,
  };
});
vi.mock("./selectedCompany", () => ({
  loadSelectedCompany: mocks.loadSelectedCompany,
  saveSelectedCompany: mocks.saveSelectedCompany,
  clearSelectedCompany: vi.fn(),
}));
vi.mock("./authPersistence", () => ({
  SEVEN_DAYS_MS: 604_800_000,
  canRestoreStoredSession: vi.fn(() => true),
  loadHistory: vi.fn(() => []),
  saveHistory: vi.fn(),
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
import { RESTORE_COMPANY_LOG } from "./authRestoreCompanyFallback";

function jwt(payload: Record<string, unknown>): string {
  const encoded = btoa(JSON.stringify(payload))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `header.${encoded}.signature`;
}

const companyA = {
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
  ...companyA,
  companyUuid: "co-2",
  companyUserUuid: "mem-2",
  companyName: "Beta",
};

/** 宿主当前身份；每条用例前重置为已处在 user-b / co-2 的作用域里。 */
let hostIdentity: () => unknown = () => null;

async function hostCommand(command: string): Promise<unknown> {
  if (command === CMD.AUTH_GET_DEVICE_ID) return "device";
  if (command === CMD.AUTH_GET_ACTIVE_IDENTITY) return hostIdentity();
  if (command === CMD.AUTH_SET_ACTIVE_IDENTITY) {
    return { relaunchRequired: false, userHash: "account-hash" };
  }
  if (command === CMD.AUTH_APPLY_ACTIVE_IDENTITY) {
    return { changed: false, revision: 0, tenantId: "co-2", userHash: "account-hash" };
  }
  if (command === CMD.AUTH_CLEAR_ACTIVE_IDENTITY) {
    return { changed: true, revision: 2, tenantId: "default", userHash: "device-hash" };
  }
  return undefined;
}

function activeIdentityReads(): number {
  const isRead = ([command]: unknown[]) => command === CMD.AUTH_GET_ACTIVE_IDENTITY;
  return mocks.invokeCmd.mock.calls.filter(isRead).length;
}

describe("tryRestoreSession company fallback", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    hostIdentity = () => ({ user_id: "user-b", tenant_id: "co-2", device_id: "device" });
    mocks.clearSession.mockReset();
    mocks.clearSession.mockResolvedValue(undefined);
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
    mocks.loadSession.mockResolvedValue({
      accessToken: jwt({ user_uuid: "user-b", token_type: "access" }),
      refreshToken: "refresh-b",
      username: "account-b",
      savedAt: Date.now(),
    });
    mocks.loadSelectedCompany.mockReturnValue(null);
    mocks.opCompanies.mockResolvedValue([companyA, companyB]);
    mocks.opSwitchCompany.mockResolvedValue({
      accessToken: jwt({ user_uuid: "user-b", company_uuid: "co-2" }),
      expiresIn: 3600,
      company: companyB,
    });
  });

  it("记住的企业为空时按宿主当前身份直接进企业，不清会话并写回记住的企业", async () => {
    const warn = vi.spyOn(logger, "warn");

    await expect(useAuthStore.getState().tryRestoreSession()).resolves.toBe(true);

    expect(activeIdentityReads()).toBe(1);
    expect(mocks.opSwitchCompany).toHaveBeenCalledWith(
      { companyUserUuid: "mem-2", companyUuid: "co-2" },
      expect.anything(),
    );
    expect(mocks.clearSession).not.toHaveBeenCalled();
    expect(mocks.invokeCmd).not.toHaveBeenCalledWith(CMD.AUTH_CLEAR_ACTIVE_IDENTITY);
    expect(mocks.saveSelectedCompany).toHaveBeenCalledWith({
      userUuid: "user-b",
      companyUuid: "co-2",
      companyUserUuid: "mem-2",
    });
    expect(useAuthStore.getState().loginStage).toBe("credentials");
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    const hit = warn.mock.calls.find(([tag]) => tag === RESTORE_COMPANY_LOG.FALLBACK_HIT);
    expect(hit?.[1]).toEqual({
      hasRemembered: false,
      rememberedUserMatch: false,
      listedCount: 2,
      fallbackTried: true,
      fallbackHit: true,
    });
  });

  it("宿主身份里的企业不在列表里时进选企业页，日志不带标识", async () => {
    hostIdentity = () => ({ user_id: "user-b", tenant_id: "co-gone", device_id: "device" });
    const warn = vi.spyOn(logger, "warn");

    await expect(useAuthStore.getState().tryRestoreSession()).resolves.toBe(false);

    expect(useAuthStore.getState().loginStage).toBe("company_selection");
    expect(useAuthStore.getState().loginCandidates).toHaveLength(2);
    expect(mocks.clearSession).toHaveBeenCalled();
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.AUTH_CLEAR_ACTIVE_IDENTITY);
    expect(mocks.opSwitchCompany).not.toHaveBeenCalled();
    expect(mocks.saveSelectedCompany).not.toHaveBeenCalled();
    const logged = warn.mock.calls.find(([tag]) => tag === RESTORE_COMPANY_LOG.SELECTION_REQUIRED);
    expect(logged?.[1]).toEqual({
      hasRemembered: false,
      rememberedUserMatch: false,
      listedCount: 2,
      fallbackTried: true,
      fallbackHit: false,
    });
    const text = JSON.stringify(logged);
    for (const secret of ["user-b", "co-", "mem-", "account-b", "Acme", "Beta"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("宿主身份属于别的账号时进选企业页", async () => {
    hostIdentity = () => ({ user_id: "user-a", tenant_id: "co-2", device_id: "device" });

    await expect(useAuthStore.getState().tryRestoreSession()).resolves.toBe(false);

    expect(useAuthStore.getState().loginStage).toBe("company_selection");
    expect(mocks.opSwitchCompany).not.toHaveBeenCalled();
  });

  it("读宿主身份抛错时进选企业页", async () => {
    hostIdentity = () => {
      throw new Error("host unavailable");
    };

    await expect(useAuthStore.getState().tryRestoreSession()).resolves.toBe(false);

    expect(activeIdentityReads()).toBe(1);
    expect(useAuthStore.getState().loginStage).toBe("company_selection");
    expect(useAuthStore.getState().loginCandidates).toHaveLength(2);
    expect(mocks.clearSession).toHaveBeenCalled();
    expect(mocks.opSwitchCompany).not.toHaveBeenCalled();
  });

  it("记住的企业正常时不读宿主身份", async () => {
    mocks.loadSelectedCompany.mockReturnValue({
      userUuid: "user-b",
      companyUuid: "co-2",
      companyUserUuid: "mem-2",
    });

    await expect(useAuthStore.getState().tryRestoreSession()).resolves.toBe(true);

    expect(activeIdentityReads()).toBe(0);
    expect(mocks.opSwitchCompany).toHaveBeenCalledWith(
      { companyUserUuid: "mem-2", companyUuid: "co-2" },
      expect.anything(),
    );
    expect(mocks.clearSession).not.toHaveBeenCalled();
  });
});
