import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { initI18n } from "../i18n";

const CLEARED_SCOPE_REVISION = 4;

const mocks = vi.hoisted(() => {
  const calls: string[] = [];
  return {
    calls,
    invokeCmd: vi.fn(),
    clearSession: vi.fn(),
    resetUserStores: vi.fn(),
    authManager: {
      getEnterpriseToken: vi.fn(() => null),
      getUserUuid: vi.fn(() => "user-a"),
      getCompanies: vi.fn(() => []),
      getActiveCompany: vi.fn(() => null),
      onAuthChange: vi.fn(),
      onDeviceConflict: vi.fn(),
      onEnterpriseChanged: vi.fn(),
      dropAccessTokens: vi.fn(() => {
        calls.push("dropAccessTokens");
      }),
      clearToken: vi.fn(() => {
        calls.push("clearToken");
      }),
    },
  };
});

vi.mock("../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform/invoke")>()),
  invokeCmd: mocks.invokeCmd,
}));
vi.mock("../api/client", () => ({
  apiClient: { post: vi.fn(), get: vi.fn(), baseUrl: "http://x/api/v1" },
}));
vi.mock("../api/entitlement", () => ({
  fetchEntitlement: vi.fn(() => new Promise(() => undefined)),
  fetchEntitlementWithToken: vi.fn(),
}));
vi.mock("../api/usageSettlement", () => ({ fetchUsageSettlement: vi.fn() }));
vi.mock("../api/auth", () => ({ authManager: mocks.authManager }));
vi.mock("./selectedCompany", () => ({
  loadSelectedCompany: vi.fn(() => null),
  saveSelectedCompany: vi.fn(),
  clearSelectedCompany: vi.fn(),
}));
vi.mock("./authPersistence", () => ({
  SEVEN_DAYS_MS: 604_800_000,
  canRestoreStoredSession: vi.fn(() => true),
  loadHistory: vi.fn(() => []),
  saveHistory: vi.fn(),
  saveSession: vi.fn(),
  loadSession: vi.fn(),
  clearSession: mocks.clearSession,
  migrateLegacyToKeyring: vi.fn(),
  clearLegacyLocalStorage: vi.fn(),
  markSessionInvalidated: vi.fn(),
  clearSessionInvalidated: vi.fn(),
  isSessionInvalidated: vi.fn(() => false),
}));
vi.mock("./resetUserStores", () => ({ resetUserStores: mocks.resetUserStores }));

import { useAuthStore } from "./authStore";

/** 宿主命令：按调用顺序记下命令名；`failDeactivate` 时 sync_deactivate 抛错。 */
function recordHost(failDeactivate: boolean): void {
  mocks.invokeCmd.mockImplementation(async (command: string) => {
    mocks.calls.push(command);
    if (command === CMD.SYNC_DEACTIVATE && failDeactivate) throw new Error("host busy");
    if (command === CMD.AUTH_CLEAR_ACTIVE_IDENTITY) {
      return { changed: true, revision: CLEARED_SCOPE_REVISION, tenantId: "default" };
    }
    return undefined;
  });
}

describe("logout stops host sync before revoking credentials", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.calls.length = 0;
    mocks.clearSession.mockImplementation(async () => {
      mocks.calls.push("clearSession");
    });
    mocks.resetUserStores.mockResolvedValue(undefined);
    useAuthStore.setState({
      isAuthenticated: true,
      logoutPending: false,
      logoutFailure: null,
      scopeRevision: 1,
    });
  });

  it("drops tokens, deactivates sync, then revokes and cleans up", async () => {
    recordHost(false);
    await useAuthStore.getState().logout();

    expect(mocks.calls).toEqual([
      "dropAccessTokens",
      CMD.SYNC_DEACTIVATE,
      CMD.CREDENTIAL_SESSION_REVOKE,
      "clearSession",
      CMD.AUTH_CLEAR_ACTIVE_IDENTITY,
      "clearToken",
    ]);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().logoutPending).toBe(false);
  });

  it("keeps logging out when sync deactivate fails", async () => {
    recordHost(true);
    await useAuthStore.getState().logout();

    const deactivate = mocks.calls.indexOf(CMD.SYNC_DEACTIVATE);
    const revoke = mocks.calls.indexOf(CMD.CREDENTIAL_SESSION_REVOKE);
    expect(deactivate).toBeGreaterThanOrEqual(0);
    expect(revoke).toBeGreaterThan(deactivate);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().logoutFailure).toBeNull();
  });
});
