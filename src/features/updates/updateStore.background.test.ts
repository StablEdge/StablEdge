/**
 * 后台下载 + 安装已就绪的更新（U1）：后台下载交给宿主，期间界面状态不变，下好只进 `ready`、不安装；
 * 用户确认后由宿主安装；宿主安装失败时回到前台「下载并安装」。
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
const isBackgroundDownloadUnsupportedMock = vi.hoisted(() => vi.fn(() => false));

vi.mock("../../platform/updater", () => ({
  checkForAppUpdate: checkForAppUpdateMock,
  isUpdaterEnabled: isUpdaterEnabledMock,
}));
vi.mock("../../platform/windowIdentity", () => ({ isMainWindow: () => true }));
vi.mock("../../platform/updateStaging", () => ({
  downloadUpdateInBackground: downloadUpdateInBackgroundMock,
  getStagedUpdate: getStagedUpdateMock,
  installStagedUpdate: installStagedUpdateMock,
  isBackgroundDownloadUnsupported: isBackgroundDownloadUnsupportedMock,
}));
vi.mock("../../api/appInfo", () => ({ getAppVersionInfo: getAppVersionInfoMock }));
vi.mock("../../api/updatePolicy", () => ({ getUpdatePolicy: getUpdatePolicyMock }));
vi.mock("../../platform/invoke", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: loggerWarnMock },
}));

import { useUpdateStore } from "./updateStore";

const READY_VERSION = "0.3.6";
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

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const store = () => useUpdateStore.getState();

/** 检查到一个更新，返回这次的句柄；状态停在 `available`。 */
async function reachAvailable() {
  const update = fakeUpdate();
  checkForAppUpdateMock.mockResolvedValueOnce(update);
  await store().check("startup");
  return update;
}

/** 检查到一个更新并由宿主在后台下好，返回这次的句柄。 */
async function reachReady() {
  const update = await reachAvailable();
  await store().downloadInBackground();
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
  getUpdatePolicyMock.mockResolvedValue({
    updateAvailable: true,
    latestVersion: READY_VERSION,
    forceUpdate: false,
    releaseNotes: null,
    releaseImages: [],
  });
  downloadUpdateInBackgroundMock.mockReset().mockResolvedValue(STAGED);
  getStagedUpdateMock.mockReset().mockResolvedValue(null);
  installStagedUpdateMock.mockReset().mockResolvedValue(undefined);
  isBackgroundDownloadUnsupportedMock.mockReset().mockReturnValue(false);
  store().reset();
});

