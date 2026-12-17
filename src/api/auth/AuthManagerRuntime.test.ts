import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENT } from "../../platform/events";
import type { SidecarHttpErrorListener } from "../../platform/sidecarErrorObserver";
import { PASSWORD_CHANGE_REQUIRED_CODE } from "./constants";
import {
  PASSWORD_CHANGED_SOURCE,
  SESSION_END_REASON,
  onPasswordChangedDetected,
} from "./passwordChanged";
import {
  PASSWORD_CHANGE_REQUIRED_SOURCE,
  onPasswordChangeRequiredDetected,
} from "./passwordChangeRequired";

const listeners = new Map<string, (payload: unknown) => void>();
const sidecarErrorListeners = new Set<SidecarHttpErrorListener>();
const ensureHostTokenMock = vi.fn();

function fakeListen(event: string, handler: (payload: unknown) => void) {
  listeners.set(event, handler);
  return Promise.resolve(() => listeners.delete(event));
}

vi.mock("../../platform/listen", () => ({
  listenUiEvent: fakeListen,
  listenHostEvent: fakeListen,
}));

vi.mock("../../platform/sidecarErrorObserver", () => ({
  onSidecarHttpError: (listener: SidecarHttpErrorListener) => {
    sidecarErrorListeners.add(listener);
    return () => sidecarErrorListeners.delete(listener);
  },
}));

vi.mock("./hostCredentials", () => ({
  ensureHostToken: (...args: unknown[]) => ensureHostTokenMock(...args),
  tryEnsureHostToken: (...args: unknown[]) => ensureHostTokenMock(...args),
  switchHostCompany: vi.fn(),
}));

vi.mock("../../stores/authPersistence", () => ({ clearLegacyLocalStorage: vi.fn() }));
vi.mock("../../stores/selectedCompany", () => ({
  clearSelectedCompany: vi.fn(),
  loadSelectedCompany: vi.fn(() => null),
  saveSelectedCompany: vi.fn(),
}));

const { AuthManagerRuntime } = await import("./AuthManagerRuntime");

/**
 * 跨窗口凭据同步：广播只是"变了"的通知，权威值一律回宿主取。
 *
 * 另一个窗口无法告诉本窗口它拿到的是 user token 还是企业 token。猜错的后果不是
 * 报错而是静默错身份——企业槽位里塞进个人 token，之后每一次 DAB 请求都带错身份，
 * 表现为一串无从溯源的 401/403。
 */
describe("AuthManagerRuntime 跨窗口凭据同步", () => {
  beforeEach(() => {
    listeners.clear();
    ensureHostTokenMock.mockReset();
  });

  async function mounted() {
    const manager = new AuthManagerRuntime();
    // 监听注册是异步的（listenUiEvent 返回 Promise）。
    await Promise.resolve();
    await Promise.resolve();
    return manager;
  }

  it("收到通知后向宿主重取凭据，而不采信 payload 里的 token", async () => {
    ensureHostTokenMock.mockResolvedValue({
      token: "host-enterprise-token",
      authContextId: "ctx-1",
      generation: 4,
      companyUuid: "company-1",
      expiresAt: 0,
    });
    const manager = await mounted();

    listeners.get(EVENT.UI.AUTH_TOKEN_UPDATED)?.({ token: "broadcast-token" });
    await vi.waitFor(() => expect(ensureHostTokenMock).toHaveBeenCalled());

    expect(manager.getEnterpriseToken()).toBe("host-enterprise-token");
    expect(manager.getUserAccessToken()).not.toBe("broadcast-token");
  });

  it("宿主此刻取不到凭据时保留已有镜像，不清空成半份状态", async () => {
    // 宿主短暂不可用（正在刷新、进程刚起）不代表会话失效。清空镜像会让当前窗口
    // 的下一个请求裸奔发出，得到一次本可避免的 401。
    ensureHostTokenMock.mockResolvedValueOnce({
      token: "host-enterprise-token",
      authContextId: "ctx-1",
      generation: 4,
      companyUuid: "company-1",
      expiresAt: 0,
    });
    const manager = await mounted();
    listeners.get(EVENT.UI.AUTH_TOKEN_UPDATED)?.({ token: "broadcast-token" });
    await vi.waitFor(() => expect(manager.getEnterpriseToken()).toBe("host-enterprise-token"));

    ensureHostTokenMock.mockResolvedValueOnce(null);
    listeners.get(EVENT.UI.AUTH_TOKEN_UPDATED)?.({ token: "broadcast-token" });
    await vi.waitFor(() => expect(ensureHostTokenMock).toHaveBeenCalledTimes(2));

    expect(manager.getEnterpriseToken()).toBe("host-enterprise-token");
  });

  it("dispose 之后不再响应广播", async () => {
    ensureHostTokenMock.mockResolvedValue(null);
    const manager = await mounted();
    const handler = listeners.get(EVENT.UI.AUTH_TOKEN_UPDATED);

    manager.dispose();
    handler?.({ token: "broadcast-token" });

    expect(listeners.has(EVENT.UI.AUTH_TOKEN_UPDATED)).toBe(false);
    expect(listeners.has(EVENT.HOST.AUTH_SESSION_INVALIDATED)).toBe(false);
  });
});

