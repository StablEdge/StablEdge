/**
 * 只提示的版本（策略 `update_mode` 为 `notify`）：检查结果照常是「有新版本」，但应用内不下载不安装，
 * 版本号取自策略，不按强制更新锁界面；「前往下载页」用系统浏览器打开下载页。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const checkForAppUpdateMock = vi.hoisted(() => vi.fn());
const getAppVersionInfoMock = vi.hoisted(() => vi.fn());
const getUpdatePolicyMock = vi.hoisted(() => vi.fn());
const openExternalMock = vi.hoisted(() => vi.fn());
const warnMock = vi.hoisted(() => vi.fn());
const downloadUpdateInBackgroundMock = vi.hoisted(() => vi.fn());
const getStagedUpdateMock = vi.hoisted(() => vi.fn());
const installStagedUpdateMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/updater", () => ({
  checkForAppUpdate: checkForAppUpdateMock,
  isUpdaterEnabled: () => true,
}));
vi.mock("../../api/appInfo", () => ({ getAppVersionInfo: getAppVersionInfoMock }));
vi.mock("../../api/updatePolicy", () => ({ getUpdatePolicy: getUpdatePolicyMock }));
vi.mock("../../platform/invoke", () => ({ invokeCommand: vi.fn(), invokeCmd: vi.fn() }));
vi.mock("../../platform/log", () => ({ logger: { error: vi.fn(), warn: warnMock } }));
vi.mock("../../platform/shell", () => ({ openExternal: openExternalMock }));
vi.mock("../../platform/windowIdentity", () => ({ isMainWindow: () => true }));
vi.mock("../../platform/updateStaging", () => ({
  downloadUpdateInBackground: downloadUpdateInBackgroundMock,
  getStagedUpdate: getStagedUpdateMock,
  installStagedUpdate: installStagedUpdateMock,
  isBackgroundDownloadUnsupported: () => false,
}));

import type { UpdatePolicy } from "../../api/updatePolicy";
import {
  ROLLOUT_PERCENT_FULL,
  ROLLOUT_PERCENT_NONE,
  UPDATE_DOWNLOAD_PAGE_URL,
  UPDATE_MODE,
} from "../../api/updatePolicyConstants";
import { useUpdateStore } from "./updateStore";

const CURRENT_VERSION = "0.4.4";
const NEW_VERSION = "0.4.5";
const POLICY_NOTES = "Notes from policy";
const SITE_URL = "https://stabledge.example.test/download";
const PACKAGE_SIZE_BYTES = 1024;
/** 宿主已经下好的那份安装包。 */
const STAGED = { version: NEW_VERSION, sizeBytes: PACKAGE_SIZE_BYTES };

function fakeUpdate(version = NEW_VERSION) {
  return {
    currentVersion: CURRENT_VERSION,
    version,
    body: "Notes from manifest",
    download: vi.fn().mockResolvedValue(undefined),
    install: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  };
}

function policy(overrides: Partial<UpdatePolicy> = {}): UpdatePolicy {
  return {
    updateAvailable: true,
    latestVersion: NEW_VERSION,
    forceUpdate: false,
    releaseNotes: POLICY_NOTES,
    releaseImages: [],
    silentInstall: false,
    rolloutPercent: ROLLOUT_PERCENT_FULL,
    updateMode: UPDATE_MODE.NOTIFY,
    downloadPageUrl: UPDATE_DOWNLOAD_PAGE_URL,
    ...overrides,
  };
}

const store = () => useUpdateStore.getState();

beforeEach(() => {
  vi.clearAllMocks();
  getAppVersionInfoMock.mockResolvedValue({
    version: CURRENT_VERSION,
    build_unix: 0,
    platform: "windows",
  });
  // 只提示时服务端的更新清单不下发安装包。
  checkForAppUpdateMock.mockResolvedValue(null);
  getUpdatePolicyMock.mockResolvedValue(policy());
  openExternalMock.mockResolvedValue(undefined);
  downloadUpdateInBackgroundMock.mockResolvedValue(STAGED);
  getStagedUpdateMock.mockResolvedValue(null);
  installStagedUpdateMock.mockResolvedValue(undefined);
  store().reset();
});

