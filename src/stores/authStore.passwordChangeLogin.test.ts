// Q-91 强制改密：登录阶段（pending token 只在内存）的 authStore 流程。
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { initI18n } from "../i18n";
import {
  fakeJwt,
  fixtureCompany,
  fixtureEnterpriseToken,
  fixtureEntitlementOk,
  fixtureLoginResult,
  fixtureUserAccess,
  FIXTURE_USER_UUID,
} from "../test/authFixtures";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  opLogin: vi.fn(),
  opCompanies: vi.fn(),
  opRefresh: vi.fn(),
  opSwitchCompany: vi.fn(),
  opLogout: vi.fn(),
  opChangePassword: vi.fn(),
  clearSession: vi.fn(),
  fetchEntitlementWithToken: vi.fn(),
  authManager: {
    setDeviceId: vi.fn(),
    getCompanies: vi.fn(() => []),
    commitEnterpriseSession: vi.fn(),
    detachSession: vi.fn(),
    onAuthChange: vi.fn(),
    onDeviceConflict: vi.fn(),
    onEnterpriseChanged: vi.fn(),
    clearToken: vi.fn(),
    dropAccessTokens: vi.fn(),
    expireSession: vi.fn(),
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
  opCompanies: mocks.opCompanies,
  opRefresh: mocks.opRefresh,
  opSwitchCompany: mocks.opSwitchCompany,
  opLogout: mocks.opLogout,
  opChangePassword: mocks.opChangePassword,
}));
vi.mock("./selectedCompany", () => ({
  loadSelectedCompany: vi.fn(() => null),
  saveSelectedCompany: vi.fn(),
  clearSelectedCompany: vi.fn(),
}));
vi.mock("./authPersistence", () => ({
  canRestoreStoredSession: vi.fn(() => true),
  loadHistory: vi.fn(() => []),
  saveHistory: vi.fn(),
  loadSession: vi.fn(),
  clearSession: mocks.clearSession,
  migrateLegacyToKeyring: vi.fn(),
  clearLegacyLocalStorage: vi.fn(),
  markSessionInvalidated: vi.fn(),
  clearSessionInvalidated: vi.fn(),
  isSessionInvalidated: vi.fn(() => false),
}));
vi.mock("./enterpriseEntitlementStore", () => ({
  primeEntitlementFromAdmission: vi.fn(),
  syncEntitlementFromCompany: vi.fn(),
}));
vi.mock("./resetUserStores", () => ({ resetUserStores: vi.fn(async () => undefined) }));

import { UserBackendError } from "../api/auth/userBackend";
import { PASSWORD_CHANGE_MODE, useAuthStore } from "./authStore";
import { CREDENTIALS_IDLE } from "./authStoreSupport";

const RELOGIN_NOTICE_ZH = "密码已修改，请用新密码登录";
const STILL_REQUIRED_ZH = "服务器仍要求修改密码，请再修改一次或联系管理员。";
const OLD_PASSWORD_WRONG_ZH = "当前密码不正确，请重新输入。";
const rotatedAccess = fakeJwt({ user_uuid: FIXTURE_USER_UUID, token_type: "access", n: 2 });

const changeOk = {
  mustChangePassword: null,
  tokens: null,
  data: { password_changed: true, current_session_kept: true },
};

function refreshResult(mustChangePassword: boolean | null) {
  return {
    accessToken: rotatedAccess,
    expiresIn: 3600,
    refreshToken: "refresh-rotated",
    refreshExpiresAt: "2026-12-01T00:00:00Z",
    mustChangePassword,
  };
}

async function hostCommand(command: string): Promise<unknown> {
  if (command === CMD.AUTH_GET_DEVICE_ID) return "device";
  if (command === CMD.AUTH_APPLY_ACTIVE_IDENTITY) return { changed: false, revision: 1 };
  return undefined;
}

function installPayloads(): Record<string, unknown>[] {
  return mocks.invokeCmd.mock.calls
    .filter(([command]) => command === CMD.CREDENTIAL_SESSION_INSTALL)
    .map(([, args]) => (args as { payload: Record<string, unknown> }).payload);
}