/** 他处改密（内测问题 0077）：宿主事件与跨窗口登出广播都要带上原因。 */
describe("AuthManagerRuntime 会话失效原因", () => {
  let dispose: (() => void) | null = null;

  beforeEach(() => {
    listeners.clear();
    ensureHostTokenMock.mockReset();
  });
  afterEach(() => {
    dispose?.();
    dispose = null;
  });

  async function signedIn() {
    ensureHostTokenMock.mockResolvedValue({
      token: "host-enterprise-token",
      authContextId: "ctx-1",
      generation: 4,
      companyUuid: "company-1",
      expiresAt: 0,
    });
    const manager = new AuthManagerRuntime();
    await Promise.resolve();
    await Promise.resolve();
    listeners.get(EVENT.UI.AUTH_TOKEN_UPDATED)?.({ payload: {} });
    await vi.waitFor(() => expect(manager.getEnterpriseToken()).toBe("host-enterprise-token"));
    return manager;
  }

  it("auth_session_invalidated{password_changed}：已登录时上报一次（SYNC）", async () => {
    const reported = vi.fn();
    dispose = onPasswordChangedDetected(reported);
    await signedIn();
    listeners.get(EVENT.HOST.AUTH_SESSION_INVALIDATED)?.({
      payload: { reason: SESSION_END_REASON.PASSWORD_CHANGED },
    });
    expect(reported).toHaveBeenCalledExactlyOnceWith(PASSWORD_CHANGED_SOURCE.SYNC);
  });

  it("未登记的 reason 不动", async () => {
    const reported = vi.fn();
    dispose = onPasswordChangedDetected(reported);
    await signedIn();
    listeners.get(EVENT.HOST.AUTH_SESSION_INVALIDATED)?.({ payload: { reason: "logout" } });
    listeners.get(EVENT.HOST.AUTH_SESSION_INVALIDATED)?.({ payload: {} });
    expect(reported).not.toHaveBeenCalled();
  });

  it("未登录（没有镜像）时不动", async () => {
    const reported = vi.fn();
    dispose = onPasswordChangedDetected(reported);
    new AuthManagerRuntime();
    await Promise.resolve();
    await Promise.resolve();
    listeners.get(EVENT.HOST.AUTH_SESSION_INVALIDATED)?.({
      payload: { reason: SESSION_END_REASON.PASSWORD_CHANGED },
    });
    expect(reported).not.toHaveBeenCalled();
  });

  it("其它窗口的 AUTH_LOGOUT 把 reason 传给 onAuthChange；缺省为 undefined", async () => {
    const manager = await signedIn();
    const onAuthChange = vi.fn();
    manager.onAuthChange(onAuthChange);
    listeners.get(EVENT.UI.AUTH_LOGOUT)?.({
      payload: { reason: SESSION_END_REASON.PASSWORD_CHANGED },
    });
    expect(onAuthChange).toHaveBeenLastCalledWith(false, SESSION_END_REASON.PASSWORD_CHANGED);

    const other = await signedIn();
    other.onAuthChange(onAuthChange);
    listeners.get(EVENT.UI.AUTH_LOGOUT)?.({ payload: {} });
    expect(onAuthChange).toHaveBeenLastCalledWith(false);
  });
});

