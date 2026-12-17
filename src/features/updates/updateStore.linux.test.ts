/**
 * Linux：检查、下载、安装都在宿主（更新安装小程序装包，会弹系统授权框），更新插件的
 * 检查和下载安装一次都不调；装不上时应用照常运行，界面按错误码提示并给「手动安装」。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const checkForAppUpdateMock = vi.hoisted(() => vi.fn());
const isUpdaterEnabledMock = vi.hoisted(() => vi.fn(() => true));
const getAppVersionInfoMock = vi.hoisted(() => vi.fn());
const getUpdatePolicyMock = vi.hoisted(() => vi.fn());
const invokeCommandMock = vi.hoisted(() => vi.fn());
const downloadUpdateInBackgroundMock = vi.hoisted(() => vi.fn());
const getStagedUpdateMock = vi.hoisted(() => vi.fn());
const installStagedUpdateMock = vi.hoisted(() => vi.fn());
const openExternalMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/windowIdentity", () => ({ isMainWindow: () => true }));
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
vi.mock("../../platform/shell", () => ({ openExternal: openExternalMock }));
vi.mock("../../api/appInfo", () => ({ getAppVersionInfo: getAppVersionInfoMock }));
vi.mock("../../api/updatePolicy", () => ({ getUpdatePolicy: getUpdatePolicyMock }));
vi.mock("../../platform/invoke", () => ({ invokeCommand: invokeCommandMock, invokeCmd: vi.fn() }));
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

import { UPDATE_DOWNLOAD_PAGE_URL, UPDATE_TARGET } from "../../api/updatePolicyConstants";
import { LINUX_CMD } from "../../platform/linuxCommands";
import { UPDATE_LINUX_ERROR } from "../../platform/updateStagingErrorCodes";
import { useUpdateStore } from "./updateStore";

const CURRENT_VERSION = "0.4.6";
const NEXT_VERSION = "0.4.7";
const LOCAL_REVISION = 1;
const MANIFEST_REVISION = 2;
const PACKAGE_TARGET = "linux-deb";
const PACKAGE_SIZE_BYTES = 1024;
const STAGED = { version: NEXT_VERSION, sizeBytes: PACKAGE_SIZE_BYTES };

const HOST_UPDATE_INFO = {
  version: NEXT_VERSION,
  currentVersion: CURRENT_VERSION,
  revision: MANIFEST_REVISION,
  notes: "Release notes",
};
const PACKAGE_IDENTITY = { target: PACKAGE_TARGET, revision: LOCAL_REVISION, installable: true };

let hostUpdateInfo: typeof HOST_UPDATE_INFO | null = HOST_UPDATE_INFO;

function hostError(code: string, message = code): Error {
  return Object.assign(new Error(message), { code });
}

function policy() {
  return {
    updateAvailable: true,
    latestVersion: NEXT_VERSION,
    forceUpdate: false,
    releaseNotes: null,
    releaseImages: [],
  };
}

const store = () => useUpdateStore.getState();

beforeEach(() => {
  vi.clearAllMocks();
  hostUpdateInfo = HOST_UPDATE_INFO;
  isUpdaterEnabledMock.mockReturnValue(true);
  getAppVersionInfoMock.mockResolvedValue({
    version: CURRENT_VERSION,
    build_unix: 0,
    platform: "linux-x86_64",
  });
  getUpdatePolicyMock.mockResolvedValue(policy());
  invokeCommandMock.mockImplementation(async (command: string) => {
    if (command === LINUX_CMD.UPDATES_CHECK) return hostUpdateInfo;
    if (command === LINUX_CMD.UPDATES_PACKAGE_IDENTITY) return PACKAGE_IDENTITY;
    return undefined;
  });
  downloadUpdateInBackgroundMock.mockReset().mockResolvedValue(STAGED);
  getStagedUpdateMock.mockReset().mockResolvedValue(null);
  installStagedUpdateMock.mockReset().mockResolvedValue(undefined);
  openExternalMock.mockReset().mockResolvedValue(undefined);
  store().reset();
});

describe("Linux update check", () => {
  it("asks the host, never the updater plugin, and reports the package channel", async () => {
    await expect(store().check("manual")).resolves.toBe("available");

    expect(checkForAppUpdateMock).not.toHaveBeenCalled();
    expect(invokeCommandMock).toHaveBeenCalledWith(LINUX_CMD.UPDATES_CHECK);
    expect(getUpdatePolicyMock).toHaveBeenCalledWith(
      CURRENT_VERSION,
      expect.objectContaining({ target: PACKAGE_TARGET, revision: LOCAL_REVISION }),
    );
    expect(getStagedUpdateMock).toHaveBeenCalledWith(MANIFEST_REVISION);
    expect(store()).toMatchObject({
      hostInstaller: true,
      latestVersion: NEXT_VERSION,
      releaseNotes: HOST_UPDATE_INFO.notes,
      errorCode: null,
    });
  });

  it("treats no host update as up to date", async () => {
    hostUpdateInfo = null;
    await expect(store().check("manual")).resolves.toBe("upToDate");
    expect(store().error).toBeNull();
  });
});

describe("Linux download and install", () => {
  it("stages on the host and installs through the helper", async () => {
    await store().check("manual");
    await store().downloadAndInstall();

    expect(downloadUpdateInBackgroundMock).toHaveBeenCalledWith(
      NEXT_VERSION,
      UPDATE_TARGET.LINUX,
      MANIFEST_REVISION,
    );
    expect(installStagedUpdateMock).toHaveBeenCalledWith(NEXT_VERSION, MANIFEST_REVISION);
    expect(store().status).toBe("installing");
  });

  it("reports a busy package manager once and keeps the package for a manual retry", async () => {
    installStagedUpdateMock.mockRejectedValueOnce(
      hostError(UPDATE_LINUX_ERROR.UPDATE_LINUX_PKG_MANAGER_BUSY),
    );
    await store().check("manual");
    await store().downloadAndInstall();

    expect(installStagedUpdateMock).toHaveBeenCalledTimes(1);
    expect(store()).toMatchObject({
      status: "error",
      errorCode: UPDATE_LINUX_ERROR.UPDATE_LINUX_PKG_MANAGER_BUSY,
      readyVersion: NEXT_VERSION,
    });

    await store().downloadAndInstall();
    expect(downloadUpdateInBackgroundMock).toHaveBeenCalledTimes(1);
    expect(installStagedUpdateMock).toHaveBeenCalledTimes(2);
  });

  it("drops the package after a bad signature so a retry downloads again", async () => {
    installStagedUpdateMock.mockRejectedValueOnce(
      hostError(UPDATE_LINUX_ERROR.UPDATE_LINUX_BAD_SIGNATURE),
    );
    await store().check("manual");
    await store().downloadAndInstall();
    expect(store()).toMatchObject({ status: "error", readyVersion: null });

    await store().downloadAndInstall();
    expect(downloadUpdateInBackgroundMock).toHaveBeenCalledTimes(2);
  });

  it("keeps the helper output for an install failure", async () => {
    const detail = "dpkg: error processing package";
    installStagedUpdateMock.mockRejectedValueOnce(
      hostError(UPDATE_LINUX_ERROR.UPDATE_LINUX_INSTALL_FAILED, detail),
    );
    await store().check("manual");
    await store().downloadAndInstall();
    expect(store()).toMatchObject({
      errorCode: UPDATE_LINUX_ERROR.UPDATE_LINUX_INSTALL_FAILED,
      error: detail,
    });
  });
});

describe("Linux background download", () => {
  it("marks the update ready without installing", async () => {
    await store().check("startup");
    await store().downloadInBackground();
    expect(store()).toMatchObject({ status: "ready", readyVersion: NEXT_VERSION });
    expect(installStagedUpdateMock).not.toHaveBeenCalled();
  });

  it("asks the user to install manually when this build has no helper", async () => {
    downloadUpdateInBackgroundMock.mockRejectedValueOnce(
      hostError(UPDATE_LINUX_ERROR.UPDATE_LINUX_HELPER_MISSING),
    );
    await store().check("startup");
    await store().downloadInBackground();

    expect(installStagedUpdateMock).not.toHaveBeenCalled();
    expect(store()).toMatchObject({
      status: "error",
      errorCode: UPDATE_LINUX_ERROR.UPDATE_LINUX_HELPER_MISSING,
      presentPending: true,
    });
  });

  it("leaves the state alone after a transient failure", async () => {
    downloadUpdateInBackgroundMock.mockRejectedValueOnce(new Error("offline"));
    await store().check("startup");
    await store().downloadInBackground();
    expect(store()).toMatchObject({ status: "available", errorCode: null, readyVersion: null });
  });
});

describe("Linux manual install", () => {
  it("opens the download page", async () => {
    await store().openManualInstall();
    expect(openExternalMock).toHaveBeenCalledWith(UPDATE_DOWNLOAD_PAGE_URL);
  });
});
