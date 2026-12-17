/**
 * 「已就绪」以宿主那份安装包为准（U1）：主窗口检查时向宿主读回，同一版本直接就绪（窗口重载前
 * 下好的也算）；版本变了或更新被撤回就不再就绪；查询或检查失败不把已就绪弄丢。别的窗口不查宿主。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const checkForAppUpdateMock = vi.hoisted(() => vi.fn());
const isUpdaterEnabledMock = vi.hoisted(() => vi.fn(() => true));
const getAppVersionInfoMock = vi.hoisted(() => vi.fn());
const getUpdatePolicyMock = vi.hoisted(() => vi.fn());
const invokeCommandMock = vi.hoisted(() => vi.fn());
const loggerWarnMock = vi.hoisted(() => vi.fn());
const downloadUpdateInBackgroundMock = vi.hoisted(() => vi.fn());
const getStagedUpdateMock = vi.hoisted(() => vi.fn());
const installStagedUpdateMock = vi.hoisted(() => vi.fn());
const isMainWindowMock = vi.hoisted(() => vi.fn(() => true));

vi.mock("../../platform/windowIdentity", () => ({ isMainWindow: isMainWindowMock }));
vi.mock("../../platform/updater", () => ({
  checkForAppUpdate: checkForAppUpdateMock,
  isUpdaterEnabled: isUpdaterEnabledMock,
}));
vi.mock("../../platform/updateStaging", () => ({
  downloadUpdateInBackground: downloadUpdateInBackgroundMock,
  getStagedUpdate: getStagedUpdateMock,
  installStagedUpdate: installStagedUpdateMock,
  isBackgroundDownloadUnsupported: () => false,
}));
vi.mock("../../api/appInfo", () => ({ getAppVersionInfo: getAppVersionInfoMock }));
vi.mock("../../api/updatePolicy", () => ({ getUpdatePolicy: getUpdatePolicyMock }));
vi.mock("../../platform/invoke", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: loggerWarnMock },
}));

import { useUpdateStore } from "./updateStore";

const READY_VERSION = "0.3.6";
const NEWER_VERSION = "0.3.7";
const PACKAGE_SIZE_BYTES = 1024;
const STAGED = { version: READY_VERSION, sizeBytes: PACKAGE_SIZE_BYTES };

function fakeUpdate(version = READY_VERSION) {
  return {
    currentVersion: "0.3.5",
    version,
    body: "Release notes",
    download: vi.fn().mockResolvedValue(undefined),
    install: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  };
}

function policy(overrides: { forceUpdate?: boolean; latestVersion?: string } = {}) {
  return {
    updateAvailable: true,
    latestVersion: READY_VERSION,
    forceUpdate: false,
    releaseNotes: null,
    releaseImages: [],
    ...overrides,
  };
}

const store = () => useUpdateStore.getState();

/** 检查到一个更新并由宿主在后台下好；之后宿主一直持有这份安装包。返回这次的句柄。 */
async function reachReady() {
  const update = fakeUpdate();
  checkForAppUpdateMock.mockResolvedValueOnce(update);
  await store().check("startup");
  await store().downloadInBackground();
  getStagedUpdateMock.mockResolvedValue(STAGED);
  return update;
}

beforeEach(() => {
  vi.clearAllMocks();
  isUpdaterEnabledMock.mockReturnValue(true);
  getAppVersionInfoMock.mockResolvedValue({
    version: "0.3.5",
    build_unix: 0,
    platform: "windows",
  });
  getUpdatePolicyMock.mockResolvedValue(policy());
  downloadUpdateInBackgroundMock.mockReset().mockResolvedValue(STAGED);
  getStagedUpdateMock.mockReset().mockResolvedValue(null);
  installStagedUpdateMock.mockReset().mockResolvedValue(undefined);
  isMainWindowMock.mockReset().mockReturnValue(true);
  store().reset();
});

describe("updateStore 检查时向宿主读回已就绪的安装包", () => {
  it("不是主窗口：不向宿主查询，也不显示已就绪", async () => {
    isMainWindowMock.mockReturnValue(false);
    getStagedUpdateMock.mockResolvedValue(STAGED);
    checkForAppUpdateMock.mockResolvedValueOnce(fakeUpdate());

    const status = await store().check("startup");

    expect(status).toBe("available");
    expect(store().readyVersion).toBeNull();
    expect(getStagedUpdateMock).not.toHaveBeenCalled();
  });

  it("宿主已有这个版本的安装包（主窗口重载之前下好的）：首次检查直接 ready", async () => {
    getStagedUpdateMock.mockResolvedValue(STAGED);
    checkForAppUpdateMock.mockResolvedValueOnce(fakeUpdate());

    const status = await store().check("startup");

    expect(status).toBe("ready");
    expect(store()).toMatchObject({
      status: "ready",
      readyVersion: READY_VERSION,
      latestVersion: READY_VERSION,
      canDownload: true,
    });
    expect(downloadUpdateInBackgroundMock).not.toHaveBeenCalled();
  });

  it("宿主那份是别的版本：不算就绪", async () => {
    getStagedUpdateMock.mockResolvedValue(STAGED);
    checkForAppUpdateMock.mockResolvedValueOnce(fakeUpdate(NEWER_VERSION));

    const status = await store().check("startup");

    expect(status).toBe("available");
    expect(store()).toMatchObject({ latestVersion: NEWER_VERSION, readyVersion: null });
  });

  it("没有可用更新时不因宿主留着安装包而就绪", async () => {
    getStagedUpdateMock.mockResolvedValue(STAGED);
    checkForAppUpdateMock.mockResolvedValueOnce(null);

    await store().check("startup");

    expect(store()).toMatchObject({ status: "upToDate", readyVersion: null, canDownload: false });
  });
});

