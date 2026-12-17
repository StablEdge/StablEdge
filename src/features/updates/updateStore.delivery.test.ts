/**
 * 检查更新后把「允许退出时静默安装」和「本机是否轮到放量」记进状态（U2）；
 * 放量不影响检查结果本身，手动检查照常看到新版本。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const checkForAppUpdateMock = vi.hoisted(() => vi.fn());
const getAppVersionInfoMock = vi.hoisted(() => vi.fn());
const getUpdatePolicyMock = vi.hoisted(() => vi.fn());
const invokeCmdMock = vi.hoisted(() => vi.fn());
const downloadUpdateInBackgroundMock = vi.hoisted(() => vi.fn());
const getStagedUpdateMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/updater", () => ({
  checkForAppUpdate: checkForAppUpdateMock,
  isUpdaterEnabled: () => true,
}));
vi.mock("../../api/appInfo", () => ({ getAppVersionInfo: getAppVersionInfoMock }));
vi.mock("../../api/updatePolicy", () => ({ getUpdatePolicy: getUpdatePolicyMock }));
vi.mock("../../platform/invoke", () => ({ invokeCommand: vi.fn(), invokeCmd: invokeCmdMock }));
vi.mock("../../platform/log", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
vi.mock("../../platform/shell", () => ({ openExternal: vi.fn() }));
vi.mock("../../platform/windowIdentity", () => ({ isMainWindow: () => true }));
vi.mock("../../platform/updateStaging", () => ({
  downloadUpdateInBackground: downloadUpdateInBackgroundMock,
  getStagedUpdate: getStagedUpdateMock,
  installStagedUpdate: vi.fn(),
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
const PACKAGE_SIZE_BYTES = 1024;
/** 宿主已经下好的那份安装包。 */
const STAGED = { version: NEW_VERSION, sizeBytes: PACKAGE_SIZE_BYTES };

function fakeUpdate(version = NEW_VERSION) {
  return {
    currentVersion: CURRENT_VERSION,
    version,
    body: "Release notes",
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
    releaseNotes: null,
    releaseImages: [],
    silentInstall: true,
    rolloutPercent: ROLLOUT_PERCENT_FULL,
    updateMode: UPDATE_MODE.IN_APP,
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
  // 每次检查都拿到一个新句柄，和真实的 updater 一样。
  checkForAppUpdateMock.mockImplementation(async () => fakeUpdate());
  getUpdatePolicyMock.mockResolvedValue(policy());
  downloadUpdateInBackgroundMock.mockResolvedValue(STAGED);
  getStagedUpdateMock.mockResolvedValue(null);
  store().reset();
});

describe("updateStore 静默安装与放量", () => {
  it("策略允许且不限放量：两项都记为是", async () => {
    await store().check("startup");

    expect(store()).toMatchObject({ status: "available", silentInstall: true, inRollout: true });
  });

  it("全停放量：记为没轮到，但检查结果照常是有新版本、可以下载", async () => {
    getUpdatePolicyMock.mockResolvedValue(policy({ rolloutPercent: ROLLOUT_PERCENT_NONE }));

    await expect(store().check("manual")).resolves.toBe("available");

    expect(store()).toMatchObject({
      status: "available",
      canDownload: true,
      latestVersion: NEW_VERSION,
      inRollout: false,
    });
  });

  it("策略读取失败：不静默安装，不限放量", async () => {
    getUpdatePolicyMock.mockRejectedValue(new Error("policy 503"));

    await store().check("startup");

    expect(store()).toMatchObject({ status: "available", silentInstall: false, inRollout: true });
  });

  it("策略说的不是清单里这一版：不采用它的两项", async () => {
    getUpdatePolicyMock.mockResolvedValue(
      policy({ latestVersion: "0.4.6", rolloutPercent: ROLLOUT_PERCENT_NONE }),
    );

    await store().check("startup");

    expect(store()).toMatchObject({ silentInstall: false, inRollout: true });
  });

  it("重新检查后策略不再允许：状态跟着变，已就绪的安装包还留着", async () => {
    await store().check("startup");
    await store().downloadInBackground();
    expect(store()).toMatchObject({ readyVersion: NEW_VERSION, silentInstall: true });

    getStagedUpdateMock.mockResolvedValue(STAGED);
    getUpdatePolicyMock.mockResolvedValue(policy({ silentInstall: false }));
    await store().check("periodic");

    expect(store()).toMatchObject({
      status: "ready",
      readyVersion: NEW_VERSION,
      silentInstall: false,
    });
  });

  it("后来没有更新了：两项回到初始值", async () => {
    getUpdatePolicyMock.mockResolvedValue(policy({ rolloutPercent: ROLLOUT_PERCENT_NONE }));
    await store().check("startup");
    expect(store().inRollout).toBe(false);

    checkForAppUpdateMock.mockResolvedValue(null);
    await store().check("periodic");

    expect(store()).toMatchObject({ status: "upToDate", silentInstall: false, inRollout: true });
  });

  it("不限和全停都不去读设备 id", async () => {
    await store().check("startup");
    getUpdatePolicyMock.mockResolvedValue(policy({ rolloutPercent: ROLLOUT_PERCENT_NONE }));
    await store().check("periodic");

    expect(invokeCmdMock).not.toHaveBeenCalled();
  });
});
