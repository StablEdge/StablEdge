/**
 * 退出时静默安装的界面一侧（U2）：哪些条件下登记、哪些条件下解除；
 * 登记按顺序送给宿主，值没变不重复送，只有主窗口送。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const readyVersion = "0.4.6";
  /** 全部条件都满足的状态；各用例只改要测的那一项。 */
  const eligible = {
    readyVersion: readyVersion as string | null,
    latestVersion: readyVersion as string | null,
    forceUpdate: false,
    silentInstall: true,
    inRollout: true,
  };
  let state = { ...eligible, readyVersion: null as string | null };
  const storeListeners = new Set<() => void>();
  const preferenceListeners = new Set<() => void>();
  return {
    readyVersion,
    eligible,
    invokeCommand: vi.fn(),
    warn: vi.fn(),
    mainWindow: true,
    autoUpdate: true,
    storeListeners,
    preferenceListeners,
    getState: () => state,
    setState: (partial: Partial<typeof eligible>) => {
      state = { ...state, ...partial };
      storeListeners.forEach((listener) => listener());
    },
    resetState: () => {
      state = { ...eligible, readyVersion: null };
      storeListeners.clear();
      preferenceListeners.clear();
    },
  };
});

vi.mock("../../platform/invoke", () => ({ invokeCommand: mocks.invokeCommand }));
vi.mock("../../platform/log", () => ({ logger: { warn: mocks.warn } }));
vi.mock("../../platform/windowIdentity", () => ({ isMainWindow: () => mocks.mainWindow }));
vi.mock("./autoUpdatePreference", () => ({
  isAutoUpdateEnabled: () => mocks.autoUpdate,
  subscribeAutoUpdatePreference: (listener: () => void) => {
    mocks.preferenceListeners.add(listener);
    return () => {
      mocks.preferenceListeners.delete(listener);
    };
  },
}));
vi.mock("./updateStore", () => ({
  useUpdateStore: {
    getState: mocks.getState,
    subscribe: (listener: () => void) => {
      mocks.storeListeners.add(listener);
      return () => {
        mocks.storeListeners.delete(listener);
      };
    },
  },
}));

import { CMD } from "../../platform/commands";
import {
  createExitInstallSync,
  exitInstallVersion,
  startExitInstallRegistration,
} from "./exitInstallRegistration";

const READY_VERSION = mocks.readyVersion;
const NEWER_VERSION = "0.4.7";

/** 手动控制每一次发送何时完成，用来检查顺序。 */
function deferredSend() {
  const calls: Array<{ version: string | null; resolve: () => void }> = [];
  const send = vi.fn(
    (version: string | null) =>
      new Promise<void>((resolve) => {
        calls.push({ version, resolve });
      }),
  );
  return { send, calls };
}

function lastSentVersion(): unknown {
  const call = mocks.invokeCommand.mock.calls.at(-1);
  return (call?.[1] as { version: string | null } | undefined)?.version;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.invokeCommand.mockResolvedValue(undefined);
  mocks.mainWindow = true;
  mocks.autoUpdate = true;
  mocks.resetState();
});

describe("exitInstallVersion", () => {
  it("条件全部满足时返回已就绪的版本号", () => {
    expect(exitInstallVersion(mocks.eligible, true)).toBe(READY_VERSION);
  });

  it.each([
    ["安装包还没下好", { readyVersion: null }],
    ["就绪的不是最近检查到的那一版", { latestVersion: NEWER_VERSION }],
    ["强制更新（走弹窗，不走退出安装）", { forceUpdate: true }],
    ["服务端不允许这一版静默安装", { silentInstall: false }],
    ["本机没轮到放量", { inRollout: false }],
  ])("%s：不登记", (_name, overrides) => {
    expect(exitInstallVersion({ ...mocks.eligible, ...overrides }, true)).toBeNull();
  });

  it("用户关了自动更新：不登记", () => {
    expect(exitInstallVersion(mocks.eligible, false)).toBeNull();
  });
});