describe("updateStore 只提示的版本：检查结果", () => {
  it("清单里没有安装包也算有新版本，版本号和说明取自策略", async () => {
    await expect(store().check("startup")).resolves.toBe("available");

    expect(store()).toMatchObject({
      status: "available",
      canDownload: true,
      updateMode: UPDATE_MODE.NOTIFY,
      currentVersion: CURRENT_VERSION,
      latestVersion: NEW_VERSION,
      releaseNotes: POLICY_NOTES,
      readyVersion: null,
      silentInstall: false,
      inRollout: true,
    });
  });

  it("清单里还带着安装包：不用它，下载和安装都不会发生", async () => {
    const update = fakeUpdate();
    checkForAppUpdateMock.mockResolvedValue(update);

    await store().check("startup");
    await store().downloadInBackground();
    await store().downloadAndInstall();
    await store().installAndRelaunch();

    expect(update.close).toHaveBeenCalledOnce();
    expect(update.download).not.toHaveBeenCalled();
    expect(update.install).not.toHaveBeenCalled();
    expect(downloadUpdateInBackgroundMock).not.toHaveBeenCalled();
    expect(installStagedUpdateMock).not.toHaveBeenCalled();
    expect(store()).toMatchObject({ status: "available", updateMode: UPDATE_MODE.NOTIFY });
  });

  it("同时被设成强制更新：不锁界面，弹窗可以关", async () => {
    getUpdatePolicyMock.mockResolvedValue(policy({ forceUpdate: true }));

    await store().check("startup");
    expect(store().forceUpdate).toBe(false);

    store().openModal();
    expect(store().modalOpen).toBe(true);
    store().closeModal();
    expect(store().modalOpen).toBe(false);
  });

  it("策略里即使写了允许静默安装也不采用", async () => {
    getUpdatePolicyMock.mockResolvedValue(policy({ silentInstall: true }));

    await store().check("startup");

    expect(store().silentInstall).toBe(false);
  });

  it("没轮到放量：记为没轮到，手动检查照常看到新版本", async () => {
    getUpdatePolicyMock.mockResolvedValue(policy({ rolloutPercent: ROLLOUT_PERCENT_NONE }));

    await expect(store().check("manual")).resolves.toBe("available");

    expect(store()).toMatchObject({ canDownload: true, inRollout: false });
  });

  it("策略说没有更新：不算只提示，按已是最新处理", async () => {
    getUpdatePolicyMock.mockResolvedValue(policy({ updateAvailable: false }));

    await expect(store().check("manual")).resolves.toBe("upToDate");

    expect(store()).toMatchObject({ canDownload: false, updateMode: UPDATE_MODE.IN_APP });
  });

  it("策略读取失败且清单里没有安装包：按已是最新处理", async () => {
    getUpdatePolicyMock.mockRejectedValue(new Error("policy 503"));

    await expect(store().check("startup")).resolves.toBe("upToDate");
  });
});

describe("updateStore 只提示的版本：和应用内安装之间切换", () => {
  it("安装包已就绪后服务端改成只提示：不再显示已就绪，也不去装宿主那份安装包", async () => {
    const downloaded = fakeUpdate();
    checkForAppUpdateMock.mockResolvedValue(downloaded);
    getUpdatePolicyMock.mockResolvedValue(policy({ updateMode: UPDATE_MODE.IN_APP }));
    await store().check("startup");
    await store().downloadInBackground();
    expect(store()).toMatchObject({ status: "ready", readyVersion: NEW_VERSION });

    // 宿主那份安装包还在，只提示的版本不去读它。
    getStagedUpdateMock.mockClear().mockResolvedValue(STAGED);
    checkForAppUpdateMock.mockResolvedValue(null);
    getUpdatePolicyMock.mockResolvedValue(policy());
    await store().check("periodic");

    expect(store()).toMatchObject({
      status: "available",
      readyVersion: null,
      updateMode: UPDATE_MODE.NOTIFY,
    });
    expect(getStagedUpdateMock).not.toHaveBeenCalled();
    expect(downloaded.close).toHaveBeenCalledOnce();
    await store().installAndRelaunch();
    expect(installStagedUpdateMock).not.toHaveBeenCalled();
  });

  it("服务端改回应用内安装：恢复下载安装，不再打开下载页", async () => {
    await store().check("startup");
    expect(store().updateMode).toBe(UPDATE_MODE.NOTIFY);

    const update = fakeUpdate();
    checkForAppUpdateMock.mockResolvedValue(update);
    getUpdatePolicyMock.mockResolvedValue(policy({ updateMode: UPDATE_MODE.IN_APP }));
    await store().check("periodic");

    expect(store()).toMatchObject({
      status: "available",
      updateMode: UPDATE_MODE.IN_APP,
    });
    await store().downloadInBackground();
    expect(downloadUpdateInBackgroundMock).toHaveBeenCalledOnce();
    expect(downloadUpdateInBackgroundMock).toHaveBeenCalledWith(NEW_VERSION, "windows-11");
    await store().openDownloadPage();
    expect(openExternalMock).not.toHaveBeenCalled();
  });
});

