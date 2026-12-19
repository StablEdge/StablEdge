import { beforeEach, describe, expect, it, vi } from "vitest";

const checkForAppUpdateMock = vi.hoisted(() => vi.fn());
const isUpdaterEnabledMock = vi.hoisted(() => vi.fn(() => true));
const getAppVersionInfoMock = vi.hoisted(() => vi.fn());
const getUpdatePolicyMock = vi.hoisted(() => vi.fn());
const invokeCommandMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/updater", () => ({
  checkForAppUpdate: checkForAppUpdateMock,
  isUpdaterEnabled: isUpdaterEnabledMock,
}));
vi.mock("../../api/appInfo", () => ({ getAppVersionInfo: getAppVersionInfoMock }));
vi.mock("../../api/updatePolicy", () => ({ getUpdatePolicy: getUpdatePolicyMock }));
vi.mock("../../platform/invoke", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("../../platform/windowIdentity", () => ({ isMainWindow: () => true }));
// 这里只测检查与前台下载：宿主那边始终没有下好的安装包（后台下载见 updateStore.background.test.ts）。
vi.mock("../../platform/updateStaging", () => ({
  downloadUpdateInBackground: vi.fn(),
  getStagedUpdate: async () => null,
  installStagedUpdate: vi.fn(),
  isBackgroundDownloadUnsupported: () => false,
}));
const loggerWarnMock = vi.hoisted(() => vi.fn());
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: loggerWarnMock },
}));

import { useUpdateStore } from "./updateStore";

function fakeUpdate() {
  return {
    currentVersion: "0.3.5",
    version: "0.3.6",
    body: "Release notes",
    download: vi.fn(),
    install: vi.fn(),
    close: vi.fn(),
  };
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
    latestVersion: "0.3.6",
    forceUpdate: false,
    releaseNotes: null,
  });
  useUpdateStore.getState().reset();
});

