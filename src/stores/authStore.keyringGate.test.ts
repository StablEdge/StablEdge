// 系统钥匙串存不了登录会话时不让登录（Linux）：点登录时的准备、各原因的提示、启动恢复的提示。
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../i18n";
import { tAuth } from "../i18n/t";
import { KEYRING_REASON } from "../platform/authErrorCodes";
import { CMD } from "../platform/commands";
import { LINUX_CMD } from "../platform/linuxCommands";
import { ERROR_CODE } from "../platform/errorCodes";
import { fixtureCompany, fixtureEnterpriseToken, fixtureLoginResult } from "../test/authFixtures";

/** 准入查询（`/desktop-entitlement`）放行的应答：在接口层模拟，不碰团队版的额度模块。 */
const ADMITTED = {
  httpStatus: 200,
  body: {
    code: 0,
    message: "ok",
    data: { can_use_agent: true, can_start_inference: true, denial_codes: [], subject: {} },
  },
};

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn<(command: string) => Promise<unknown>>(),
  loadSession: vi.fn<() => Promise<null>>(),
  isLinuxHost: vi.fn<() => boolean>(),
  opLogin: vi.fn(),
  opSwitchCompany: vi.fn(),
  getWithToken: vi.fn(),
  authManager: {
    setDeviceId: vi.fn(),
    commitEnterpriseSession: vi.fn(),
    detachSession: vi.fn(),
    onAuthChange: vi.fn(),
    onDeviceConflict: vi.fn(),
    onEnterpriseChanged: vi.fn(),
  },
}));

vi.mock("../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform/invoke")>()),
  invokeCmd: mocks.invokeCmd,
}));
vi.mock("../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform/hostPlatform")>()),
  isLinuxHost: mocks.isLinuxHost,
}));
vi.mock("../api/client", () => ({
  apiClient: { baseUrl: "http://x/api/v1", getWithToken: mocks.getWithToken },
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
  canRestoreStoredSession: vi.fn(() => true),
  loadHistory: vi.fn(() => []),
  saveHistory: vi.fn(),
  clearLegacyLocalStorage: vi.fn(),
  clearSessionInvalidated: vi.fn(),
  markSessionInvalidated: vi.fn(),
  isSessionInvalidated: vi.fn(() => false),
  migrateLegacyToKeyring: vi.fn(async () => null),
  clearSession: vi.fn(),
  loadSession: mocks.loadSession,
}));
vi.mock("./authAdoptHostSession", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./authAdoptHostSession")>()),
  adoptHostSession: vi.fn(async () => null),
}));
vi.mock("./resetUserStores", () => ({ resetUserStores: vi.fn(async () => undefined) }));

import { CommandError } from "../platform/invoke";
import {
  KEYRING_PREPARE_TIMEOUT_MS,
  keyringErrorMessage,
  prepareKeyringForLogin,
  restoreKeyringMessage,
} from "./authKeyringError";
import { loadHistory } from "./authPersistence";
import { useAuthStore } from "./authStore";
import { CREDENTIALS_IDLE } from "./authStoreSupport";

function keyringError(code: string, key: string | null = null): CommandError {
  return new CommandError({
    code,
    message: "host detail",
    retryable: false,
    details: key === null ? null : { key },
  });
}

const LOCKED = ERROR_CODE.AUTH_KEYRING_LOCKED;
const MISSING = ERROR_CODE.AUTH_KEYRING_UNAVAILABLE;

/** [登录页的话, 启动恢复的话]。 */
type TextPair = readonly [string, string];
const MISSING_TEXT: TextPair = ["error.keyringMissing", "error.restoreKeyringMissing"];
const LOCKED_TEXT: TextPair = ["error.keyringLocked", "error.restoreKeyringLocked"];

function row(code: string, reason: string, texts: TextPair): [string, string, string, string] {
  return [code, reason, texts[0], texts[1]];
}