describe("updateStore 后台下载", () => {
  it("按版本号交给宿主下载，下好进入 ready；句柄不下载、不安装、不重启", async () => {
    const update = await reachReady();

    expect(store()).toMatchObject({
      status: "ready",
      readyVersion: READY_VERSION,
      canDownload: true,
      error: null,
    });
    // 版本信息里没有 os_version，取不到 build：通道回退到 windows-11。
    expect(downloadUpdateInBackgroundMock).toHaveBeenCalledWith(READY_VERSION, "windows-11");
    expect(update.download).not.toHaveBeenCalled();
    expect(update.install).not.toHaveBeenCalled();
    expect(installStagedUpdateMock).not.toHaveBeenCalled();
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });

  it("下载期间状态保持 available，不显示进度，也不挡检查", async () => {
    const flight = deferred<typeof STAGED>();
    downloadUpdateInBackgroundMock.mockReturnValueOnce(flight.promise);
    await reachAvailable();

    const background = store().downloadInBackground();
    expect(store()).toMatchObject({ status: "available", progress: null, readyVersion: null });

    checkForAppUpdateMock.mockResolvedValueOnce(fakeUpdate());
    expect(await store().check("periodic")).toBe("available");
    expect(checkForAppUpdateMock).toHaveBeenCalledTimes(2);

    flight.resolve(STAGED);
    await background;
    expect(store()).toMatchObject({ status: "ready", readyVersion: READY_VERSION });
  });

  it("下载失败只记日志，保持 available，不进 error", async () => {
    downloadUpdateInBackgroundMock.mockRejectedValueOnce(new Error("connection reset"));
    await reachAvailable();

    await store().downloadInBackground();

    expect(store()).toMatchObject({
      status: "available",
      readyVersion: null,
      canDownload: true,
      error: null,
    });
    expect(loggerWarnMock).toHaveBeenCalledWith(expect.stringContaining("connection reset"));
  });

  it("这条路走不通（平台或更新包不支持）：改为请求弹更新窗口，让用户手动更新", async () => {
    downloadUpdateInBackgroundMock.mockRejectedValueOnce(new Error("unsupported package"));
    isBackgroundDownloadUnsupportedMock.mockReturnValueOnce(true);
    await reachAvailable();

    await store().downloadInBackground();

    expect(store()).toMatchObject({
      status: "available",
      readyVersion: null,
      presentPending: true,
      error: null,
    });
  });

  it("普通失败不弹窗", async () => {
    downloadUpdateInBackgroundMock.mockRejectedValueOnce(new Error("connection reset"));
    await reachAvailable();

    await store().downloadInBackground();

    expect(store().presentPending).toBe(false);
  });

  it("失败之后下次可以再发起", async () => {
    downloadUpdateInBackgroundMock.mockRejectedValueOnce(new Error("connection reset"));
    await reachAvailable();
    await store().downloadInBackground();

    await store().downloadInBackground();

    expect(downloadUpdateInBackgroundMock).toHaveBeenCalledTimes(2);
    expect(store().status).toBe("ready");
  });

  it("没有可用更新、已就绪、已有一次在进行时都不重复发起", async () => {
    await store().downloadInBackground();
    expect(downloadUpdateInBackgroundMock).not.toHaveBeenCalled();
    expect(store().status).toBe("idle");

    const flight = deferred<typeof STAGED>();
    downloadUpdateInBackgroundMock.mockReturnValueOnce(flight.promise);
    await reachAvailable();
    const first = store().downloadInBackground();
    await store().downloadInBackground();
    expect(downloadUpdateInBackgroundMock).toHaveBeenCalledOnce();

    flight.resolve(STAGED);
    await first;
    await store().downloadInBackground();
    expect(downloadUpdateInBackgroundMock).toHaveBeenCalledOnce();
  });

  it("下载期间用户改走前台下载：后台结果不改状态", async () => {
    const flight = deferred<typeof STAGED>();
    downloadUpdateInBackgroundMock.mockReturnValueOnce(flight.promise);
    const update = await reachAvailable();
    update.download.mockImplementation(() => new Promise<void>(() => {}));

    const background = store().downloadInBackground();
    void store().downloadAndInstall();
    expect(store().status).toBe("downloading");

    flight.resolve(STAGED);
    await background;
    expect(store()).toMatchObject({ status: "downloading", readyVersion: null });
  });

  it("下载期间状态被 reset：后台结果不改状态", async () => {
    const flight = deferred<typeof STAGED>();
    downloadUpdateInBackgroundMock.mockReturnValueOnce(flight.promise);
    await reachAvailable();

    const background = store().downloadInBackground();
    store().reset();
    flight.resolve(STAGED);
    await background;

    expect(store()).toMatchObject({ status: "idle", readyVersion: null });
  });
});

describe("updateStore 安装已就绪的更新", () => {
  it("installAndRelaunch 让宿主安装这个版本，不再经句柄下载或安装", async () => {
    const update = await reachReady();

    await store().installAndRelaunch();

    expect(installStagedUpdateMock).toHaveBeenCalledOnce();
    expect(installStagedUpdateMock).toHaveBeenCalledWith(READY_VERSION);
    expect(update.download).not.toHaveBeenCalled();
    expect(update.install).not.toHaveBeenCalled();
    // 重启由安装包负责，不调统一重启命令。
    expect(invokeCommandMock).not.toHaveBeenCalled();
    expect(store().status).toBe("installing");
  });

  it("downloadAndInstall 在已就绪时等同 installAndRelaunch", async () => {
    const update = await reachReady();

    await store().downloadAndInstall();

    expect(installStagedUpdateMock).toHaveBeenCalledOnce();
    expect(installStagedUpdateMock).toHaveBeenCalledWith(READY_VERSION);
    expect(update.download).not.toHaveBeenCalled();
  });

  it("未就绪时 installAndRelaunch 不做任何事", async () => {
    await reachAvailable();

    await store().installAndRelaunch();

    expect(installStagedUpdateMock).not.toHaveBeenCalled();
    expect(store().status).toBe("available");
  });

  it("宿主安装失败：进 error 并清掉就绪，重试走前台下载并安装", async () => {
    const update = await reachReady();
    installStagedUpdateMock.mockRejectedValueOnce(new Error("installer blocked"));

    await store().installAndRelaunch();

    expect(store()).toMatchObject({
      status: "error",
      error: "installer blocked",
      readyVersion: null,
      canDownload: true,
    });

    await store().downloadAndInstall();
    expect(installStagedUpdateMock).toHaveBeenCalledOnce();
    expect(update.download).toHaveBeenCalledOnce();
    expect(update.install).toHaveBeenCalledOnce();
    expect(invokeCommandMock).toHaveBeenCalledOnce();
  });
});