describe("updateStore 只提示的版本：前往下载页", () => {
  it("打开内置的下载页，并关掉弹窗", async () => {
    await store().check("startup");
    store().openModal();

    await store().openDownloadPage();

    expect(openExternalMock).toHaveBeenCalledOnce();
    expect(openExternalMock).toHaveBeenCalledWith(UPDATE_DOWNLOAD_PAGE_URL);
    expect(store().modalOpen).toBe(false);
  });

  it("打不开：只记日志，弹窗留着让用户再点", async () => {
    openExternalMock.mockRejectedValue(new Error("no default browser"));
    await store().check("startup");
    store().openModal();

    await expect(store().openDownloadPage()).resolves.toBeUndefined();

    expect(store().modalOpen).toBe(true);
    expect(warnMock).toHaveBeenCalledOnce();
  });

  it("应用内安装的版本：不打开下载页", async () => {
    checkForAppUpdateMock.mockResolvedValue(fakeUpdate());
    getUpdatePolicyMock.mockResolvedValue(policy({ updateMode: UPDATE_MODE.IN_APP }));
    await store().check("startup");

    await store().openDownloadPage();

    expect(openExternalMock).not.toHaveBeenCalled();
  });

  it("没有更新时：不打开下载页", async () => {
    await store().openDownloadPage();

    expect(openExternalMock).not.toHaveBeenCalled();
  });

  it("策略下发了站点地址：打开它，不用包内常量", async () => {
    getUpdatePolicyMock.mockResolvedValue(policy({ downloadPageUrl: SITE_URL }));
    await store().check("startup");

    await store().openDownloadPage();

    expect(openExternalMock).toHaveBeenCalledExactlyOnceWith(SITE_URL);
  });
});

describe("updateStore 低于底线又没有包（update_available=false, force_update=true）", () => {
  const belowFloor = () =>
    policy({
      updateAvailable: false,
      forceUpdate: true,
      latestVersion: null,
      updateMode: UPDATE_MODE.IN_APP,
      rolloutPercent: ROLLOUT_PERCENT_NONE,
      downloadPageUrl: SITE_URL,
    });

  it("按只提示处理：有新版本、不锁界面、不受放量限制，前往下载页打开站点地址", async () => {
    getUpdatePolicyMock.mockResolvedValue(belowFloor());

    await expect(store().check("startup")).resolves.toBe("available");
    expect(store()).toMatchObject({
      canDownload: true,
      forceUpdate: false,
      updateMode: UPDATE_MODE.NOTIFY,
      latestVersion: null,
      inRollout: true,
    });
    await store().openDownloadPage();
    expect(openExternalMock).toHaveBeenCalledExactlyOnceWith(SITE_URL);
  });

  it("清单里带着安装包：仍走应用内安装", async () => {
    checkForAppUpdateMock.mockResolvedValue(fakeUpdate());
    getUpdatePolicyMock.mockResolvedValue(belowFloor());

    await store().check("startup");

    expect(store().updateMode).toBe(UPDATE_MODE.IN_APP);
  });
});

describe("updateStore 应用内更新失败后去官网", () => {
  it("只在失败后打开站点地址，弹窗不关", async () => {
    getUpdatePolicyMock.mockResolvedValue(
      policy({ updateMode: UPDATE_MODE.IN_APP, downloadPageUrl: SITE_URL }),
    );
    checkForAppUpdateMock.mockResolvedValue(fakeUpdate());
    await store().check("startup");
    await store().openDownloadSiteAfterFailure();
    expect(openExternalMock).not.toHaveBeenCalled();

    useUpdateStore.setState({ status: "error", error: "download failed", modalOpen: true });
    await store().openDownloadSiteAfterFailure();

    expect(openExternalMock).toHaveBeenCalledExactlyOnceWith(SITE_URL);
    expect(store().modalOpen).toBe(true);
  });
});