/** pending 已被清空的旁证：放弃登录不再注销任何临时 token，选企也无从发起。 */
async function expectPendingCleared() {
  await expect(useAuthStore.getState().selectLoginCompany("mem-1")).resolves.toBe(false);
  await useAuthStore.getState().cancelPendingLogin();
  expect(mocks.opLogout).not.toHaveBeenCalled();
  expect(mocks.opSwitchCompany).not.toHaveBeenCalled();
}

async function enterPending() {
  mocks.opLogin.mockResolvedValue(fixtureLoginResult({ mustChangePassword: true }));
  await expect(useAuthStore.getState().submitCredentials("account-b", "secret", 30)).resolves.toBe(
    "password_change_required",
  );
}

describe("authStore：登录阶段强制改密（Q-91）", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({
      isAuthenticated: false,
      error: "",
      notice: "",
      pendingUsername: "",
      logoutPending: false,
      loginLockedUntil: null,
      passwordChangeMode: null,
      passwordChangeError: "",
      passwordChangeSubmitting: false,
      ...CREDENTIALS_IDLE,
    });
    mocks.invokeCmd.mockImplementation(hostCommand);
    mocks.fetchEntitlementWithToken.mockResolvedValue(fixtureEntitlementOk);
    mocks.opCompanies.mockResolvedValue([fixtureCompany]);
    mocks.opSwitchCompany.mockResolvedValue({
      accessToken: fixtureEnterpriseToken,
      expiresIn: 3600,
      company: fixtureCompany,
    });
    mocks.opLogout.mockResolvedValue(undefined);
    mocks.opChangePassword.mockResolvedValue(changeOk);
  });

  it("开关关闭（must_change_password=false）：库内标志为真的账号照常登录", async () => {
    mocks.opLogin.mockResolvedValue(fixtureLoginResult({ mustChangePassword: false }));
    await expect(useAuthStore.getState().login("account-b", "secret", 30)).resolves.toBe(true);
    expect(useAuthStore.getState().passwordChangeMode).toBeNull();
    expect(mocks.opChangePassword).not.toHaveBeenCalled();
  });

  it("must_change_password=true：进改密页，不列企业、不选企、不移交宿主", async () => {
    await enterPending();
    expect(useAuthStore.getState().passwordChangeMode).toBe(PASSWORD_CHANGE_MODE.PENDING_LOGIN);
    expect(mocks.opCompanies).not.toHaveBeenCalled();
    expect(mocks.opSwitchCompany).not.toHaveBeenCalled();
    expect(installPayloads()).toHaveLength(0);
  });

  it("改密后 refresh 返回 false：用轮转后的 token 选企并移交，install 不带强制改密", async () => {
    await enterPending();
    mocks.opRefresh.mockResolvedValue(refreshResult(false));

    await expect(useAuthStore.getState().submitPasswordChange("secret", "n3w")).resolves.toBe(true);

    expect(mocks.opChangePassword).toHaveBeenCalledWith(
      { oldPassword: "secret", newPassword: "n3w" },
      expect.objectContaining({ token: fixtureUserAccess }),
    );
    expect(mocks.opRefresh).toHaveBeenCalledWith("refresh-login", expect.anything());
    expect(mocks.opCompanies).toHaveBeenCalledWith(
      expect.objectContaining({ token: rotatedAccess }),
    );
    expect(mocks.opSwitchCompany).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ token: rotatedAccess }),
    );
    const [payload] = installPayloads();
    expect(payload).toMatchObject({ userAccess: rotatedAccess, refreshToken: "refresh-rotated" });
    expect(payload.mustChangePassword).not.toBe(true);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().passwordChangeMode).toBeNull();
  });

  it("改密后 refresh 仍返回 true：停在改密页", async () => {
    await enterPending();
    mocks.opRefresh.mockResolvedValue(refreshResult(true));

    await expect(useAuthStore.getState().submitPasswordChange("secret", "n3w")).resolves.toBe(
      false,
    );

    const state = useAuthStore.getState();
    expect(state.passwordChangeMode).toBe(PASSWORD_CHANGE_MODE.PENDING_LOGIN);
    expect(state.passwordChangeError).toBe(STILL_REQUIRED_ZH);
    expect(state.passwordChangeSubmitting).toBe(false);
    expect(mocks.opSwitchCompany).not.toHaveBeenCalled();
  });

  it.each([
    ["HTTP 401", new UserBackendError(4219, 401, "refresh invalid")],
    ["UB 4221", new UserBackendError(4221, 401, "password changed", "PASSWORD_CHANGED")],
  ])(
    "改密后 refresh 遇 %s：清空 pending、回登录页并显示提示（不是错误），不重试",
    async (_label, rejection) => {
      await enterPending();
      mocks.opRefresh.mockRejectedValue(rejection);

      await expect(useAuthStore.getState().submitPasswordChange("secret", "n3w")).resolves.toBe(
        false,
      );

      const state = useAuthStore.getState();
      expect(state.passwordChangeMode).toBeNull();
      expect(state.loginStage).toBe("credentials");
      expect(state.notice).toBe(RELOGIN_NOTICE_ZH);
      expect(state.error).toBe("");
      expect(mocks.opRefresh).toHaveBeenCalledTimes(1);
      await expectPendingCleared();
    },
  );

  it("change_password 自带标志与新 token：以它为准，不再 refresh", async () => {
    await enterPending();
    mocks.opChangePassword.mockResolvedValue({
      ...changeOk,
      mustChangePassword: false,
      tokens: { accessToken: rotatedAccess, refreshToken: "refresh-new", refreshExpiresAt: "" },
    });

    await expect(useAuthStore.getState().submitPasswordChange("secret", "n3w")).resolves.toBe(true);

    expect(mocks.opRefresh).not.toHaveBeenCalled();
    expect(installPayloads()[0]).toMatchObject({ refreshToken: "refresh-new" });
  });

  it("当前会话未保留（current_session_kept=false）：回登录页显示提示", async () => {
    await enterPending();
    mocks.opChangePassword.mockResolvedValue({
      ...changeOk,
      data: { password_changed: true, current_session_kept: false },
    });

    await useAuthStore.getState().submitPasswordChange("secret", "n3w");

    expect(useAuthStore.getState().notice).toBe(RELOGIN_NOTICE_ZH);
    expect(mocks.opRefresh).not.toHaveBeenCalled();
    await expectPendingCleared();
  });

  it("旧密码错误（4201，HTTP 401）：留在改密页显示错误，pending 仍在、不按会话过期", async () => {
    await enterPending();
    mocks.opChangePassword.mockRejectedValueOnce(new UserBackendError(4201, 401, "bad password"));

    await useAuthStore.getState().submitPasswordChange("wrong", "n3w");

    const state = useAuthStore.getState();
    expect(state.passwordChangeMode).toBe(PASSWORD_CHANGE_MODE.PENDING_LOGIN);
    expect(state.passwordChangeError).toBe(OLD_PASSWORD_WRONG_ZH);
    expect(state.error).toBe("");
    expect(mocks.clearSession).not.toHaveBeenCalled();
    mocks.opRefresh.mockResolvedValue(refreshResult(false));
    await expect(useAuthStore.getState().submitPasswordChange("secret", "n3w")).resolves.toBe(true);
    expect(mocks.opChangePassword).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ token: fixtureUserAccess }),
    );
  });

  it("返回登录：丢弃 pending 并尽力注销临时 token", async () => {
    await enterPending();

    await useAuthStore.getState().leavePasswordChange();

    expect(useAuthStore.getState().passwordChangeMode).toBeNull();
    expect(mocks.opLogout).toHaveBeenCalledWith(
      { refreshToken: "refresh-login" },
      expect.objectContaining({ token: fixtureUserAccess }),
    );
  });
});
