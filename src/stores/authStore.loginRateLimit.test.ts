// Q-92 登录锁定（4222）与短信日限（4610 / 4611）在 submitCredentials 里的分流。
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { initI18n } from "../i18n";
import {
  fixtureCompany,
  fixtureEnterpriseToken,
  fixtureEntitlementOk,
  fixtureLoginResult,
} from "../test/authFixtures";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  opLogin: vi.fn(),
  opSwitchCompany: vi.fn(),
  fetchEntitlementWithToken: vi.fn(),
  authManager: {
    setDeviceId: vi.fn(),
    commitEnterpriseSession: vi.fn(),
    onAuthChange: vi.fn(),
    onDeviceConflict: vi.fn(),
    onEnterpriseChanged: vi.fn(),
  },
}));

vi.mock("../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform/invoke")>()),
  invokeCmd: mocks.invokeCmd,
}));
vi.mock("../api/client", () => ({ apiClient: { baseUrl: "http://x/api/v1" } }));
vi.mock("../api/entitlement", () => ({
  fetchEntitlementWithToken: mocks.fetchEntitlementWithToken,
}));
vi.mock("../api/auth", () => ({ authManager: mocks.authManager }));
vi.mock("../api/auth/userBackend", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/auth/userBackend")>()),
  opLogin: mocks.opLogin,
  opSwitchCompany: mocks.opSwitchCompany,
  opLogout: vi.fn(),
}));
vi.mock("./selectedCompany", () => ({
  loadSelectedCompany: vi.fn(() => null),
  saveSelectedCompany: vi.fn(),
  clearSelectedCompany: vi.fn(),
}));
vi.mock("./authPersistence", () => ({
  loadHistory: vi.fn(() => []),
  saveHistory: vi.fn(),
  clearLegacyLocalStorage: vi.fn(),
  clearSessionInvalidated: vi.fn(),
  markSessionInvalidated: vi.fn(),
  clearSession: vi.fn(),
}));
vi.mock("./enterpriseEntitlementStore", () => ({
  primeEntitlementFromAdmission: vi.fn(),
  syncEntitlementFromCompany: vi.fn(),
}));
vi.mock("./resetUserStores", () => ({ resetUserStores: vi.fn(async () => undefined) }));

import { UserBackendError } from "../api/auth/userBackend";
import { useAuthStore } from "./authStore";
import { CREDENTIALS_IDLE } from "./authStoreSupport";

const NOW = Date.UTC(2026, 10, 12, 8, 0, 0);
const LOCK_SECONDS = 900;

function lockedError(details: Record<string, unknown> | null, header: string | null) {
  return new UserBackendError(4222, 429, "too many attempts", "LOGIN_TOO_MANY_ATTEMPTS", {
    details,
    retryAfterHeader: header,
  });
}

const submit = () => useAuthStore.getState().submitCredentials("account-b", "secret", 30);

describe("authStore：登录锁定与短信日限", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    useAuthStore.setState({
      isAuthenticated: false,
      error: "",
      notice: "",
      logoutPending: false,
      loginLockedUntil: null,
      passwordChangeMode: null,
      ...CREDENTIALS_IDLE,
    });
    mocks.invokeCmd.mockImplementation(async (command: string) =>
      command === CMD.AUTH_GET_DEVICE_ID ? "device" : { changed: false, revision: 1 },
    );
    mocks.fetchEntitlementWithToken.mockResolvedValue(fixtureEntitlementOk);
    mocks.opSwitchCompany.mockResolvedValue({
      accessToken: fixtureEnterpriseToken,
      expiresIn: 3600,
      company: fixtureCompany,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("4222：按 details 的 900s 锁定，不显示「密码错误」，锁定期间不再发请求", async () => {
    mocks.opLogin.mockRejectedValue(lockedError({ retry_after_seconds: LOCK_SECONDS }, "60"));

    await expect(submit()).resolves.toBe("failed");
    const state = useAuthStore.getState();
    expect(state.loginLockedUntil).toBe(NOW + LOCK_SECONDS * 1000);
    expect(state.error).toBe("");

    await expect(submit()).resolves.toBe("failed");
    expect(mocks.opLogin).toHaveBeenCalledTimes(1);

    useAuthStore.getState().clearLoginLock();
    mocks.opLogin.mockResolvedValue(fixtureLoginResult());
    await expect(submit()).resolves.toBe("authenticated");
  });

  it("4222 缺 details：取 Retry-After 头；两者都没有用 60s 兜底", async () => {
    mocks.opLogin.mockRejectedValueOnce(lockedError(null, "120"));
    await submit();
    expect(useAuthStore.getState().loginLockedUntil).toBe(NOW + 120_000);

    useAuthStore.getState().clearLoginLock();
    mocks.opLogin.mockRejectedValueOnce(lockedError(null, null));
    await submit();
    expect(useAuthStore.getState().loginLockedUntil).toBe(NOW + 60_000);
  });

  it.each([4610, 4611])("%i：显示日限文案，不进锁定倒计时", async (code) => {
    mocks.opLogin.mockRejectedValue(
      new UserBackendError(code, 429, "sms limit", null, {
        details: { retry_after_seconds: 7200 },
      }),
    );

    await expect(submit()).resolves.toBe("failed");

    const state = useAuthStore.getState();
    expect(state.loginLockedUntil).toBeNull();
    expect(state.error).toContain("约 2 小时后");
  });

  it.each([false, null])("实名分支点：real_person_verified=%s 时照常选企登录", async (verified) => {
    mocks.opLogin.mockResolvedValue(fixtureLoginResult({ realPersonVerified: verified }));
    await expect(submit()).resolves.toBe("authenticated");
    expect(mocks.opSwitchCompany).toHaveBeenCalledTimes(1);
  });
});