/** 每种原因该显示哪句话：没建默认钥匙串和锁着走同一句（都是去系统里处理）。 */
const REASON_TEXT = [
  row(MISSING, KEYRING_REASON.NO_SERVICE, MISSING_TEXT),
  row(MISSING, KEYRING_REASON.NOT_PERSISTED, MISSING_TEXT),
  row(MISSING, KEYRING_REASON.NO_DEFAULT_KEYRING, LOCKED_TEXT),
  row(LOCKED, KEYRING_REASON.LOCKED, LOCKED_TEXT),
  row(LOCKED, KEYRING_REASON.UNLOCK_NOT_COMPLETED, LOCKED_TEXT),
  row(LOCKED, KEYRING_REASON.CALL_TIMED_OUT, LOCKED_TEXT),
];

let prepareRefusal: CommandError | null = null;
let prepareHangs = false;

async function hostCommand(command: string): Promise<unknown> {
  if (command === LINUX_CMD.AUTH_KEYRING_PREPARE) {
    if (prepareHangs) return new Promise<never>(() => undefined);
    if (prepareRefusal) throw prepareRefusal;
    return undefined;
  }
  return command === CMD.AUTH_GET_DEVICE_ID ? "device" : { changed: false, revision: 1 };
}

function prepareCalls(): number {
  const isPrepare = ([command]: [string]) => command === LINUX_CMD.AUTH_KEYRING_PREPARE;
  return mocks.invokeCmd.mock.calls.filter(isPrepare).length;
}

const submit = () => useAuthStore.getState().submitCredentials("account-b", "secret", 30);