describe("updateStore 就绪后的重新检查", () => {
  it("同一版本：仍是 ready，前台用的句柄换成新的", async () => {
    const first = await reachReady();
    const second = fakeUpdate();
    checkForAppUpdateMock.mockResolvedValueOnce(second);

    const status = await store().check("periodic");

    expect(status).toBe("ready");
    expect(store()).toMatchObject({ status: "ready", readyVersion: READY_VERSION });
    expect(first.close).toHaveBeenCalledOnce();
    expect(second.close).not.toHaveBeenCalled();

    await store().installAndRelaunch();
    expect(installStagedUpdateMock).toHaveBeenCalledWith(READY_VERSION);
    expect(second.install).not.toHaveBeenCalled();
  });

  it("同一版本被改成强制：仍是 ready，带上强制标志", async () => {
    await reachReady();
    checkForAppUpdateMock.mockResolvedValueOnce(fakeUpdate());
    getUpdatePolicyMock.mockResolvedValueOnce(policy({ forceUpdate: true }));

    await store().check("periodic");

    expect(store()).toMatchObject({ status: "ready", forceUpdate: true });
  });

  it("出现更新的版本：旧安装包不再算就绪，回到 available", async () => {
    await reachReady();
    checkForAppUpdateMock.mockResolvedValueOnce(fakeUpdate(NEWER_VERSION));

    const status = await store().check("periodic");

    expect(status).toBe("available");
    expect(store()).toMatchObject({
      status: "available",
      latestVersion: NEWER_VERSION,
      readyVersion: null,
    });
  });

  it("更新被撤回：不再就绪，回到 upToDate", async () => {
    await reachReady();
    checkForAppUpdateMock.mockResolvedValueOnce(null);

    await store().check("periodic");

    expect(store()).toMatchObject({
      status: "upToDate",
      readyVersion: null,
      canDownload: false,
    });
  });

  it("宿主那份安装包已经不在：回到 available，等后台重新下载", async () => {
    await reachReady();
    getStagedUpdateMock.mockResolvedValue(null);
    checkForAppUpdateMock.mockResolvedValueOnce(fakeUpdate());

    const status = await store().check("periodic");

    expect(status).toBe("available");
    expect(store().readyVersion).toBeNull();
  });

  it("向宿主查询失败：沿用已知的就绪状态", async () => {
    await reachReady();
    getStagedUpdateMock.mockRejectedValueOnce(new Error("ipc closed"));
    checkForAppUpdateMock.mockResolvedValueOnce(fakeUpdate());

    const status = await store().check("periodic");

    expect(status).toBe("ready");
    expect(store().readyVersion).toBe(READY_VERSION);
    expect(loggerWarnMock).toHaveBeenCalledWith(expect.stringContaining("ipc closed"));
  });

  it.each(["periodic", "manual"] as const)("%s 检查失败时保留 ready", async (trigger) => {
    await reachReady();
    checkForAppUpdateMock.mockRejectedValueOnce(new Error("network"));

    const status = await store().check(trigger);

    expect(status).toBe("ready");
    expect(store()).toMatchObject({
      status: "ready",
      readyVersion: READY_VERSION,
      error: null,
    });
  });
});

describe("updateStore 检查与前台下载并发", () => {
  it("检查期间用户开始下载：检查结果作废，不关闭正在下载的句柄", async () => {
    const first = fakeUpdate();
    let finishDownload: () => void = () => {};
    first.download.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishDownload = resolve;
        }),
    );
    checkForAppUpdateMock.mockResolvedValueOnce(first);
    await store().check("startup");

    const second = fakeUpdate();
    let resolveSecondCheck: (value: unknown) => void = () => {};
    checkForAppUpdateMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSecondCheck = resolve;
        }),
    );
    const checking = store().check("periodic");
    await vi.waitFor(() => expect(checkForAppUpdateMock).toHaveBeenCalledTimes(2));

    const installing = store().downloadAndInstall();
    expect(store().status).toBe("downloading");
    resolveSecondCheck(second);

    expect(await checking).toBe("downloading");
    expect(second.close).toHaveBeenCalledOnce();
    expect(first.close).not.toHaveBeenCalled();

    finishDownload();
    await installing;
    expect(first.install).toHaveBeenCalledOnce();
    expect(store().status).toBe("installing");
  });

  it("前台下载或安装进行中时跳过检查", async () => {
    const update = fakeUpdate();
    update.download.mockImplementation(() => new Promise<void>(() => {}));
    checkForAppUpdateMock.mockResolvedValueOnce(update);
    await store().check("startup");
    void store().downloadAndInstall();

    expect(await store().check("periodic")).toBe("downloading");
    expect(checkForAppUpdateMock).toHaveBeenCalledOnce();
  });
});