describe("updateStore", () => {
  it("通过 Tauri manifest 报告可用更新", async () => {
    checkForAppUpdateMock.mockResolvedValue(fakeUpdate());

    await useUpdateStore.getState().check("manual");

    expect(useUpdateStore.getState()).toMatchObject({
      status: "available",
      currentVersion: "0.3.5",
      latestVersion: "0.3.6",
      releaseNotes: "Release notes",
      canDownload: true,
      forceUpdate: false,
    });
  });

  it("当前版本以运行中应用信息为准，不采用 updater 缓存值", async () => {
    getAppVersionInfoMock.mockResolvedValue({
      version: "0.3.8",
      build_unix: 0,
      platform: "windows",
    });
    checkForAppUpdateMock.mockResolvedValue(fakeUpdate());

    await useUpdateStore.getState().check("startup");

    expect(useUpdateStore.getState().currentVersion).toBe("0.3.8");
  });

  it("管理端标记强制更新时保留阻断状态", async () => {
    checkForAppUpdateMock.mockResolvedValue(fakeUpdate());
    getUpdatePolicyMock.mockResolvedValue({
      updateAvailable: true,
      latestVersion: "0.3.6",
      forceUpdate: true,
      releaseNotes: "",
    });

    await useUpdateStore.getState().check("startup");

    expect(useUpdateStore.getState()).toMatchObject({
      status: "available",
      latestVersion: "0.3.6",
      canDownload: true,
      forceUpdate: true,
    });
  });

  it("无更新时进入 upToDate", async () => {
    checkForAppUpdateMock.mockResolvedValue(null);

    await useUpdateStore.getState().check("manual");

    expect(useUpdateStore.getState()).toMatchObject({
      status: "upToDate",
      latestVersion: "0.3.5",
    });
  });

  it("后台网络失败静默回到 idle", async () => {
    checkForAppUpdateMock.mockRejectedValue(new Error("network"));

    await useUpdateStore.getState().check("periodic");

    expect(useUpdateStore.getState()).toMatchObject({ status: "idle", error: null });
  });

  it("已有更新提醒时后台失败保留 available 状态", async () => {
    checkForAppUpdateMock.mockResolvedValueOnce(fakeUpdate());
    await useUpdateStore.getState().check("startup");
    checkForAppUpdateMock.mockRejectedValueOnce(new Error("network"));

    await useUpdateStore.getState().check("periodic");

    expect(useUpdateStore.getState()).toMatchObject({
      status: "available",
      latestVersion: "0.3.6",
      error: null,
    });
  });

  it("下载、累计进度、安装并调用统一重启命令", async () => {
    const update = fakeUpdate();
    update.download.mockImplementation(async (onEvent) => {
      onEvent({ event: "Started", data: { contentLength: 100 } });
      onEvent({ event: "Progress", data: { chunkLength: 40 } });
      onEvent({ event: "Finished" });
    });
    checkForAppUpdateMock.mockResolvedValue(update);
    await useUpdateStore.getState().check("manual");

    await useUpdateStore.getState().downloadAndInstall();

    expect(update.install).toHaveBeenCalledOnce();
    expect(invokeCommandMock).toHaveBeenCalledOnce();
    expect(useUpdateStore.getState()).toMatchObject({
      status: "installing",
      progress: { downloadedBytes: 100, totalBytes: 100, percent: 100 },
    });
  });

  it("下载失败后保留更新对象供用户重试", async () => {
    const update = fakeUpdate();
    update.download.mockRejectedValue(new Error("download interrupted"));
    checkForAppUpdateMock.mockResolvedValue(update);
    await useUpdateStore.getState().check("manual");

    await useUpdateStore.getState().downloadAndInstall();

    expect(useUpdateStore.getState()).toMatchObject({
      status: "error",
      canDownload: true,
      error: "download interrupted",
    });
  });

  describe("开窗重签配图地址", () => {
    function policyWithImages(images: string[]) {
      return {
        updateAvailable: true,
        latestVersion: "0.3.6",
        forceUpdate: false,
        releaseNotes: null,
        releaseImages: images,
      };
    }

    async function checkWithImages(images: string[]) {
      getUpdatePolicyMock.mockResolvedValueOnce(policyWithImages(images));
      checkForAppUpdateMock.mockResolvedValue(fakeUpdate());
      await useUpdateStore.getState().check("startup");
    }

    it("检查更新拿到的地址只预存为 stale，开窗后换成重新拉取的地址", async () => {
      await checkWithImages(["https://oss/old-signed.jpg"]);
      expect(useUpdateStore.getState().releaseImagesState).toBe("stale");

      getUpdatePolicyMock.mockResolvedValueOnce(policyWithImages(["https://oss/new-signed.jpg"]));
      useUpdateStore.getState().openModal();
      expect(useUpdateStore.getState().releaseImagesState).toBe("refreshing");

      await vi.waitFor(() => expect(useUpdateStore.getState().releaseImagesState).toBe("fresh"));
      expect(useUpdateStore.getState().releaseImages).toEqual(["https://oss/new-signed.jpg"]);
      expect(getUpdatePolicyMock).toHaveBeenLastCalledWith("0.3.5", {
        target: "windows-10",
        arch: "x86_64",
        osVersion: "10",
      });
    });

    it("刷新只改配图，不动版本、强制标志和下载能力", async () => {
      getUpdatePolicyMock.mockResolvedValueOnce({ ...policyWithImages([]), forceUpdate: true });
      checkForAppUpdateMock.mockResolvedValue(fakeUpdate());
      await useUpdateStore.getState().check("startup");

      getUpdatePolicyMock.mockResolvedValueOnce({
        ...policyWithImages(["https://oss/a.jpg"]),
        latestVersion: "9.9.9",
        forceUpdate: false,
      });
      useUpdateStore.getState().openModal();
      await vi.waitFor(() => expect(useUpdateStore.getState().releaseImagesState).toBe("fresh"));

      expect(useUpdateStore.getState()).toMatchObject({
        status: "available",
        latestVersion: "0.3.6",
        forceUpdate: true,
        canDownload: true,
        modalOpen: true,
      });
    });

    it("刷新失败时弹窗保留、可安装，配图标记 failed 并告警", async () => {
      await checkWithImages(["https://oss/old-signed.jpg"]);
      getUpdatePolicyMock.mockRejectedValueOnce(new Error("policy 503"));

      useUpdateStore.getState().openModal();
      await vi.waitFor(() => expect(useUpdateStore.getState().releaseImagesState).toBe("failed"));

      expect(useUpdateStore.getState()).toMatchObject({ modalOpen: true, canDownload: true });
      expect(loggerWarnMock).toHaveBeenCalledWith(expect.stringContaining("policy 503"));
    });

    it("同一次打开只刷新一次", async () => {
      await checkWithImages([]);
      getUpdatePolicyMock.mockClear();
      getUpdatePolicyMock.mockResolvedValue(policyWithImages(["https://oss/a.jpg"]));

      useUpdateStore.getState().openModal();
      useUpdateStore.getState().openModal();
      await vi.waitFor(() => expect(useUpdateStore.getState().releaseImagesState).toBe("fresh"));
      useUpdateStore.getState().openModal();

      expect(getUpdatePolicyMock).toHaveBeenCalledOnce();
    });

    it("关窗后迟到的刷新结果被丢弃，重新开窗再拉一次", async () => {
      await checkWithImages([]);
      let resolveFirst: (value: unknown) => void = () => {};
      getUpdatePolicyMock.mockImplementationOnce(
        () => new Promise((resolve) => (resolveFirst = resolve)),
      );

      useUpdateStore.getState().openModal();
      await vi.waitFor(() => expect(getUpdatePolicyMock).toHaveBeenCalledTimes(2));
      useUpdateStore.getState().closeModal();
      resolveFirst(policyWithImages(["https://oss/late.jpg"]));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(useUpdateStore.getState().releaseImagesState).toBe("stale");

      getUpdatePolicyMock.mockResolvedValueOnce(policyWithImages(["https://oss/again.jpg"]));
      useUpdateStore.getState().openModal();
      await vi.waitFor(() => expect(useUpdateStore.getState().releaseImagesState).toBe("fresh"));
      expect(useUpdateStore.getState().releaseImages).toEqual(["https://oss/again.jpg"]);
    });
  });

  it("普通构建手动检查给出 updater-disabled", async () => {
    isUpdaterEnabledMock.mockReturnValue(false);

    await useUpdateStore.getState().check("manual");

    expect(useUpdateStore.getState()).toMatchObject({
      status: "error",
      error: "updater-disabled",
    });
  });
});