describe("authStore：钥匙串存不了会话时不让登录", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    prepareRefusal = null;
    prepareHangs = false;
    useAuthStore.setState({
      isAuthenticated: false,
      error: "",
      notice: "",
      logoutPending: false,
      logoutFailure: null,
      loginLockedUntil: null,
      passwordChangeMode: null,
      ...CREDENTIALS_IDLE,
    });
    mocks.isLinuxHost.mockReturnValue(true);
    vi.mocked(loadHistory).mockReturnValue([]);
    mocks.loadSession.mockResolvedValue(null);
    mocks.invokeCmd.mockImplementation(hostCommand);
    mocks.opLogin.mockResolvedValue(fixtureLoginResult());
    mocks.getWithToken.mockResolvedValue(ADMITTED);
    mocks.opSwitchCompany.mockResolvedValue({
      accessToken: fixtureEnterpriseToken,
      expiresIn: 3600,
      company: fixtureCompany,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(REASON_TEXT)("%s / %s：登录页和恢复各一句对应的话", (code, key, login, restore) => {
    expect(keyringErrorMessage(keyringError(code, key))).toBe(tAuth(login));
    expect(restoreKeyringMessage(keyringError(code, key))).toBe(tAuth(restore));
    expect(tAuth(login)).not.toBe(login);
    expect(tAuth(restore)).not.toBe(restore);
  });

  it("其余存取失败用老话，别的错误不归这里管", () => {
    const generic = keyringError(ERROR_CODE.AUTH_SESSION_OP_FAILED);
    expect(keyringErrorMessage(generic)).toBe(tAuth("error.keyringUnavailable"));
    expect(restoreKeyringMessage(generic)).toBeNull();
    expect(keyringErrorMessage(keyringError(ERROR_CODE.AUTH_SCOPE_SWITCH_FAILED))).toBeNull();
    expect(keyringErrorMessage(new Error("boom"))).toBeNull();
    expect(restoreKeyringMessage(new Error("boom"))).toBeNull();
  });

  it.each(REASON_TEXT)("%s / %s：准备被拒就不发账号密码", async (code, key, login) => {
    prepareRefusal = keyringError(code, key);

    await expect(submit()).resolves.toBe("failed");

    expect(mocks.opLogin).not.toHaveBeenCalled();
    const state = useAuthStore.getState();
    expect(state.error).toBe(tAuth(login));
    expect(state.loading).toBe(false);
    expect(state.isAuthenticated).toBe(false);
    expect(state.logoutFailure).toBeNull();
  });

  it("钥匙串能用：先准备一次，再照常登录", async () => {
    await expect(submit()).resolves.toBe("authenticated");
    expect(prepareCalls()).toBe(1);
    expect(mocks.opLogin).toHaveBeenCalledTimes(1);
  });

  it("宿主一直不回：到时限就停下显示「锁着」，不无限转圈", async () => {
    vi.useFakeTimers();
    prepareHangs = true;

    const result = submit();
    await vi.advanceTimersByTimeAsync(KEYRING_PREPARE_TIMEOUT_MS);

    await expect(result).resolves.toBe("failed");
    expect(mocks.opLogin).not.toHaveBeenCalled();
    const state = useAuthStore.getState();
    expect(state.loading).toBe(false);
    expect(state.error).toBe(tAuth("error.keyringLocked"));
  });

  it("兜底超时合成的错误带 call_timed_out", async () => {
    vi.useFakeTimers();
    prepareHangs = true;

    const settled = prepareKeyringForLogin().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(KEYRING_PREPARE_TIMEOUT_MS);

    const error = await settled;
    expect(CommandError.is(error)).toBe(true);
    if (!CommandError.is(error)) return;
    expect(error.code).toBe(LOCKED);
    expect(error.details?.key).toBe(KEYRING_REASON.CALL_TIMED_OUT);
  });

  it("Windows、macOS 上登录前不准备钥匙串", async () => {
    mocks.isLinuxHost.mockReturnValue(false);
    prepareRefusal = keyringError(LOCKED, KEYRING_REASON.LOCKED);

    await expect(submit()).resolves.toBe("authenticated");

    expect(prepareCalls()).toBe(0);
  });

  it.each([MISSING, LOCKED])("%s：宿主在接会话时才拒绝，也显示对应提示", async (code) => {
    mocks.invokeCmd.mockImplementation(async (command: string) => {
      if (command === CMD.CREDENTIAL_SESSION_INSTALL) throw keyringError(code);
      return hostCommand(command);
    });

    await expect(submit()).resolves.toBe("failed");

    const state = useAuthStore.getState();
    expect(state.error).toBe(keyringErrorMessage(keyringError(code)));
    expect(state.isAuthenticated).toBe(false);
  });

  it("启动恢复读不了钥匙串，本机登录过：不准备、不弹框，回登录页并说明原因", async () => {
    vi.mocked(loadHistory).mockReturnValue(["account-b"]);
    mocks.loadSession.mockRejectedValue(keyringError(LOCKED, KEYRING_REASON.LOCKED));

    await expect(useAuthStore.getState().tryRestoreSession()).resolves.toBe(false);

    expect(prepareCalls()).toBe(0);
    const state = useAuthStore.getState();
    expect(state.isAuthenticated).toBe(false);
    expect(state.error).toBe(tAuth("error.restoreKeyringLocked"));
  });

  it("启动恢复读不了钥匙串，本机从没登录过：不提「读不到上次的登录会话」，静默回登录页", async () => {
    mocks.loadSession.mockRejectedValue(keyringError(MISSING, KEYRING_REASON.NO_DEFAULT_KEYRING));

    await expect(useAuthStore.getState().tryRestoreSession()).resolves.toBe(false);

    expect(prepareCalls()).toBe(0);
    const state = useAuthStore.getState();
    expect(state.isAuthenticated).toBe(false);
    expect(state.error).toBe("");
  });

  it("启动恢复撞上别的错误：和原来一样静默回登录页", async () => {
    mocks.loadSession.mockRejectedValue(new Error("ipc down"));

    await expect(useAuthStore.getState().tryRestoreSession()).resolves.toBe(false);

    expect(useAuthStore.getState().error).toBe("");
  });
});
