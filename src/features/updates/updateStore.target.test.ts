/**
 * Win10 专版：策略请求、更新检查和后台下载始终沿用同一 Windows 通道。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { UpdateCheckTrigger } from "./updateTypes";

const checkForAppUpdateMock = vi.hoisted(() => vi.fn());
const getAppVersionInfoMock = vi.hoisted(() => vi.fn());
const getUpdatePolicyMock = vi.hoisted(() => vi.fn());
const downloadUpdateInBackgroundMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/updater", () => ({
  checkForAppUpdate: checkForAppUpdateMock,
  isUpdaterEnabled: () => true,
}));
vi.mock("../../platform/windowIdentity", () => ({ isMainWindow: () => true }));
vi.mock("../../platform/updateStaging", () => ({
  downloadUpdateInBackground: downloadUpdateInBackgroundMock,
  getStagedUpdate: async () => null,
  installStagedUpdate: vi.fn(),
  isBackgroundDownloadUnsupported: () => false,
}));
vi.mock("../../api/appInfo", () => ({ getAppVersionInfo: getAppVersionInfoMock }));
vi.mock("../../api/updatePolicy", () => ({ getUpdatePolicy: getUpdatePolicyMock }));
vi.mock("../../platform/invoke", () => ({ invokeCommand: vi.fn() }));
vi.mock("../../platform/log", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));

import { useUpdateStore } from "./updateStore";

const CURRENT_VERSION = "0.4.5";
const NEW_VERSION = "0.4.6";
const WIN10_OS_VERSION = "10.0.19045.5371";
const WIN11_OS_VERSION = "10.0.22631.4317";
const WIN10_TARGET = { target: "windows-10", arch: "x86_64", osVersion: "10" };
const TRIGGERS: UpdateCheckTrigger[] = ["startup", "periodic", "manual"];

const store = () => useUpdateStore.getState();

function versionInfo(osVersion?: string) {
  return {
    version: CURRENT_VERSION,
    build_unix: 0,
    platform: "windows-x86_64",
    ...(osVersion === undefined ? {} : { os_version: osVersion }),
  };
}

function fakeUpdate() {
  return {
    currentVersion: CURRENT_VERSION,
    version: NEW_VERSION,
    body: "notes",
    download: vi.fn().mockResolvedValue(undefined),
    install: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  };
}

function policy(forceUpdate = false) {
  return {
    updateAvailable: true,
    latestVersion: NEW_VERSION,
    forceUpdate,
    releaseNotes: null,
    releaseImages: [],
    silentInstall: false,
    rolloutPercent: 100,
    updateMode: "in_app",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  checkForAppUpdateMock.mockImplementation(async () => fakeUpdate());
  getUpdatePolicyMock.mockResolvedValue(policy());
  downloadUpdateInBackgroundMock.mockResolvedValue({ version: NEW_VERSION, sizeBytes: 1 });
  store().reset();
});

describe("更新通道接线", () => {
  it.each(TRIGGERS)("%s 检查：Win10 build 让策略和清单都走 windows-10", async (trigger) => {
    getAppVersionInfoMock.mockResolvedValue(versionInfo(WIN10_OS_VERSION));

    await store().check(trigger);

    expect(checkForAppUpdateMock).toHaveBeenCalledWith(WIN10_TARGET.target);
    expect(getUpdatePolicyMock).toHaveBeenCalledWith(CURRENT_VERSION, WIN10_TARGET);
    expect(store().status).toBe("available");
  });

  it("强制更新的检查同样带上通道", async () => {
    getAppVersionInfoMock.mockResolvedValue(versionInfo(WIN10_OS_VERSION));
    getUpdatePolicyMock.mockResolvedValue(policy(true));

    await store().check("startup");

    expect(checkForAppUpdateMock).toHaveBeenCalledWith(WIN10_TARGET.target);
    expect(store().forceUpdate).toBe(true);
  });

  it("Win11 build 仍走 windows-10", async () => {
    getAppVersionInfoMock.mockResolvedValue(versionInfo(WIN11_OS_VERSION));

    await store().check("manual");

    expect(checkForAppUpdateMock).toHaveBeenCalledWith(WIN10_TARGET.target);
    expect(getUpdatePolicyMock).toHaveBeenCalledWith(CURRENT_VERSION, WIN10_TARGET);
  });

  it("取不到 build 时两边仍用 windows-10，检查照常完成", async () => {
    getAppVersionInfoMock.mockResolvedValue(versionInfo());

    await expect(store().check("manual")).resolves.toBe("available");

    expect(checkForAppUpdateMock).toHaveBeenCalledWith(WIN10_TARGET.target);
    expect(getUpdatePolicyMock).toHaveBeenCalledWith(CURRENT_VERSION, WIN10_TARGET);
  });

  it("后台下载把同一个通道交给宿主", async () => {
    getAppVersionInfoMock.mockResolvedValue(versionInfo(WIN10_OS_VERSION));
    await store().check("startup");

    await store().downloadInBackground();

    expect(downloadUpdateInBackgroundMock).toHaveBeenCalledWith(NEW_VERSION, WIN10_TARGET.target);
    expect(store().status).toBe("ready");
  });

  it("开窗重拉配图时策略请求也带上同一个通道", async () => {
    getAppVersionInfoMock.mockResolvedValue(versionInfo(WIN10_OS_VERSION));
    await store().check("manual");
    getUpdatePolicyMock.mockClear();

    store().openModal();

    await vi.waitFor(() =>
      expect(getUpdatePolicyMock).toHaveBeenCalledWith(CURRENT_VERSION, WIN10_TARGET),
    );
  });
});