describe("createExitInstallSync", () => {
  it("第一次一定送，哪怕是解除：宿主可能还留着窗口重新加载之前的登记", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const request = createExitInstallSync(send);

    await request(null);

    expect(send).toHaveBeenCalledExactlyOnceWith(null);
  });

  it("值没变不重复送", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const request = createExitInstallSync(send);

    await request(READY_VERSION);
    await request(READY_VERSION);

    expect(send).toHaveBeenCalledExactlyOnceWith(READY_VERSION);
  });

  it("送的过程中值变了：等上一条送完再送，中间值跳过，最后停在最新值", async () => {
    const { send, calls } = deferredSend();
    const request = createExitInstallSync(send);

    void request(READY_VERSION);
    void request(NEWER_VERSION);
    void request(null);
    expect(send).toHaveBeenCalledTimes(1);

    calls.at(0)?.resolve();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(calls.map((call) => call.version)).toEqual([READY_VERSION, null]);

    calls.at(1)?.resolve();
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("送完之后值又变回去：照样再送一次", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const request = createExitInstallSync(send);

    await request(READY_VERSION);
    await request(null);
    await request(READY_VERSION);

    expect(send.mock.calls.map(([version]) => version)).toEqual([
      READY_VERSION,
      null,
      READY_VERSION,
    ]);
  });

  it("送失败只记日志，下一次同样的值也重送", async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error("ipc closed"))
      .mockResolvedValue(undefined);
    const request = createExitInstallSync(send);

    await request(null);
    expect(mocks.warn).toHaveBeenCalledOnce();

    await request(null);
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe("startExitInstallRegistration", () => {
  it("启动时先把宿主对齐到当前状态；安装包就绪后登记那一版", async () => {
    const stop = startExitInstallRegistration();
    expect(mocks.invokeCommand).toHaveBeenCalledExactlyOnceWith(CMD.UPDATE_EXIT_INSTALL_SET, {
      version: null,
    });

    mocks.setState({ readyVersion: READY_VERSION });

    await vi.waitFor(() => expect(lastSentVersion()).toBe(READY_VERSION));
    stop();
  });

  it("用户关掉自动更新：立刻解除", async () => {
    mocks.setState({ readyVersion: READY_VERSION });
    const stop = startExitInstallRegistration();
    await vi.waitFor(() => expect(lastSentVersion()).toBe(READY_VERSION));

    mocks.autoUpdate = false;
    mocks.preferenceListeners.forEach((listener) => listener());

    await vi.waitFor(() => expect(lastSentVersion()).toBeNull());
    stop();
  });

  it.each([
    ["策略重新拉取后不允许静默安装", { silentInstall: false }],
    ["检查到了更新的版本", { latestVersion: NEWER_VERSION }],
    ["变成强制更新", { forceUpdate: true }],
    ["本机不再轮到放量", { inRollout: false }],
  ])("%s：立刻解除", async (_name, change) => {
    mocks.setState({ readyVersion: READY_VERSION });
    const stop = startExitInstallRegistration();
    await vi.waitFor(() => expect(lastSentVersion()).toBe(READY_VERSION));

    mocks.setState(change);

    await vi.waitFor(() => expect(lastSentVersion()).toBeNull());
    stop();
  });

  it("和登记无关的状态变化不重复送", async () => {
    mocks.setState({ readyVersion: READY_VERSION });
    const stop = startExitInstallRegistration();
    await vi.waitFor(() => expect(lastSentVersion()).toBe(READY_VERSION));
    const sentSoFar = mocks.invokeCommand.mock.calls.length;

    mocks.setState({});
    mocks.setState({});
    await Promise.resolve();

    expect(mocks.invokeCommand).toHaveBeenCalledTimes(sentSoFar);
    stop();
  });

  it("停止后不再同步，也不解除已有的登记", async () => {
    mocks.setState({ readyVersion: READY_VERSION });
    const stop = startExitInstallRegistration();
    await vi.waitFor(() => expect(lastSentVersion()).toBe(READY_VERSION));
    const sentSoFar = mocks.invokeCommand.mock.calls.length;

    stop();
    mocks.setState({ silentInstall: false });
    await Promise.resolve();

    expect(mocks.invokeCommand).toHaveBeenCalledTimes(sentSoFar);
    expect(mocks.storeListeners.size).toBe(0);
    expect(mocks.preferenceListeners.size).toBe(0);
  });

  it("Linux（宿主安装）：条件全满足也只送解除，装包要弹系统授权框", async () => {
    // 不是字面量：多出的 hostInstaller 不触发多余属性检查，现有用例的状态形状不用改。
    const linuxReady = { readyVersion: READY_VERSION, hostInstaller: true };
    mocks.setState(linuxReady);

    const stop = startExitInstallRegistration();
    mocks.setState({});
    await Promise.resolve();

    expect(mocks.invokeCommand).toHaveBeenCalledExactlyOnceWith(CMD.UPDATE_EXIT_INSTALL_SET, {
      version: null,
    });
    stop();
  });

  it("其它对话窗口不登记也不订阅：安装包只在主窗口手里", () => {
    mocks.mainWindow = false;
    mocks.setState({ readyVersion: READY_VERSION });

    startExitInstallRegistration();

    expect(mocks.invokeCommand).not.toHaveBeenCalled();
    expect(mocks.storeListeners.size).toBe(0);
    expect(mocks.preferenceListeners.size).toBe(0);
  });
});