/** Q-91：sidecarFetch 抛出的结构化错误码经观察器上报强制改密（先 refresh 重判）。 */
describe("AuthManagerRuntime sidecar 错误码观察", () => {
  let disposeReported: (() => void) | null = null;

  beforeEach(() => {
    listeners.clear();
    sidecarErrorListeners.clear();
  });
  afterEach(() => {
    disposeReported?.();
    disposeReported = null;
  });

  function notify(code?: string) {
    for (const listener of sidecarErrorListeners) listener({ status: 403, code });
  }

  it.each(Object.values(PASSWORD_CHANGE_REQUIRED_CODE))("码 %s 按 ERROR_CODE 上报一次", (code) => {
    const reported = vi.fn();
    disposeReported = onPasswordChangeRequiredDetected(reported);
    new AuthManagerRuntime();

    notify(code);

    expect(reported).toHaveBeenCalledExactlyOnceWith(PASSWORD_CHANGE_REQUIRED_SOURCE.ERROR_CODE);
  });

  it("其它码或没有码：不上报", () => {
    const reported = vi.fn();
    disposeReported = onPasswordChangeRequiredDetected(reported);
    new AuthManagerRuntime();

    notify("SOME_OTHER");
    notify(undefined);

    expect(reported).not.toHaveBeenCalled();
  });

  it("dispose 后注销观察器", () => {
    const manager = new AuthManagerRuntime();
    expect(sidecarErrorListeners.size).toBe(1);

    manager.dispose();

    expect(sidecarErrorListeners.size).toBe(0);
  });
});

/**
 * 回归（3f970d24f）：构造期注册的监听不能依赖子类字段初始化器。useDefineForClassFields 下基类构造里
 * 调覆写方法会写到尚未初始化的字段上（启动即 TypeError），初始化器之后还会把已登记的注销函数覆盖丢掉。
 */
describe("AuthManagerRuntime 构造期监听注册", () => {
  beforeEach(() => {
    listeners.clear();
    sidecarErrorListeners.clear();
  });

  it("构造不抛错，sidecar 观察器立即生效，dispose 注销全部监听", async () => {
    const reported = vi.fn();
    const disposeReported = onPasswordChangeRequiredDetected(reported);
    const created: Array<InstanceType<typeof AuthManagerRuntime>> = [];
    expect(() => created.push(new AuthManagerRuntime())).not.toThrow();
    const [manager] = created;
    await Promise.resolve();
    await Promise.resolve();

    expect(sidecarErrorListeners.size).toBe(1);
    for (const listener of sidecarErrorListeners) {
      listener({ status: 403, code: PASSWORD_CHANGE_REQUIRED_CODE.CREDENTIAL });
    }
    expect(reported).toHaveBeenCalledExactlyOnceWith(PASSWORD_CHANGE_REQUIRED_SOURCE.ERROR_CODE);
    expect(listeners.has(EVENT.HOST.AUTH_PASSWORD_CHANGE_REQUIRED)).toBe(true);

    manager.dispose();
    disposeReported();

    expect(sidecarErrorListeners.size).toBe(0);
    expect(listeners.size).toBe(0);
  });
});
